// Runs in the page before anything else: the iPhone behind the names the web
// app already uses. Bridge.swift is the other end.
(() => {
  'use strict';
  const ask = m => window.webkit.messageHandlers.bim.postMessage(m);
  const root = document.documentElement;
  root.classList.add('native');
  window.BIM_NATIVE = {
    remind: r => ask({ do: 'remind', ...r }),          // 'set' or 'denied'
    forget: id => ask({ do: 'forget', id }),
    reminders: () => ask({ do: 'reminders' }),         // still to ring: [{ id, title, body, at }]
    phoneLook: () => ask({ do: 'phoneLook' })          // 'light' or 'dark', whatever the app has pinned
  };

  // ---- location: asked for once by the app, not a second time by the page ----
  // While it watches precisely, the iPhone speaks up only after a few metres (Bridge.swift):
  // no news means not moved, so `last` holds (`still`) and answers whoever asks meanwhile.
  let nextId = 1, last = null, still = false;
  const wants = new Map();                             // id -> { ok, bad, once, precise, timer }
  const sync = () => ask({ do: 'locate', on: wants.size > 0, precise: [...wants.values()].some(w => w.precise) });
  const watched = () => [...wants.values()].some(w => !w.once && w.precise);
  const drop = id => { const w = wants.get(id); if (!w) return; clearTimeout(w.timer); wants.delete(id); still = still && watched(); sync(); };
  const problem = code => ({ code, message: '', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 });
  window.__bimLocation = (coords, code, t) => {
    if (coords) last = { coords: { altitude: null, altitudeAccuracy: null, heading: null, speed: null, ...coords }, timestamp: t };
    still = !!coords && watched();
    for (const [id, w] of [...wants]) {
      if (w.once || !coords) drop(id);
      try { if (coords) w.ok(last); else if (w.bad) w.bad(problem(code)); } catch (e) { console.error(e); }
    }
  };
  const want = (ok, bad, o, once) => {
    o = o || {};
    const id = nextId++;
    if (once && last && (still || Date.now() - last.timestamp <= (o.maximumAge || 0))) {
      const p = still ? { ...last, timestamp: Date.now() } : last;
      setTimeout(() => ok(p)); return id;
    }
    const w = { ok, bad, once, precise: !!o.enableHighAccuracy };
    if (once && o.timeout) w.timer = setTimeout(async () => {
      // the time someone takes to answer the question does not count
      if (await ask({ do: 'locationState' }) === 'prompt') return;
      if (wants.has(id)) { drop(id); if (bad) bad(problem(3)); }
    }, o.timeout);
    wants.set(id, w); sync();
    return id;
  };
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
    getCurrentPosition: (ok, bad, o) => { want(ok, bad, o, true); },
    watchPosition: (ok, bad, o) => want(ok, bad, o, false),
    clearWatch: drop
  } });
  const query = navigator.permissions && navigator.permissions.query.bind(navigator.permissions);
  Object.defineProperty(navigator, 'permissions', { configurable: true, value: {
    query: async d => d.name === 'geolocation' ? { state: await ask({ do: 'locationState' }) } : query(d)
  } });

  // ---- the share sheet ----
  Object.defineProperty(navigator, 'share', { configurable: true, value: d => ask({ do: 'share', text: [d.text, d.url].filter(Boolean).join(' ') }) });

  // ---- a soft tick where the web app vibrates ----
  Object.defineProperty(navigator, 'vibrate', { configurable: true, value: () => { ask({ do: 'tick' }); return true; } });

  // ---- light / dark as chosen in the app ----
  const look = () => ask({ do: 'look', value: root.dataset.theme || 'auto' });
  new MutationObserver(look).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
})();
