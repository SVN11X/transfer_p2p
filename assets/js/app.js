import { Coordinator } from './coordinator.js';
import {
  config, errorText, extractSessionId, formatBytes, makeAttemptId,
  transferStats, assertWorkerConfigured
} from './utils.js';
import { runPeerJsSender, runPeerJsReceiver } from './strategies/peerjs.js';
import { runNativeSender, runNativeReceiver } from './strategies/native.js';
import { runRelaySender, runRelayReceiver } from './strategies/relay.js';

const $ = id => document.getElementById(id);
const ui = {
  apiBadge: $('apiBadge'),
  fileInput: $('fileInput'), fileInfo: $('fileInfo'), createTransferBtn: $('createTransferBtn'),
  resetSenderBtn: $('resetSenderBtn'), shareBox: $('shareBox'), shareLink: $('shareLink'), copyLinkBtn: $('copyLinkBtn'),
  sendProgress: $('sendProgress'), sendProgressLabel: $('sendProgressLabel'), sendPercent: $('sendPercent'), sendBar: $('sendBar'),
  sendStatus: $('sendStatus'), activeMethod: $('activeMethod'), strategyTimeline: $('strategyTimeline'), eventLog: $('eventLog'),
  sessionInput: $('sessionInput'), connectBtn: $('connectBtn'), receiveProgress: $('receiveProgress'),
  receiveProgressLabel: $('receiveProgressLabel'), receivePercent: $('receivePercent'), receiveBar: $('receiveBar'),
  receiveStatus: $('receiveStatus'), receiverMethod: $('receiverMethod'), saveChoice: $('saveChoice')
};

const METHOD_LABELS = {
  peerjs: 'PeerJS',
  native: 'WebRTC nativo',
  relay: 'Relay WebSocket'
};

let selectedFile = null;
let senderCoordinator = null;
let senderAbort = null;
let receiverCoordinator = null;
let receiverAbort = null;
let receiverStateKey = '';
let currentDownloadUrl = null;

function log(message, kind = '') {
  const row = document.createElement('div');
  row.className = `log-entry ${kind ? `log-${kind}` : ''}`;
  const time = new Date().toLocaleTimeString('es-CL', { hour12: false });
  row.innerHTML = `<span class="log-time">[${time}]</span> ${escapeHtml(message)}`;
  ui.eventLog.appendChild(row);
  ui.eventLog.scrollTop = ui.eventLog.scrollHeight;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[char]);
}

function setTimeline(method, state, result) {
  const item = ui.strategyTimeline.querySelector(`[data-method="${method}"]`);
  if (!item) return;
  item.classList.remove('running', 'success', 'failed', 'skipped');
  if (state) item.classList.add(state);
  item.querySelector('.timeline-result').textContent = result;
}

function resetTimeline() {
  for (const method of ['peerjs', 'native', 'relay']) setTimeline(method, '', 'Pendiente');
}

function setMethod(text, receiver = false) {
  (receiver ? ui.receiverMethod : ui.activeMethod).textContent = text;
}

function setProgress(kind, done, total, startedAt, labelPrefix) {
  const percent = total ? Math.min(100, Math.floor((done / total) * 100)) : 100;
  const stats = transferStats(done, total, startedAt);
  const progress = kind === 'send'
    ? { box: ui.sendProgress, bar: ui.sendBar, percent: ui.sendPercent, label: ui.sendProgressLabel }
    : { box: ui.receiveProgress, bar: ui.receiveBar, percent: ui.receivePercent, label: ui.receiveProgressLabel };
  progress.box.classList.remove('hidden');
  progress.bar.style.width = `${percent}%`;
  progress.percent.textContent = `${percent}%`;
  progress.label.textContent = done > 0 && done < total
    ? `${labelPrefix}: ${formatBytes(done)} de ${formatBytes(total)} · ${stats.speed} · faltan ${stats.remaining}`
    : `${labelPrefix}: ${formatBytes(done)} de ${formatBytes(total)}`;
}

function clearProgress(kind) {
  const progress = kind === 'send'
    ? { box: ui.sendProgress, bar: ui.sendBar, percent: ui.sendPercent }
    : { box: ui.receiveProgress, bar: ui.receiveBar, percent: ui.receivePercent };
  progress.box.classList.add('hidden');
  progress.bar.style.width = '0%';
  progress.percent.textContent = '0%';
}

function shareUrl(sessionId) {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('session', sessionId);
  return url.toString();
}

async function checkApi() {
  try {
    assertWorkerConfigured();
    const coordinator = new Coordinator({ role: 'receiver' });
    const health = await coordinator.health();
    ui.apiBadge.textContent = health.relay ? 'API gratuita conectada' : 'API conectada';
    ui.apiBadge.className = 'badge badge-ok';
  } catch (error) {
    ui.apiBadge.textContent = 'API no configurada';
    ui.apiBadge.className = 'badge badge-error';
    console.warn(errorText(error));
  }
}

ui.fileInput.addEventListener('change', event => {
  selectedFile = event.target.files?.[0] || null;
  if (!selectedFile) {
    ui.fileInfo.textContent = 'Todavía no has seleccionado un archivo.';
    ui.createTransferBtn.disabled = true;
    return;
  }
  ui.fileInfo.textContent = `${selectedFile.name} · ${formatBytes(selectedFile.size)}`;
  ui.createTransferBtn.disabled = false;
});

ui.copyLinkBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(ui.shareLink.value);
    ui.copyLinkBtn.textContent = 'Copiado';
  } catch {
    ui.shareLink.select();
    document.execCommand('copy');
    ui.copyLinkBtn.textContent = 'Copiado';
  }
  setTimeout(() => { ui.copyLinkBtn.textContent = 'Copiar'; }, 1600);
});

ui.createTransferBtn.addEventListener('click', async () => {
  if (selectedFile) await startSender(selectedFile);
});

ui.resetSenderBtn.addEventListener('click', resetSender);

async function startSender(file) {
  resetSender(false);
  selectedFile = file;
  ui.fileInfo.textContent = `${file.name} · ${formatBytes(file.size)}`;
  ui.createTransferBtn.disabled = true;
  ui.fileInput.disabled = true;
  ui.sendStatus.textContent = 'Creando el enlace estable de transferencia…';
  setMethod('Preparando');
  log(`Archivo seleccionado: ${file.name} (${formatBytes(file.size)}).`);
  let sessionCreated = false;

  try {
    senderCoordinator = new Coordinator({ role: 'sender' });
    const session = await senderCoordinator.createSession(file);
    sessionCreated = true;
    await senderCoordinator.connect();
    senderCoordinator.onMessage(message => {
      if (message.type === 'coordinator-disconnected') log('Se cerró el WebSocket del coordinador.', 'error');
      if (message.type === 'coordinator-polling') log(`Coordinación cambiada a HTTPS periódico: ${message.reason}`, 'ok');
      if (message.type === 'coordinator-websocket') log('Coordinación en tiempo real mediante WebSocket.', 'ok');
      if (message.type === 'coordinator-send-error') log(`Error al actualizar el coordinador: ${message.error}`, 'error');
    });

    ui.shareLink.value = shareUrl(session.sessionId);
    ui.shareBox.classList.remove('hidden');
    ui.resetSenderBtn.classList.remove('hidden');
    log(`Enlace estable generado. Caduca: ${new Date(session.expiresAt).toLocaleString('es-CL')}.`, 'ok');

    senderAbort = new AbortController();
    await runSenderFallbacks(file, senderCoordinator, senderAbort.signal);
  } catch (error) {
    if (senderAbort?.signal.aborted) return;
    setMethod('Error');
    ui.sendStatus.textContent = sessionCreated
      ? `La transferencia terminó con error: ${errorText(error)}`
      : `No se pudo iniciar: ${errorText(error)}`;
    log(`${sessionCreated ? 'Error final' : 'Error inicial'}: ${errorText(error)}`, 'error');
    ui.createTransferBtn.disabled = false;
    ui.fileInput.disabled = false;
  }
}

async function runSenderFallbacks(file, coordinator, signal) {
  const strategies = [
    {
      method: 'peerjs', label: METHOD_LABELS.peerjs,
      retries: Math.max(1, Number(config.peerJsRetries) || 2),
      run: runPeerJsSender
    },
    {
      method: 'native', label: METHOD_LABELS.native,
      retries: Math.max(1, Number(config.nativeRetries) || 2),
      run: runNativeSender
    },
    {
      method: 'relay', label: METHOD_LABELS.relay,
      retries: Math.max(1, Number(config.relayRetries) || 2),
      run: runRelaySender
    }
  ];

  for (let strategyIndex = 0; strategyIndex < strategies.length; strategyIndex += 1) {
    const strategy = strategies[strategyIndex];
    let lastError = new Error(`${strategy.label} no pudo iniciarse.`);
    setMethod(strategy.label);
    setTimeline(strategy.method, 'running', 'Iniciando');

    for (let attempt = 1; attempt <= strategy.retries; attempt += 1) {
      const attemptId = makeAttemptId(strategy.method);
      try {
        setTimeline(strategy.method, 'running', `Intento ${attempt}/${strategy.retries}`);
        log(`${strategy.label}: intento ${attempt} de ${strategy.retries}.`);
        const result = await strategy.run({
          file, coordinator, attempt, attemptId, signal,
          onStatus: text => { ui.sendStatus.textContent = text; },
          onProgress: (done, total, startedAt) => setProgress('send', done, total, startedAt, 'Enviando')
        });
        setTimeline(strategy.method, 'success', 'Completado');
        ui.sendStatus.textContent = `Archivo enviado correctamente mediante ${strategy.label}.`;
        setMethod(`${strategy.label} ✓`);
        log(`${strategy.label}: transferencia completada.`, 'ok');
        for (const remaining of strategies.slice(strategyIndex + 1)) {
          setTimeline(remaining.method, 'skipped', 'No necesario');
        }
        return result;
      } catch (error) {
        if (signal.aborted) throw error;
        lastError = error;
        log(`${strategy.label}, intento ${attempt}: ${errorText(error)}`, 'error');
        if (attempt < strategy.retries) {
          ui.sendStatus.textContent = `${strategy.label} falló. Mostrando el error y reintentando automáticamente…`;
          setTimeline(strategy.method, 'running', `Error · reintento ${attempt + 1}`);
        }
      }
    }

    setTimeline(strategy.method, 'failed', 'Falló');
    const next = strategies[strategyIndex + 1];
    if (next) {
      ui.sendStatus.textContent = `${strategy.label} no funcionó. Avanzando a ${next.label}…`;
      log(`${strategy.label} agotó sus reintentos. Se cambia a ${next.label}.`, 'error');
      coordinator.updateState({
        method: 'switching', from: strategy.method, to: next.method,
        error: errorText(lastError)
      });
      clearProgress('send');
      continue;
    }

    setMethod('Sin opciones');
    ui.sendStatus.textContent = `Todas las opciones fallaron: ${errorText(lastError)}`;
    log(`Todas las estrategias gratuitas fallaron: ${errorText(lastError)}`, 'error');
    coordinator.updateState({ method: 'failed', error: errorText(lastError) });
    throw lastError;
  }
}

function resetSender(clearFile = true) {
  try { senderAbort?.abort(new DOMException('Transferencia reiniciada', 'AbortError')); } catch {}
  senderAbort = null;
  senderCoordinator?.close();
  senderCoordinator = null;
  ui.shareBox.classList.add('hidden');
  ui.resetSenderBtn.classList.add('hidden');
  ui.eventLog.innerHTML = '';
  clearProgress('send');
  resetTimeline();
  setMethod('Sin iniciar');
  ui.sendStatus.textContent = 'Selecciona un archivo para comenzar.';
  ui.fileInput.disabled = false;
  if (clearFile) {
    selectedFile = null;
    ui.fileInput.value = '';
    ui.fileInfo.textContent = 'Todavía no has seleccionado un archivo.';
    ui.createTransferBtn.disabled = true;
  } else {
    ui.createTransferBtn.disabled = !selectedFile;
  }
}

ui.connectBtn.addEventListener('click', () => {
  const id = extractSessionId(ui.sessionInput.value);
  if (!id) {
    ui.receiveStatus.textContent = 'Pega un enlace o un código válido.';
    return;
  }
  startReceiver(id).catch(error => {
    ui.receiveStatus.textContent = `No se pudo conectar: ${errorText(error)}`;
    ui.connectBtn.disabled = false;
  });
});

async function startReceiver(sessionId) {
  resetReceiver();
  ui.sessionInput.value = sessionId;
  ui.connectBtn.disabled = true;
  ui.receiveStatus.textContent = 'Conectando con el coordinador de la transferencia…';
  setMethod('Conectando', true);

  receiverCoordinator = new Coordinator({ sessionId, role: 'receiver' });
  receiverCoordinator.onMessage(handleReceiverMessage);
  await receiverCoordinator.connect();
  ui.receiveStatus.textContent = 'Enlace conectado. Esperando la estrategia del emisor…';
  setMethod('Esperando', true);
}

function handleReceiverMessage(message) {
  if (message.type === 'state' && message.state) activateReceiverState(message.state);
  if (message.type === 'coordinator-disconnected') ui.receiveStatus.textContent = 'Se cerró el WebSocket de coordinación. Cambiando a consultas HTTPS…';
  if (message.type === 'coordinator-polling') ui.receiveStatus.textContent = 'Conectado mediante coordinación HTTPS periódica.';
  if (message.type === 'coordinator-websocket') ui.receiveStatus.textContent = 'Coordinador conectado en tiempo real.';
  if (message.type === 'coordinator-failed') ui.receiveStatus.textContent = 'No se pudo restablecer la coordinación con Cloudflare.';
  if (message.type === 'expired') ui.receiveStatus.textContent = 'Este enlace ha caducado.';
}

function stateKey(state) {
  return `${state.method}:${state.attemptId || ''}:${state.phase || ''}`;
}

async function activateReceiverState(state) {
  if (state.method === 'switching') {
    receiverAbort?.abort(new DOMException('El emisor cambió de estrategia', 'AbortError'));
    receiverStateKey = '';
    setMethod('Cambiando', true);
    ui.receiveStatus.textContent = `${METHOD_LABELS[state.from] || state.from} falló. El sistema avanza automáticamente a ${METHOD_LABELS[state.to] || state.to}.`;
    clearSaveChoice();
    clearProgress('receive');
    return;
  }

  if (state.method === 'failed') {
    receiverAbort?.abort(new DOMException('Todas las estrategias fallaron', 'AbortError'));
    setMethod('Error', true);
    ui.receiveStatus.textContent = `No fue posible completar la transferencia: ${state.error}`;
    return;
  }

  if (state.method === 'complete') {
    setMethod(`${METHOD_LABELS[state.via] || state.via || 'Transferencia'} ✓`, true);
    return;
  }

  if (!['peerjs', 'native', 'relay'].includes(state.method)) return;
  const key = `${state.method}:${state.attemptId}`;
  if (receiverStateKey === key) return;
  receiverStateKey = key;
  receiverAbort?.abort(new DOMException('Nueva estrategia recibida', 'AbortError'));
  receiverAbort = new AbortController();
  clearSaveChoice();
  clearProgress('receive');
  setMethod(METHOD_LABELS[state.method], true);

  const activeSignal = receiverAbort.signal;
  const common = {
    state,
    coordinator: receiverCoordinator,
    signal: activeSignal,
    chooseStorage: meta => chooseSaveDestination(meta, activeSignal),
    onStatus: text => { ui.receiveStatus.textContent = text; },
    onMeta: meta => { ui.receiveStatus.textContent = `Archivo entrante: ${meta.name} (${formatBytes(meta.size)}).`; },
    onProgress: (done, total, startedAt) => setProgress('receive', done, total, startedAt, 'Recibiendo'),
    onComplete: finishReceiverDownload
  };

  try {
    if (state.method === 'peerjs') await runPeerJsReceiver(common);
    else if (state.method === 'native') await runNativeReceiver(common);
    else await runRelayReceiver(common);
    setMethod(`${METHOD_LABELS[state.method]} ✓`, true);
  } catch (error) {
    if (activeSignal.aborted) return;
    ui.receiveStatus.textContent = `${METHOD_LABELS[state.method]} falló: ${errorText(error)}. Esperando la siguiente opción…`;
  }
}

function chooseSaveDestination(meta, signal) {
  if (meta.size < (Number(config.largeFileThreshold) || 512 * 1024 * 1024)) {
    return Promise.resolve({ mode: 'memory', writer: null });
  }
  if (!window.isSecureContext || !window.showSaveFilePicker) {
    ui.receiveStatus.textContent = 'Archivo grande: este navegador usará memoria porque no admite guardado directo.';
    return Promise.resolve({ mode: 'memory', writer: null });
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', abort);
      resolve(value);
    };
    const abort = () => {
      if (settled) return;
      settled = true;
      clearSaveChoice();
      reject(signal.reason || new DOMException('Selección cancelada', 'AbortError'));
    };
    signal?.addEventListener('abort', abort, { once: true });
    ui.saveChoice.innerHTML = '';
    ui.saveChoice.classList.remove('hidden');
    const text = document.createElement('p');
    text.textContent = `${meta.name} pesa ${formatBytes(meta.size)}. Se recomienda guardarlo directamente en disco.`;
    const actions = document.createElement('div');
    actions.className = 'choice-actions';
    const disk = document.createElement('button');
    disk.className = 'button button-success';
    disk.type = 'button';
    disk.textContent = 'Guardar directo en disco';
    disk.onclick = async () => {
      try {
        const handle = await window.showSaveFilePicker({ suggestedName: meta.name });
        const writer = await handle.createWritable();
        clearSaveChoice();
        finish({ mode: 'disk', writer });
      } catch (error) {
        if (error.name !== 'AbortError') ui.receiveStatus.textContent = `No se pudo abrir el guardado directo: ${errorText(error)}`;
      }
    };
    const memory = document.createElement('button');
    memory.className = 'button button-ghost';
    memory.type = 'button';
    memory.textContent = 'Usar memoria del navegador';
    memory.onclick = () => { clearSaveChoice(); finish({ mode: 'memory', writer: null }); };
    actions.append(disk, memory);
    ui.saveChoice.append(text, actions);
  });
}

function clearSaveChoice() {
  ui.saveChoice.classList.add('hidden');
  ui.saveChoice.innerHTML = '';
}

function finishReceiverDownload(result) {
  clearSaveChoice();
  if (result.mode === 'disk') {
    ui.receiveStatus.textContent = `Archivo guardado completamente: ${result.file.name}.`;
    return;
  }
  if (currentDownloadUrl) URL.revokeObjectURL(currentDownloadUrl);
  currentDownloadUrl = URL.createObjectURL(result.blob);
  const anchor = document.createElement('a');
  anchor.href = currentDownloadUrl;
  anchor.download = result.file.name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  ui.receiveStatus.textContent = `Descarga completada: ${result.file.name} (${formatBytes(result.file.size)}).`;
  setTimeout(() => {
    if (currentDownloadUrl) {
      URL.revokeObjectURL(currentDownloadUrl);
      currentDownloadUrl = null;
    }
  }, 60000);
}

function resetReceiver() {
  receiverAbort?.abort(new DOMException('Recepción reiniciada', 'AbortError'));
  receiverAbort = null;
  receiverCoordinator?.close();
  receiverCoordinator = null;
  receiverStateKey = '';
  ui.connectBtn.disabled = false;
  clearSaveChoice();
  clearProgress('receive');
  setMethod('Sin conectar', true);
}

const initialSession = new URLSearchParams(window.location.search).get('session');
if (initialSession) {
  ui.sessionInput.value = initialSession;
  startReceiver(initialSession).catch(error => {
    ui.receiveStatus.textContent = `No se pudo abrir el enlace: ${errorText(error)}`;
    ui.connectBtn.disabled = false;
  });
}

window.addEventListener('beforeunload', () => {
  senderAbort?.abort();
  receiverAbort?.abort();
  senderCoordinator?.close();
  receiverCoordinator?.close();
  if (currentDownloadUrl) URL.revokeObjectURL(currentDownloadUrl);
});

resetTimeline();
checkApi();
