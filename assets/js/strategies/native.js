import { config, errorText, timeoutPromise, waitForIceGatheringComplete } from '../utils.js';
import { UnifiedChannel, sendFileOverChannel, receiveFileOverChannel } from '../transport.js';

function wrapRtcDataChannel(dc) {
  dc.binaryType = 'arraybuffer';
  const channel = new UnifiedChannel({
    label: 'WebRTC nativo',
    sendRaw: value => dc.send(value),
    close: () => dc.close(),
    getBufferedAmount: () => dc.bufferedAmount,
    waitBufferedLow: async signal => {
      if (dc.bufferedAmount <= 2 * 1024 * 1024) return;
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
  dc.addEventListener('message', event => channel.acceptRaw(event.data));
  dc.addEventListener('close', () => channel.notifyClose('El canal WebRTC nativo se cerró.'));
  dc.addEventListener('error', () => channel.notifyClose('Error en el canal WebRTC nativo.'));
  return channel;
}

function createPeerConnection() {
  return new RTCPeerConnection({ iceServers: config.iceServers || [] });
}

export async function runNativeSender({ file, coordinator, attempt, attemptId, signal, onStatus, onProgress }) {
  const pc = createPeerConnection();
  const dc = pc.createDataChannel('file-transfer', { ordered: true });
  let unsubscribe = () => {};
  try {
    dc.binaryType = 'arraybuffer';
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitForIceGatheringComplete(pc, 10000);

    coordinator.updateState({
      method: 'native', attempt, attemptId, phase: 'waiting-receiver',
      offer: pc.localDescription,
      file: { name: file.name, size: file.size, type: file.type || 'application/octet-stream' }
    });
    onStatus(`WebRTC nativo preparado. Esperando respuesta (intento ${attempt}).`);

    const answer = await Promise.race([
      new Promise((resolve, reject) => {
        unsubscribe = coordinator.onMessage(message => {
          if (message.type === 'native-answer' && message.attemptId === attemptId) resolve(message.answer);
          if (message.type === 'receiver-error' && message.method === 'native' && message.attemptId === attemptId) {
            reject(new Error(`El receptor no pudo usar WebRTC nativo: ${message.error}`));
          }
        });
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
      timeoutPromise(Number(config.nativeConnectTimeoutMs) || 30000, 'El receptor no respondió a la oferta WebRTC nativa.', signal)
    ]);
    await pc.setRemoteDescription(answer);

    await Promise.race([
      new Promise((resolve, reject) => {
        if (dc.readyState === 'open') return resolve();
        dc.addEventListener('open', resolve, { once: true });
        dc.addEventListener('error', () => reject(new Error('Falló el DataChannel WebRTC nativo.')), { once: true });
        pc.addEventListener('iceconnectionstatechange', () => {
          if (pc.iceConnectionState === 'failed') reject(new Error('La negociación ICE falló.'));
        });
      }),
      timeoutPromise(Number(config.nativeConnectTimeoutMs) || 30000, 'WebRTC nativo no consiguió establecer el canal.', signal)
    ]);

    coordinator.updateState({
      method: 'native', attempt, attemptId, phase: 'transferring',
      file: { name: file.name, size: file.size, type: file.type || 'application/octet-stream' }
    });
    onStatus('Canal WebRTC nativo conectado. Enviando archivo…');
    const channel = wrapRtcDataChannel(dc);
    await sendFileOverChannel(channel, file, { onProgress, signal });
    coordinator.updateState({
      method: 'complete', via: 'native', attemptId,
      file: { name: file.name, size: file.size, type: file.type || 'application/octet-stream' }
    });
    return { method: 'native' };
  } finally {
    unsubscribe();
    try { dc.close(); } catch {}
    try { pc.close(); } catch {}
  }
}

export async function runNativeReceiver({ state, coordinator, signal, chooseStorage, onStatus, onMeta, onProgress, onComplete }) {
  const pc = createPeerConnection();
  try {
    const dataChannelPromise = new Promise((resolve, reject) => {
      pc.addEventListener('datachannel', event => resolve(event.channel), { once: true });
      pc.addEventListener('iceconnectionstatechange', () => {
        if (pc.iceConnectionState === 'failed') reject(new Error('La negociación ICE falló en el receptor.'));
      });
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });

    onStatus('Respondiendo a la conexión WebRTC nativa…');
    await pc.setRemoteDescription(state.offer);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await waitForIceGatheringComplete(pc, 10000);
    coordinator.send({ type: 'native-answer', attemptId: state.attemptId, answer: pc.localDescription });

    const dc = await Promise.race([
      dataChannelPromise,
      timeoutPromise(Number(config.nativeConnectTimeoutMs) || 30000, 'No llegó el canal WebRTC nativo.', signal)
    ]);
    dc.binaryType = 'arraybuffer';
    if (dc.readyState !== 'open') {
      await Promise.race([
        new Promise((resolve, reject) => {
          dc.addEventListener('open', resolve, { once: true });
          dc.addEventListener('error', () => reject(new Error('El canal WebRTC nativo falló.')), { once: true });
        }),
        timeoutPromise(Number(config.nativeConnectTimeoutMs) || 30000, 'El canal WebRTC nativo no abrió.', signal)
      ]);
    }

    onStatus('Conexión WebRTC nativa establecida. Esperando el archivo…');
    const channel = wrapRtcDataChannel(dc);
    return await receiveFileOverChannel(channel, { chooseStorage, onMeta, onProgress, onComplete, signal });
  } catch (error) {
    coordinator.send({ type: 'receiver-error', method: 'native', attemptId: state.attemptId, error: errorText(error) });
    throw error;
  } finally {
    try { pc.close(); } catch {}
  }
}
