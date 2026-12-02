// Заглушка telegram-web-app.js для проверок в обычном браузере: изображает
// Telegram и отправляет Serverless.call на локальный сервер dev/server.mjs.
(function () {
  if (window.__TG_NONE) return; // проверка «открыли не в Telegram»
  const user = window.__TG_USER || { id: 222, first_name: 'Боб', username: 'bob' };
  const initDataUnsafe = { user, auth_date: Math.floor(Date.now() / 1000), hash: 'test', start_param: window.__TG_START || undefined };
  const noop = () => {};
  window.__tgEvents = [];
  window.Telegram = {
    WebApp: {
      initData: 'user=' + encodeURIComponent(JSON.stringify(user)) + '&hash=test',
      initDataUnsafe,
      platform: 'ios',
      version: '9.0',
      colorScheme: window.__TG_SCHEME || 'light',
      themeParams: {},
      isVersionAtLeast: () => true,
      ready: noop, expand: noop, close: () => window.__tgEvents.push(['close']),
      setHeaderColor: noop, setBackgroundColor: noop, setBottomBarColor: noop, disableVerticalSwipes: noop,
      onEvent: noop, offEvent: noop,
      BackButton: { show: noop, hide: noop, onClick: noop, offClick: noop },
      HapticFeedback: { impactOccurred: noop, notificationOccurred: noop, selectionChanged: noop },
      showConfirm: (text, cb) => cb(true),
      requestWriteAccess: (cb) => cb && cb(true),
      openTelegramLink: (u) => window.__tgEvents.push(['openTelegramLink', u]),
      openLink: (u) => window.__tgEvents.push(['openLink', u]),
      openInvoice: (u, cb) => { window.__tgEvents.push(['openInvoice', u]); cb && cb('cancelled'); },
      shareMessage: (id, cb) => { window.__tgEvents.push(['shareMessage', id]); cb && cb(true); },
      downloadFile: (p) => window.__tgEvents.push(['downloadFile', p.url]),
      Serverless: {
        call(name, input, cb) {
          if (typeof input === 'function') { cb = input; input = {}; }
          fetch('/__call/' + name, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ input, initData: initDataUnsafe }) })
            .then((r) => r.json())
            .then((r) => {
              if (r.ok) cb(null, r.result);
              else cb(Object.assign(new Error(r.error), { type: r.type, parameters: r.parameters, status: r.type === 'ENDPOINT_ERROR' ? 400 : 500 }));
            })
            .catch((e) => cb(Object.assign(new Error(String(e)), { status: 0 })));
        },
      },
    },
  };
})();
