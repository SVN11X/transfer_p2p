// Después de desplegar el Worker gratuito, reemplaza esta URL por la URL real.
// Ejemplo: https://transferencia-gratuita-api.tucuenta.workers.dev
window.TRANSFER_CONFIG = {
  workerUrl: 'https://transferencia-gratuita-api.valde-transfer.workers.dev',
  peerJsRetries: 2,
  nativeRetries: 2,
  relayRetries: 2,
  peerOpenTimeoutMs: 15000,
  nativeConnectTimeoutMs: 30000,
  relayConnectTimeoutMs: 30000,
  receiverReadyTimeoutMs: 300000,
  completionAckTimeoutMs: 60000,
  p2pChunkSize: 64 * 1024,
  largeFileThreshold: 512 * 1024 * 1024,
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:global.stun.twilio.com:3478' }
  ]
};