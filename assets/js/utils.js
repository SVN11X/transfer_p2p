export const config = window.TRANSFER_CONFIG || {};

export function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 Bytes';
  const units = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${Number((bytes / Math.pow(1024, index)).toFixed(2))} ${units[index]}`;
}

export function formatSeconds(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '--';
  const total = Math.ceil(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours) return `${hours} h ${minutes} min ${secs} s`;
  if (minutes) return `${minutes} min ${secs} s`;
  return `${secs} s`;
}

export function transferStats(done, total, startedAt) {
  if (!startedAt || done <= 0) return { speed: '0 Bytes/s', remaining: '--' };
  const seconds = Math.max((Date.now() - startedAt) / 1000, 0.001);
  const rate = done / seconds;
  return {
    speed: `${formatBytes(rate)}/s`,
    remaining: formatSeconds(rate > 0 ? Math.max(total - done, 0) / rate : Infinity)
  };
}

export function makeAttemptId(prefix) {
  const random = crypto.getRandomValues(new Uint32Array(2));
  return `${prefix}-${Date.now().toString(36)}-${random[0].toString(36)}${random[1].toString(36)}`;
}

export function errorText(error) {
  if (!error) return 'Error desconocido';
  const type = error.type || error.name;
  const message = error.message || String(error);
  return type && !message.includes(type) ? `${type}: ${message}` : message;
}

export function timeoutPromise(ms, message, signal) {
  return new Promise((_, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    if (signal) {
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(signal.reason || new DOMException('Operación cancelada', 'AbortError'));
      }, { once: true });
    }
  });
}

export function extractSessionId(value) {
  const text = (value || '').trim();
  if (!text) return '';
  try {
    const url = new URL(text);
    return url.searchParams.get('session') || text;
  } catch {
    return text;
  }
}

export function assertWorkerConfigured() {
  const url = String(config.workerUrl || '').trim().replace(/\/$/, '');
  if (!url || url.includes('REEMPLAZAR-POR-TU-WORKER')) {
    throw new Error('Debes desplegar el Worker y colocar su URL real en config.js.');
  }
  return url;
}

export function waitForIceGatheringComplete(pc, timeoutMs = 10000) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', check);
      resolve();
    };
    const check = () => {
      if (pc.iceGatheringState === 'complete') finish();
    };
    const timer = setTimeout(finish, timeoutMs);
    pc.addEventListener('icegatheringstatechange', check);
  });
}

export async function normalizeBinary(value) {
  if (value instanceof ArrayBuffer) return value;
  if (value instanceof Blob) return value.arrayBuffer();
  if (ArrayBuffer.isView(value)) {
    return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
  }
  return null;
}
