import { config, errorText, timeoutPromise } from '../utils.js';
import { UnifiedChannel, sendFileOverChannel, receiveFileOverChannel } from '../transport.js';

function peerConfig() {
  return {
    host: '0.peerjs.com',
    port: 443,
    secure: true,
    debug: 1,
    config: { iceServers: config.iceServers || [] }
  };
}

function wrapPeerConnection(connection) {
  const channel = new UnifiedChannel({
    label: 'PeerJS',
    sendRaw: value => connection.send(value),
    close: () => connection.close(),
    getBufferedAmount: () => connection.dataChannel?.bufferedAmount || 0,
    waitBufferedLow: async signal => {
      const dc = connection.dataChannel;
      if (!dc || dc.bufferedAmount <= 2 * 1024 * 1024) return;
      dc.bufferedAmountLowThreshold = 1024 * 1024;
      await new Promise((resolve, reject) => {
        const finish = () => { cleanup(); resolve(); };
        const abort = () => { cleanup(); reject(signal.reason); };
        const cleanup = () => {
          clearTimeout(timer);
          dc.removeEventListener('bufferedamountlow', finish);
          signal?.removeEventListener('abort', abort);
        };
        const timer = setTimeout(finish, 120);
        dc.addEventListener('bufferedamountlow', finish, { once: true });
        signal?.addEventListener('abort', abort, { once: true });
      });
    }
  });
  connection.on('data', data => channel.acceptRaw(data));
  connection.on('close', () => channel.notifyClose('PeerJS cerró la conexión.'));
  connection.on('error', error => channel.notifyClose(`PeerJS: ${errorText(error)}`));
  return channel;
}

async function loadPeerJs() {
  const PeerCtor = await Promise.race([
    window.loadPeerJs(),
    timeoutPromise(12000, 'PeerJS no pudo cargarse desde los CDN.')
  ]);
  return PeerCtor;
}

export async function runPeerJsSender({ file, coordinator, attempt, attemptId, signal, onStatus, onProgress }) {
  const PeerCtor = await loadPeerJs();
  const peer = new PeerCtor(undefined, peerConfig());
  let connectionOpen = false;
  let dataConnection = null;
  let unsubscribe = () => {};

  try {
    const peerId = await Promise.race([
      new Promise((resolve, reject) => {
        peer.once('open', resolve);
        peer.once('error', reject);
        peer.once('disconnected', () => reject(new Error('Se perdió la señalización PeerJS antes de conectar al receptor.')));
      }),
      timeoutPromise(Number(config.peerOpenTimeoutMs) || 15000, 'PeerJS no abrió la sala dentro del tiempo esperado.', signal)
    ]);

    coordinator.updateState({
      method: 'peerjs', attempt, attemptId, peerId,
      phase: 'waiting-receiver',
      file: { name: file.name, size: file.size, type: file.type || 'application/octet-stream' }
    });
    onStatus(`PeerJS conectado. Esperando al receptor (intento ${attempt}).`);

    dataConnection = await new Promise((resolve, reject) => {
      const onPeerConnection = conn => resolve(conn);
      const onError = error => reject(error);
      const onDisconnected = () => {
        if (!connectionOpen) reject(new Error('PeerJS perdió la señalización mientras esperaba al receptor.'));
      };
      peer.once('connection', onPeerConnection);
      peer.on('error', onError);
      peer.on('disconnected', onDisconnected);
      unsubscribe = coordinator.onMessage(message => {
        if (message.type === 'receiver-error' && message.method === 'peerjs' && message.attemptId === attemptId) {
          reject(new Error(`El receptor no pudo usar PeerJS: ${message.error}`));
        }
      });
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });

    await Promise.race([
      new Promise((resolve, reject) => {
        if (dataConnection.open) return resolve();
        dataConnection.once('open', resolve);
        dataConnection.once('error', reject);
        dataConnection.once('close', () => reject(new Error('PeerJS cerró el canal antes de abrirlo.')));
      }),
      timeoutPromise(25000, 'El canal PeerJS no llegó a abrirse.', signal)
    ]);
    connectionOpen = true;
    coordinator.updateState({
      method: 'peerjs', attempt, attemptId, peerId, phase: 'transferring',
      file: { name: file.name, size: file.size, type: file.type || 'application/octet-stream' }
    });
    onStatus('Receptor conectado por PeerJS. Enviando archivo…');

    const channel = wrapPeerConnection(dataConnection);
    await sendFileOverChannel(channel, file, { onProgress, signal });
    coordinator.updateState({
      method: 'complete', via: 'peerjs', attemptId,
      file: { name: file.name, size: file.size, type: file.type || 'application/octet-stream' }
    });
    return { method: 'peerjs' };
  } finally {
    unsubscribe();
    try { dataConnection?.close(); } catch {}
    try { peer.destroy(); } catch {}
  }
}

export async function runPeerJsReceiver({ state, coordinator, signal, chooseStorage, onStatus, onMeta, onProgress, onComplete }) {
  const PeerCtor = await loadPeerJs();
  const peer = new PeerCtor(undefined, peerConfig());
  let connection;
  try {
    await Promise.race([
      new Promise((resolve, reject) => {
        peer.once('open', resolve);
        peer.once('error', reject);
      }),
      timeoutPromise(Number(config.peerOpenTimeoutMs) || 15000, 'El receptor no pudo abrir PeerJS.', signal)
    ]);

    onStatus('Conectando al emisor mediante PeerJS…');
    connection = peer.connect(state.peerId, { reliable: true, serialization: 'binary' });
    await Promise.race([
      new Promise((resolve, reject) => {
        connection.once('open', resolve);
        connection.once('error', reject);
        connection.once('close', () => reject(new Error('El emisor PeerJS no está disponible.')));
      }),
      timeoutPromise(25000, 'No fue posible conectar con el emisor PeerJS.', signal)
    ]);

    const channel = wrapPeerConnection(connection);
    onStatus('Conexión PeerJS establecida. Esperando el archivo…');
    return await receiveFileOverChannel(channel, { chooseStorage, onMeta, onProgress, onComplete, signal });
  } catch (error) {
    coordinator.send({ type: 'receiver-error', method: 'peerjs', attemptId: state.attemptId, error: errorText(error) });
    throw error;
  } finally {
    try { connection?.close(); } catch {}
    try { peer.destroy(); } catch {}
  }
}
