import { config, normalizeBinary, sleep, timeoutPromise } from './utils.js';

export class UnifiedChannel {
  constructor({ sendRaw, close, getBufferedAmount, waitBufferedLow, label }) {
    this.sendRaw = sendRaw;
    this.closeRaw = close;
    this.getBufferedAmount = getBufferedAmount;
    this.waitBufferedLowRaw = waitBufferedLow;
    this.label = label;
    this.controlListeners = new Set();
    this.binaryListeners = new Set();
    this.closeListeners = new Set();
  }

  async acceptRaw(raw) {
    if (typeof raw === 'string') {
      try {
        const message = JSON.parse(raw);
        for (const listener of this.controlListeners) listener(message);
        return;
      } catch {}
    }
    const binary = await normalizeBinary(raw);
    if (binary) for (const listener of this.binaryListeners) await listener(binary);
  }

  notifyClose(reason) {
    for (const listener of this.closeListeners) listener(reason);
  }

  onControl(listener) { this.controlListeners.add(listener); return () => this.controlListeners.delete(listener); }
  onBinary(listener) { this.binaryListeners.add(listener); return () => this.binaryListeners.delete(listener); }
  onClose(listener) { this.closeListeners.add(listener); return () => this.closeListeners.delete(listener); }
  sendControl(message) { this.sendRaw(JSON.stringify(message)); }
  sendBinary(buffer) { this.sendRaw(buffer); }
  close() { this.closeRaw?.(); }

  waitForControl(type, timeoutMs, signal) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (callback, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        offControl();
        offClose();
        signal?.removeEventListener('abort', onAbort);
        callback(value);
      };
      const offControl = this.onControl(message => {
        if (message?.type === type) finish(resolve, message);
      });
      const offClose = this.onClose(reason => finish(reject, new Error(reason || 'La conexión se cerró.')));
      const onAbort = () => finish(reject, signal.reason || new DOMException('Cancelado', 'AbortError'));
      const timer = setTimeout(() => finish(reject, new Error(`No se recibió la confirmación “${type}”.`)), timeoutMs);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  async waitForWritable(signal) {
    if (this.waitBufferedLowRaw) return this.waitBufferedLowRaw(signal);
    while ((this.getBufferedAmount?.() || 0) > 4 * 1024 * 1024) {
      if (signal?.aborted) throw signal.reason;
      await sleep(20);
    }
  }
}

export async function sendFileOverChannel(channel, file, { onProgress, signal }) {
  const chunkSize = Number(config.p2pChunkSize) || 64 * 1024;
  const totalChunks = Math.ceil(file.size / chunkSize);
  channel.sendControl({
    type: 'meta',
    file: {
      name: file.name,
      size: file.size,
      type: file.type || 'application/octet-stream',
      totalChunks,
      chunkSize
    }
  });

  await channel.waitForControl('ready', Number(config.receiverReadyTimeoutMs) || 300000, signal);
  const startedAt = Date.now();
  let sent = 0;
  onProgress?.(0, file.size, startedAt);

  for (let index = 0; index < totalChunks; index += 1) {
    if (signal?.aborted) throw signal.reason;
    const start = index * chunkSize;
    const end = Math.min(start + chunkSize, file.size);
    const buffer = await file.slice(start, end).arrayBuffer();
    channel.sendBinary(buffer);
    sent += buffer.byteLength;
    onProgress?.(sent, file.size, startedAt);
    await channel.waitForWritable(signal);
    if (index % 100 === 0) await sleep(0);
  }

  await channel.waitForWritable(signal);
  channel.sendControl({ type: 'end', size: file.size });
  await channel.waitForControl(
    'complete',
    Number(config.completionAckTimeoutMs) || 60000,
    signal
  );
  onProgress?.(file.size, file.size, startedAt);
}

export function receiveFileOverChannel(channel, {
  chooseStorage,
  onMeta,
  onProgress,
  onComplete,
  signal
}) {
  let meta = null;
  let writer = null;
  let mode = 'memory';
  let chunks = [];
  let received = 0;
  let nextIndex = 0;
  let startedAt = null;
  let finished = false;
  let chain = Promise.resolve();

  const cleanup = async (abort = false) => {
    try {
      if (writer && abort) await writer.abort();
    } catch {}
    chunks = [];
    writer = null;
  };

  return new Promise((resolve, reject) => {
    const fail = async error => {
      if (finished) return;
      finished = true;
      offControl(); offBinary(); offClose();
      await cleanup(true);
      reject(error instanceof Error ? error : new Error(String(error)));
    };

    const offClose = channel.onClose(reason => fail(new Error(reason || 'La conexión se cerró antes de completar la transferencia.')));

    const offBinary = channel.onBinary(buffer => {
      chain = chain.then(async () => {
        if (!meta) throw new Error('Llegó información binaria antes de la metadata.');
        if (mode === 'disk') await writer.write(buffer);
        else chunks[nextIndex] = buffer;
        nextIndex += 1;
        received += buffer.byteLength;
        onProgress?.(received, meta.size, startedAt);
      }).catch(fail);
    });

    const offControl = channel.onControl(message => {
      chain = chain.then(async () => {
        if (message?.type === 'meta') {
          meta = message.file;
          received = 0;
          nextIndex = 0;
          onMeta?.(meta);
          const choice = await chooseStorage(meta);
          mode = choice.mode;
          writer = choice.writer || null;
          chunks = mode === 'memory' ? new Array(meta.totalChunks) : [];
          startedAt = Date.now();
          channel.sendControl({ type: 'ready' });
          return;
        }

        if (message?.type === 'end') {
          if (!meta) throw new Error('Se recibió el final sin metadata.');
          if (received !== meta.size) {
            throw new Error(`Tamaño incompleto: se esperaban ${meta.size} bytes y llegaron ${received}.`);
          }
          let result;
          if (mode === 'disk') {
            await writer.close();
            writer = null;
            result = { mode, file: meta };
          } else {
            const missing = chunks.findIndex(item => !item);
            if (missing !== -1) throw new Error(`Falta la parte ${missing + 1} del archivo.`);
            const blob = new Blob(chunks, { type: meta.type || 'application/octet-stream' });
            if (blob.size !== meta.size) throw new Error('El tamaño final del archivo no coincide.');
            result = { mode, file: meta, blob };
          }
          channel.sendControl({ type: 'complete', size: meta.size });
          finished = true;
          offControl(); offBinary(); offClose();
          onProgress?.(meta.size, meta.size, startedAt);
          onComplete?.(result);
          resolve(result);
        }
      }).catch(fail);
    });

    if (signal) signal.addEventListener('abort', () => fail(signal.reason || new DOMException('Cancelado', 'AbortError')), { once: true });
  });
}
