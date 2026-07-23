(() => {
  const sources = [
    'https://unpkg.com/peerjs@1.5.5/dist/peerjs.min.js',
    'https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js'
  ];

  function showLoadError() {
    const message = 'No se pudo cargar PeerJS. Revisa Internet, bloqueadores, proxy o firewall.';
    const sendStatus = document.getElementById('sendStatus');
    const receiveStatus = document.getElementById('receiveStatus');
    if (sendStatus) sendStatus.textContent = message;
    if (receiveStatus) receiveStatus.textContent = message;
    console.error(message, sources);
  }

  function loadApp() {
    const app = document.createElement('script');
    app.src = 'script.js';
    app.onerror = () => {
      showLoadError();
      console.error('No se pudo cargar script.js');
    };
    document.body.appendChild(app);
  }

  function loadPeerJs(index) {
    if (typeof window.Peer === 'function') {
      loadApp();
      return;
    }

    if (index >= sources.length) {
      showLoadError();
      return;
    }

    const script = document.createElement('script');
    script.src = sources[index];
    script.crossOrigin = 'anonymous';
    script.onload = () => {
      if (typeof window.Peer === 'function') loadApp();
      else loadPeerJs(index + 1);
    };
    script.onerror = () => loadPeerJs(index + 1);
    document.head.appendChild(script);
  }

  loadPeerJs(0);
})();
