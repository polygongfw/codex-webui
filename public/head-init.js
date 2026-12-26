(function () {
  var baseMeta = document.querySelector('meta[name="webui-base"]');
  var base = baseMeta ? baseMeta.getAttribute('content') || '' : '';
  if (!/^\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(base)) base = '';
  if (location.pathname !== '/' && location.pathname.indexOf('/settings') !== 0) {
    history.replaceState(null, '', base + '/');
  }
  if (document.querySelector('meta[name="webui-config"]')) {
    try {
      var socket = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + base + '/ws');
      var pending = [];
      socket.onmessage = function (event) { pending.push(event); };
      window.__webuiBridge = { socket: socket, pending: pending };
    } catch (e) {}
  }
})();
try {
  if (matchMedia('(pointer: coarse) and (hover: none)').matches) {
    document.documentElement.classList.add('mobile-device');
  } else if (innerWidth <= 640) {
    document.documentElement.classList.add('narrow-sidebar');
  }
} catch (e) {}
