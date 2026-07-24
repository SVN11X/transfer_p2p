import { DurableObject } from 'cloudflare:workers';

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8' };
const SESSION_ID_RE = /^[A-Za-z0-9_-]{16,80}$/;
const ATTEMPT_ID_RE = /^[A-Za-z0-9_-]{8,140}$/;

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders }
  });
}

function randomToken(byteLength = 24) {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function safeFilename(value) {
  const text = String(value || 'archivo').replace(/[\r\n"\\]/g, '_').trim();
  return text.slice(0, 220) || 'archivo';
}

function configuredOrigin(env) {
  return String(env.ALLOWED_ORIGIN || '*').trim();
}

function originAllowed(request, env) {
  const configured = configuredOrigin(env);
  const origin = request.headers.get('origin');
  return configured === '*' || !origin || origin === configured;
}

function corsHeaders(request, env) {
  const configured = configuredOrigin(env);
  const origin = request.headers.get('origin');
  const allowOrigin = configured === '*' ? '*' : (origin === configured ? origin : configured);
  return {
    'access-control-allow-origin': allowOrigin,
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'access-control-allow-headers': 'authorization,content-type',
    'access-control-max-age': '86400',
    'vary': 'Origin'
  };
}

function withCors(response, request, env) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders(request, env))) headers.set(key, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

function bearerToken(request) {
  const value = request.headers.get('authorization') || '';
  return value.startsWith('Bearer ') ? value.slice(7) : '';
}

function parseSessionPath(pathname) {
  const match = pathname.match(/^\/api\/sessions\/([^/]+)(?:\/(.*))?$/);
  if (!match) return null;
  const id = decodeURIComponent(match[1]);
  if (!SESSION_ID_RE.test(id)) return null;
  return { id, action: match[2] || '' };
}

function sessionStub(env, id) {
  return env.SESSIONS.getByName(id);
}

async function verifySender(env, id, request) {
  const token = bearerToken(request);
  if (!token) return false;
  const response = await sessionStub(env, id).fetch(
    `https://session.internal/verify?token=${encodeURIComponent(token)}`
  );
  return response.status === 204;
}

async function internalPost(env, id, path, payload) {
  return sessionStub(env, id).fetch(`https://session.internal/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload)
  });
}

async function handleSessionCreate(request, env) {
  const metadata = await request.json().catch(() => null);
  const size = Number(metadata?.size);
  if (!metadata || typeof metadata.name !== 'string' || !Number.isFinite(size) || size < 0) {
    return json({ error: 'Metadata de archivo inválida.' }, 400);
  }

  const sessionId = randomToken(18);
  const senderToken = randomToken(32);
  const hours = Math.min(168, Math.max(1, Number(env.SESSION_TTL_HOURS) || 4));
  const expiresAt = Date.now() + hours * 60 * 60 * 1000;
  const file = {
    name: safeFilename(metadata.name),
    size,
    type: String(metadata.type || 'application/octet-stream').slice(0, 150),
    lastModified: Number(metadata.lastModified) || 0
  };

  const response = await internalPost(env, sessionId, 'init', {
    senderToken, expiresAt, file
  });
  if (!response.ok) return json({ error: 'No se pudo inicializar la sesión.' }, 500);
  return json({ sessionId, senderToken, expiresAt, file }, 201);
}

async function handleStateGet(env, id) {
  return sessionStub(env, id).fetch('https://session.internal/public-state');
}

async function handleStatePost(request, env, id) {
  if (!(await verifySender(env, id, request))) {
    return json({ error: 'Token de emisor inválido.' }, 401);
  }
  const message = await request.json().catch(() => null);
  if (!message || message.type !== 'state' || !message.state) {
    return json({ error: 'Estado inválido.' }, 400);
  }
  return sessionStub(env, id).fetch('https://session.internal/sender-state', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(message)
  });
}

async function handleReceiverMessage(request, env, id) {
  const message = await request.json().catch(() => null);
  if (!message || !['native-answer', 'receiver-error'].includes(message.type)) {
    return json({ error: 'Mensaje de receptor inválido.' }, 400);
  }
  return sessionStub(env, id).fetch('https://session.internal/receiver-message', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(message)
  });
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      if (!originAllowed(request, env)) return withCors(json({ error: 'Origen no autorizado.' }, 403), request, env);
      return withCors(new Response(null, { status: 204 }), request, env);
    }

    if (!originAllowed(request, env)) {
      return withCors(json({ error: 'Origen no autorizado.' }, 403), request, env);
    }

    try {
      const url = new URL(request.url);
      let response;

      if (url.pathname === '/api/health' && request.method === 'GET') {
        response = json({
          ok: true,
          service: 'transferencia-gratuita-api',
          relay: true,
          storage: false,
          now: new Date().toISOString()
        });
      } else if (url.pathname === '/api/sessions' && request.method === 'POST') {
        response = await handleSessionCreate(request, env);
      } else {
        const parsed = parseSessionPath(url.pathname);
        if (!parsed) {
          response = json({ error: 'Ruta no encontrada.' }, 404);
        } else if (parsed.action === 'ws' && request.method === 'GET') {
          return sessionStub(env, parsed.id).fetch(request);
        } else if (parsed.action === 'relay' && request.method === 'GET') {
          return sessionStub(env, parsed.id).fetch(request);
        } else if (parsed.action === 'state' && request.method === 'GET') {
          response = await handleStateGet(env, parsed.id);
        } else if (parsed.action === 'state' && request.method === 'POST') {
          response = await handleStatePost(request, env, parsed.id);
        } else if (parsed.action === 'message' && request.method === 'POST') {
          response = await handleReceiverMessage(request, env, parsed.id);
        } else {
          response = json({ error: 'Acción no encontrada.' }, 404);
        }
      }

      return withCors(response, request, env);
    } catch (error) {
      console.error(error);
      return withCors(json({ error: error?.message || 'Error interno.' }, 500), request, env);
    }
  }
};

export class TransferSession extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === '/init' && request.method === 'POST') {
      const existing = await this.ctx.storage.get('senderToken');
      if (existing) return json({ error: 'La sesión ya existe.' }, 409);
      const payload = await request.json();
      await this.ctx.storage.put({
        senderToken: payload.senderToken,
        expiresAt: payload.expiresAt,
        file: payload.file,
        currentState: { method: 'created', file: payload.file }
      });
      await this.ctx.storage.setAlarm(payload.expiresAt);
      return json({ ok: true }, 201);
    }

    if (url.pathname === '/verify') {
      const stored = await this.ctx.storage.get('senderToken');
      return stored && url.searchParams.get('token') === stored
        ? new Response(null, { status: 204 })
        : new Response(null, { status: 401 });
    }

    if (url.pathname === '/public-state' && request.method === 'GET') {
      const expiresAt = await this.ctx.storage.get('expiresAt');
      if (!expiresAt || Date.now() >= expiresAt) return json({ error: 'Sesión caducada.' }, 410);
      const [state, message, messageSeq] = await Promise.all([
        this.ctx.storage.get('currentState'),
        this.ctx.storage.get('latestMessage'),
        this.ctx.storage.get('messageSeq')
      ]);
      return json({
        state: state || null,
        message: message || null,
        messageSeq: messageSeq || 0,
        expiresAt
      });
    }

    if (url.pathname === '/sender-state' && request.method === 'POST') {
      const message = await request.json();
      if (!message?.state) return json({ error: 'Estado inválido.' }, 400);
      await this.ctx.storage.put('currentState', message.state);
      this.broadcastCoordinator({ type: 'state', state: message.state });
      return json({ ok: true });
    }

    if (url.pathname === '/receiver-message' && request.method === 'POST') {
      const message = await request.json();
      if (!['native-answer', 'receiver-error'].includes(message?.type)) {
        return json({ error: 'Mensaje inválido.' }, 400);
      }
      const currentSeq = Number(await this.ctx.storage.get('messageSeq')) || 0;
      await this.ctx.storage.put({
        latestMessage: message,
        messageSeq: currentSeq + 1
      });
      this.broadcastCoordinator(message, 'sender');
      return json({ ok: true, messageSeq: currentSeq + 1 });
    }

    if (url.pathname.endsWith('/ws')) {
      return this.acceptCoordinatorSocket(request, url);
    }

    if (url.pathname.endsWith('/relay')) {
      return this.acceptRelaySocket(request, url);
    }

    return json({ error: 'Ruta interna no encontrada.' }, 404);
  }

  async sessionIsActive() {
    const expiresAt = await this.ctx.storage.get('expiresAt');
    return Boolean(expiresAt && Date.now() < expiresAt);
  }

  async senderTokenMatches(token) {
    const stored = await this.ctx.storage.get('senderToken');
    return Boolean(stored && token === stored);
  }

  async acceptCoordinatorSocket(request, url) {
    const upgrade = request.headers.get('Upgrade');
    if (upgrade?.toLowerCase() !== 'websocket') {
      return new Response('Se esperaba WebSocket.', { status: 426 });
    }
    const role = url.searchParams.get('role');
    if (!['sender', 'receiver'].includes(role)) {
      return new Response('Rol inválido.', { status: 400 });
    }
    if (!(await this.sessionIsActive())) {
      return new Response('Sesión caducada.', { status: 410 });
    }
    if (role === 'sender' && !(await this.senderTokenMatches(url.searchParams.get('token')))) {
      return new Response('No autorizado.', { status: 401 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, ['coordinator', `role:${role}`]);
    server.serializeAttachment({ kind: 'coordinator', role, connectedAt: Date.now() });
    const state = await this.ctx.storage.get('currentState');
    if (state) server.send(JSON.stringify({ type: 'state', state }));
    return new Response(null, { status: 101, webSocket: client });
  }

  async acceptRelaySocket(request, url) {
    const upgrade = request.headers.get('Upgrade');
    if (upgrade?.toLowerCase() !== 'websocket') {
      return new Response('Se esperaba WebSocket.', { status: 426 });
    }
    const role = url.searchParams.get('role');
    const attemptId = url.searchParams.get('attemptId') || '';
    if (!['sender', 'receiver'].includes(role)) {
      return new Response('Rol inválido.', { status: 400 });
    }
    if (!ATTEMPT_ID_RE.test(attemptId)) {
      return new Response('Identificador de intento inválido.', { status: 400 });
    }
    if (!(await this.sessionIsActive())) {
      return new Response('Sesión caducada.', { status: 410 });
    }
    if (role === 'sender' && !(await this.senderTokenMatches(url.searchParams.get('token')))) {
      return new Response('No autorizado.', { status: 401 });
    }

    for (const socket of this.relaySockets(attemptId, role)) {
      try { socket.close(4001, 'Conexión reemplazada por un nuevo intento.'); } catch {}
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, ['relay', `attempt:${attemptId}`, `role:${role}`]);
    server.serializeAttachment({
      kind: 'relay', role, attemptId, connectedAt: Date.now()
    });
    server.send(JSON.stringify({ type: 'relay-waiting', role, attemptId }));
    this.notifyRelayReady(attemptId);
    return new Response(null, { status: 101, webSocket: client });
  }

  relaySockets(attemptId, role = null) {
    return this.ctx.getWebSockets(`attempt:${attemptId}`).filter(socket => {
      const attachment = socket.deserializeAttachment() || {};
      return attachment.kind === 'relay' && attachment.attemptId === attemptId && (!role || attachment.role === role);
    });
  }

  notifyRelayReady(attemptId) {
    const senders = this.relaySockets(attemptId, 'sender');
    const receivers = this.relaySockets(attemptId, 'receiver');
    if (!senders.length || !receivers.length) return;
    const payload = JSON.stringify({ type: 'relay-ready', attemptId });
    for (const socket of [...senders, ...receivers]) {
      try { socket.send(payload); } catch {}
    }
  }

  async webSocketMessage(ws, rawMessage) {
    const attachment = ws.deserializeAttachment() || {};

    if (attachment.kind === 'relay') {
      const oppositeRole = attachment.role === 'sender' ? 'receiver' : 'sender';
      const peers = this.relaySockets(attachment.attemptId, oppositeRole);
      if (!peers.length) {
        try {
          ws.send(JSON.stringify({
            type: 'relay-peer-left',
            message: 'El otro navegador no está conectado al relay.'
          }));
        } catch {}
        return;
      }
      for (const peer of peers) {
        try { peer.send(rawMessage); } catch {}
      }
      return;
    }

    if (attachment.kind !== 'coordinator') return;
    let message;
    try {
      message = JSON.parse(
        typeof rawMessage === 'string'
          ? rawMessage
          : new TextDecoder().decode(rawMessage)
      );
    } catch {
      return;
    }

    if (attachment.role === 'sender' && message.type === 'state' && message.state) {
      await this.ctx.storage.put('currentState', message.state);
      this.broadcastCoordinator({ type: 'state', state: message.state });
      return;
    }

    if (attachment.role === 'receiver' && ['native-answer', 'receiver-error'].includes(message.type)) {
      const currentSeq = Number(await this.ctx.storage.get('messageSeq')) || 0;
      await this.ctx.storage.put({
        latestMessage: message,
        messageSeq: currentSeq + 1
      });
      this.broadcastCoordinator(message, 'sender');
    }
  }

  webSocketClose(ws) {
    const attachment = ws.deserializeAttachment() || {};
    if (attachment.kind === 'relay') {
      this.notifyRelayPeerLeft(attachment);
    }
  }

  webSocketError(ws) {
    const attachment = ws.deserializeAttachment() || {};
    if (attachment.kind === 'relay') {
      this.notifyRelayPeerLeft(attachment);
    }
    try { ws.close(1011, 'WebSocket error'); } catch {}
  }

  notifyRelayPeerLeft(attachment) {
    const oppositeRole = attachment.role === 'sender' ? 'receiver' : 'sender';
    const payload = JSON.stringify({
      type: 'relay-peer-left',
      role: attachment.role,
      message: attachment.role === 'sender'
        ? 'El emisor se desconectó del relay.'
        : 'El receptor se desconectó del relay.'
    });
    for (const socket of this.relaySockets(attachment.attemptId, oppositeRole)) {
      try { socket.send(payload); } catch {}
    }
  }

  broadcastCoordinator(message, role = null) {
    const payload = JSON.stringify(message);
    for (const socket of this.ctx.getWebSockets('coordinator')) {
      const attachment = socket.deserializeAttachment() || {};
      if (attachment.kind !== 'coordinator') continue;
      if (role && attachment.role !== role) continue;
      try { socket.send(payload); } catch {}
    }
  }

  async alarm() {
    this.broadcastCoordinator({ type: 'expired' });
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.close(1000, 'Sesión caducada'); } catch {}
    }
    await this.ctx.storage.deleteAll();
  }
}
