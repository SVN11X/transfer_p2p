(function () {
  const sources = [
    'https://unpkg.com/peerjs@1.5.5/dist/peerjs.min.js',
    'https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js'
  ];
  let loadingPromise = null;

  window.loadPeerJs = function loadPeerJs() {
    if (window.Peer) return Promise.resolve(window.Peer);
    if (loadingPromise) return loadingPromise;

    loadingPromise = new Promise((resolve, reject) => {
      let index = 0;
      const loadNext = () => {
        if (window.Peer) return resolve(window.Peer);
        if (index >= sources.length) {
          reject(new Error('No se pudo cargar la biblioteca PeerJS desde ninguno de los CDN.'));
          return;
        }
        const script = document.createElement('script');
        script.src = sources[index++];
        script.async = true;
        script.onload = () => window.Peer ? resolve(window.Peer) : loadNext();
        script.onerror = loadNext;
        document.head.appendChild(script);
      };
      loadNext();
    }).catch(error => {
      loadingPromise = null;
      throw error;
    });

    return loadingPromise;
  };
})();
