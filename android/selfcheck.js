// Runs inside the page on the simulated phone, in two parts (android/check.js).
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (f, s) => { for (let i = 0; i < s * 4; i++) { const v = await f(); if (v) return v; await sleep(250); } return null; };
const attempt = async f => { try { return await f(); } catch (e) { return 'ERROR ' + (e && (e.message || e.code) || e); } };
const out = {};

// ---- first: what is on the screen
out.fullScreen = matchMedia('(display-mode: standalone)').matches;
out.vehicles = await until(() => document.querySelectorAll('.veh').length, 60);
out.map = await attempt(async () => !!await until(() => window.__map && window.__map.isStyleLoaded() && window.__map.areTilesLoaded(), 60));
out.landmarks = await attempt(async () => !!(await import('./vendor/three.module.js?v=0.170.0-min')).Scene);
out.houses = await attempt(async () => await until(() => window.__map.getLayer('b3d') && window.__map.queryRenderedFeatures({ layers: ['b3d'] }).length, 30));
out.trip = await attempt(async () => {
  const r = await fetch('./api/trip', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: [47.0725, 15.4169], to: [47.0671, 15.4418] }) });
  return r.ok ? (await r.json()).res.outConL.length : 'HTTP ' + r.status;
});
out.location = await attempt(() => new Promise((ok, bad) => navigator.geolocation.getCurrentPosition(
  p => ok([p.coords.latitude.toFixed(3), p.coords.longitude.toFixed(3)]), bad, { timeout: 15000, enableHighAccuracy: true })));
out.departures = await until(() => document.querySelectorAll('main .bell').length, 25);
out.language = [navigator.language, document.documentElement.lang];
out.headerHidden = getComputedStyle(document.querySelector('header')).display === 'none';
out.installOffer = !document.getElementById('instrow').hidden;
out.size = [innerWidth, innerHeight, document.documentElement.scrollWidth];
return JSON.stringify(out);

// ---- then: a reminder, set and taken back the way a person does it
const later = r => { const t = r.querySelector('.tm').textContent; return t.includes(':') || parseInt(t, 10) >= 5; };
const bell = await until(() => { const r = [...document.querySelectorAll('main .strow:has(.bell)')].find(later); return r && r.querySelector('.bell'); }, 25);
if (bell) { bell.click(); await until(() => bell.classList.contains('on') || !document.getElementById('toast').hidden, 60);
  out.bell = [bell.classList.contains('on'), document.getElementById('toast').textContent]; }
out.permission = Notification.permission;
out.removed = await attempt(async () => {
  const x = await until(() => document.querySelector('#remrow .rem button'), 5);
  x.click();
  return !!await until(() => document.getElementById('remrow').hidden && !bell.classList.contains('on'), 10);
});
out.shown = await attempt(async () => { const sw = await navigator.serviceWorker.ready;
  await sw.showNotification('BimRadar', { body: 'With the symbol of the app', tag: 'check' });
  await sw.showNotification('BimRadar', { body: 'With the symbol of the website, like a reminder', tag: 'check2', icon: './icons/icon-192.png?v=3', badge: './icons/badge-96.png' });
  return true; });
// last, because it closes the departures
out.collection = await attempt(async () => {
  document.getElementById('tabalbum').click();
  const lines = document.querySelectorAll('#album .albslot').length;
  document.querySelector('#album .albme').click();
  return [getComputedStyle(document.getElementById('tabs')).display, lines >= 7, document.querySelectorAll('#album .skin').length, typeof navigator.share].join();
});
return JSON.stringify(out);
