import { assertWorkerConfigured } from './utils.js';

export class Coordinator {
  constructor({ sessionId = null, senderToken = null, role }) {
    this.baseUrl = assertWorkerConfigured();
    this.sessionId = sessionId;
    this.senderToken = senderToken;
    this.role = role;
    this.ws = null;
    this.listeners = new Set();
    this.closedByUser = false;
    this.connecting = null;
    this.pollTimer = null;
    this.polling = false;
    this.lastStateSerialized = '';
    this.lastMessageSeq = 0;
    this.httpSendChain = Promise.resolve();
  }

  async health() {
    const response = await fetch(`${this.baseUrl}/api/health`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`La API respondió HTTP ${response.status}.`);
    return response.json();
  }

  async createSession(file) {
    const response = await fetch(`${this.baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: file.name,
        size: file.size,
        type: file.type || 'application/octet-stream',
        lastModified: file.lastModified
      })
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || `No se pudo crear la sesión (HTTP ${response.status}).`);
    this.sessionId = payload.sessionId;
    this.senderToken = payload.senderToken;
    return payload;
  }

  onMessage(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(message) {
    for (const listener of this.listeners) {
      try { listener(message); } catch (error) { console.error(error); }
    }
  }

  websocketUrl() {
    const base = new URL(this.baseUrl);
    base.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
    base.pathname = `/api/sessions/${encodeURIComponent(this.sessionId)}/ws`;
    base.searchParams.set('role', this.role);
    if (this.role === 'sender' && this.senderToken) base.searchParams.set('token', this.senderToken);
    return base.toString();
  }

  async connect() {
    if (this.ws?.readyState === 1 || this.polling) return;
    if (this.connecting) return this.connecting;
    this.closedByUser = false;
    this.connecting = this.openWebSocket()
      .catch(async error => {
        await this.startPolling();
        this.emit({ type: 'coordinator-polling', reason: error.message });
      })
      .finally(() => { this.connecting = null; });
    return this.connecting;
  }

  openWebSocket() {
    return new Promise((resolve, reject) => {
      let opened = false;
      let settled = false;
      const ws = new WebSocket(this.websocketUrl());
      this.ws = ws;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { ws.close(); } catch {}
        reject(new Error('Tiempo agotado al conectar por WebSocket.'));
      }, 10000);

      ws.onopen = () => {
        opened = true;
        settled = true;
        clearTimeout(timer);
        this.stopPolling();
        this.emit({ type: 'coordinator-websocket' });
        resolve();
      };

      ws.onmessage = event => {
        try { this.emit(JSON.parse(event.data)); }
        catch { this.emit({ type: 'raw', data: event.data }); }
      };

      ws.onerror = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error('No fue posible usar el WebSocket de Cloudflare.'));
        }
      };

      ws.onclose = () => {
        clearTimeout(timer);
        this.ws = null;
        if (!opened && !settled) {
          settled = true;
          reject(new Error('Cloudflare cerró el WebSocket antes de conectarse.'));
          return;
        }
        if (opened && !this.closedByUser) {
          this.emit({ type: 'coordinator-disconnected' });
          this.startPolling()
            .then(() => this.emit({ type: 'coordinator-polling', reason: 'El WebSocket se cerró.' }))
            .catch(error => this.emit({ type: 'coordinator-failed', error: error.message }));
        }
      };
    });
  }

  async startPolling() {
    if (this.polling || this.closedByUser) return;
    await this.pollOnce();
    this.polling = true;
    this.pollTimer = setInterval(() => {
      this.pollOnce().catch(error => this.emit({ type: 'coordinator-poll-error', error: error.message }));
    }, 1200);
  }

  stopPolling() {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
    this.polling = false;
  }

  async pollOnce() {
    const response = await fetch(`${this.baseUrl}/api/sessions/${encodeURIComponent(this.sessionId)}/state`, {
      cache: 'no-store'
    });
    if (response.status === 410 || response.status === 404) {
      this.emit({ type: 'expired' });
      return;
    }
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || `Consulta de estado HTTP ${response.status}.`);

    if (payload.state) {
      const serialized = JSON.stringify(payload.state);
      if (serialized !== this.lastStateSerialized) {
        this.lastStateSerialized = serialized;
        this.emit({ type: 'state', state: payload.state });
      }
    }

    if (this.role === 'sender' && payload.message && Number(payload.messageSeq) > this.lastMessageSeq) {
      this.lastMessageSeq = Number(payload.messageSeq);
      this.emit(payload.message);
    }
  }

  send(message) {
    if (this.ws?.readyState === 1) {
      this.ws.send(JSON.stringify(message));
      return;
    }
    this.httpSendChain = this.httpSendChain
      .then(() => this.sendHttp(message))
      .catch(error => this.emit({ type: 'coordinator-send-error', error: error.message }));
  }

  async sendHttp(message) {
    let path;
    const headers = { 'content-type': 'application/json' };
    if (message.type === 'state' && this.role === 'sender') {
      path = 'state';
      headers.authorization = `Bearer ${this.senderToken}`;
    } else if (this.role === 'receiver' && ['native-answer', 'receiver-error'].includes(message.type)) {
      path = 'message';
    } else {
      return;
    }
    const response = await fetch(`${this.baseUrl}/api/sessions/${encodeURIComponent(this.sessionId)}/${path}`, {
      method: 'POST', headers, body: JSON.stringify(message)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || `Envío HTTP ${response.status}.`);
  }

  updateState(state) {
    this.send({ type: 'state', state });
  }

  authHeaders() {
    return { authorization: `Bearer ${this.senderToken}` };
  }

  close() {
    this.closedByUser = true;
    this.stopPolling();
    try { this.ws?.close(1000, 'Cierre normal'); } catch {}
    this.ws = null;
  }
}
