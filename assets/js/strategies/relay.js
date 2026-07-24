import { config, errorText, timeoutPromise } from '../utils.js';
import { UnifiedChannel, sendFileOverChannel, receiveFileOverChannel } from '../transport.js';

function relayUrl(coordinator, role, attemptId) {
  const url = new URL(coordinator.baseUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = `/api/sessions/${encodeURIComponent(coordinator.sessionId)}/relay`;
  url.search = '';
  url.searchParams.set('role', role);
  url.searchParams.set('attemptId', attemptId);
  if (role === 'sender') url.searchParams.set('token', coordinator.senderToken);
  return url.toString();
}

function wrapRelaySocket(ws) {
  ws.binaryType = 'arraybuffer';
  const channel = new UnifiedChannel({
    label: 'Relay WebSocket',
    sendRaw: value => {
      if (ws.readyState !== WebSocket.OPEN) throw new Error('El relay WebSocket no está abierto.');
      ws.send(value);
    },
    close: () => ws.close(1000, 'Transferencia terminada'),
    getBufferedAmount: () => ws.bufferedAmount,
    waitBufferedLow: async signal => {
      if (ws.bufferedAmount <= 2 * 1024 * 1024) return;
      ws.bufferedAmountLowThreshold = 1024 * 1024;
      await new Promise((resolve, reject) => {
        const finish = () => { cleanup(); resolve(); };
        const abort = () => { cleanup(); reject(signal?.reason || new DOMException('Cancelado', 'AbortError')); };
        const cleanup = () => {
          clearTimeout(timer);
          ws.removeEventListener('bufferedamountlow', finish);
          signal?.removeEventListener('abort', abort);
        };
        const timer = setTimeout(finish, 150);
        ws.addEventListener('bufferedamountlow', finish, { once: true });
        signal?.addEventListener('abort', abort, { once: true });
      });
    }
  });

  ws.addEventListener('message', event => channel.acceptRaw(event.data));
  ws.addEventListener('close', event => {
    const detail = event.reason ? `: ${event.reason}` : '';
    channel.notifyClose(`El relay WebSocket se cerró${detail}.`);
  });
  ws.addEventListener('error', () => channel.notifyClose('Ocurrió un error en el relay WebSocket.'));
  channel.onControl(message => {
    if (message?.type === 'relay-peer-left') {
      channel.notifyClose(message.message || 'El otro navegador se desconectó del relay.');
    }
  });
  return channel;
}

async function openRelay(coordinator, role, attemptId, signal) {
  const ws = new WebSocket(relayUrl(coordinator, role, attemptId));
  const channel = wrapRelaySocket(ws);
  const readyPromise = channel.waitForControl(
    'relay-ready',
    Number(config.relayConnectTimeoutMs) || 30000,
    signal
  );

  try {
    await Promise.race([
      new Promise((resolve, reject) => {
        if (ws.readyState === WebSocket.OPEN) return resolve();
        ws.addEventListener('open', resolve, { once: true });
        ws.addEventListener('error', () => reject(new Error('No se pudo abrir el relay WebSocket de Cloudflare.')), { once: true });
        ws.addEventListener('close', event => reject(new Error(event.reason || 'Cloudflare cerró el relay antes de conectarse.')), { once: true });
      }),
      timeoutPromise(Number(config.relayConnectTimeoutMs) || 30000, 'Tiempo agotado al abrir el relay WebSocket.', signal)
    ]);
    await readyPromise;
    return { ws, channel };
  } catch (error) {
    try { ws.close(); } catch {}
    throw error;
  }
}

export async function runRelaySender({ file, coordinator, attempt, attemptId, signal, onStatus, onProgress }) {
  coordinator.updateState({
    method: 'relay', attempt, attemptId, phase: 'waiting-receiver',
    file: { name: file.name, size: file.size, type: file.type || 'application/octet-stream' }
  });
  onStatus(`Relay WebSocket preparado. Esperando al receptor (intento ${attempt}).`);

  const { ws, channel } = await openRelay(coordinator, 'sender', attemptId, signal);
  try {
    await channel.waitForControl(
      'relay-receiver-ready',
      Number(config.receiverReadyTimeoutMs) || 300000,
      signal
    );

    coordinator.updateState({
      method: 'relay', attempt, attemptId, phase: 'transferring',
      file: { name: file.name, size: file.size, type: file.type || 'application/octet-stream' }
    });
    onStatus('Ambos navegadores están conectados al relay. Enviando archivo…');
    await sendFileOverChannel(channel, file, { onProgress, signal });
    coordinator.updateState({
      method: 'complete', via: 'relay', attemptId,
      file: { name: file.name, size: file.size, type: file.type || 'application/octet-stream' }
    });
    return { method: 'relay' };
  } finally {
    try { ws.close(1000, 'Transferencia terminada'); } catch {}
  }
}

export async function runRelayReceiver({ state, coordinator, signal, chooseStorage, onStatus, onMeta, onProgress, onComplete }) {
  let ws;
  try {
    onStatus('Conectando al relay WebSocket gratuito…');
    const opened = await openRelay(coordinator, 'receiver', state.attemptId, signal);
    ws = opened.ws;
    const channel = opened.channel;

    onStatus('Relay conectado. Preparando la recepción del archivo…');
    const receivePromise = receiveFileOverChannel(channel, {
      chooseStorage, onMeta, onProgress, onComplete, signal
    });
    channel.sendControl({ type: 'relay-receiver-ready', attemptId: state.attemptId });
    return await receivePromise;
  } catch (error) {
    coordinator.send({
      type: 'receiver-error', method: 'relay', attemptId: state.attemptId,
      error: errorText(error)
    });
    throw error;
  } finally {
    try { ws?.close(1000, 'Recepción terminada'); } catch {}
  }
}
