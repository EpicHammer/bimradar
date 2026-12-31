// Runs inside the app on the simulator (ios/check.sh): the things that only
// break in the app, tried for real. The answer is a JSON string.
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (f, s) => { for (let i = 0; i < s * 4; i++) { const v = await f(); if (v) return v; await sleep(250); } return null; };
// a step that never answers must not take the whole answer with it
const attempt = async f => {
  try { return await Promise.race([f(), sleep(90000).then(() => { throw new Error('no answer within 90 s'); })]); }
  catch (e) { return 'ERROR ' + (e && (e.message || e.code) || e); }
};
const text = id => (document.getElementById(id) || {}).textContent;
const native = window.BIM_NATIVE, out = {};

out.vehicles = await until(() => document.querySelectorAll('.veh').length, 60);
out.map = await attempt(async () => !!await until(() => window.__map && window.__map.isStyleLoaded() && window.__map.areTilesLoaded(), 45));
out.landmarks = await attempt(async () => !!(await import('./vendor/three.module.js?v=0.170.0-min')).Scene);
out.notFound = await attempt(async () => (await fetch('./api/nothing-here.json')).status);
out.trip = await attempt(async () => {
  const r = await fetch('./api/trip', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: [47.0725, 15.4169], to: [47.0671, 15.4418] }) });
  return r.ok ? (await r.json()).res.outConL.length : 'HTTP ' + r.status;
});
out.locationState = await attempt(async () => (await navigator.permissions.query({ name: 'geolocation' })).state);
out.location = await attempt(() => new Promise((ok, bad) => navigator.geolocation.getCurrentPosition(
  p => ok([p.coords.latitude.toFixed(3), p.coords.longitude.toFixed(3)]), bad, { timeout: 15000 })));

// the way a person sets a reminder: the nearest stop (?nearby=1), then the bell
// of a departure at least 5 min away (closer ones are too late for a reminder)
const later = r => { const t = r.querySelector('.tm').textContent; return t.includes(':') || parseInt(t, 10) >= 5; };
const bell = await until(() => { const r = [...document.querySelectorAll('main .strow:has(.bell)')].find(later); if (!r) { const more = document.querySelector('main .laterbtn'); if (more) more.click(); }   // rush hour: the first rows all leave within minutes
  return r && r.querySelector('.bell'); }, 25);
out.departures = document.querySelectorAll('main .bell').length;
if (bell) { bell.click(); await until(() => !document.getElementById('toast').hidden, 10); out.bell = [bell.classList.contains('on'), text('toast')]; }
out.waiting = await attempt(async () => (await native.reminders()).length);
// taken back: the × in the list of reminders, then none is left and the bell is off
out.removed = await attempt(async () => {
  const x = await until(() => document.querySelector('#remrow .rem button'), 5);
  x.click();
  return !!await until(async () => !(await native.reminders()).length && document.getElementById('remrow').hidden && !bell.classList.contains('on'), 8);
});
out.rings = await attempt(async () => {
  await native.remind({ id: 'check', at: Date.now() + 3000, title: 'BimRadar', body: 'check' });
  const there = async () => (await native.reminders()).some(r => r.id === 'check');
  return await there() && !!await until(async () => !await there(), 12);
});

// the moon button pins a look; pressed again the app follows the phone again
out.look = await attempt(async () => {
  const root = document.documentElement, press = async () => { document.getElementById('fabtheme').click(); await sleep(1500); return root.dataset.theme || 'auto'; };
  return [await native.phoneLook(), await press(), await native.phoneLook(), await press()].join();
});

// the collection: every line has its place, and the picture of the avatars is in the app
out.collection = await attempt(async () => {
  document.getElementById('tabalbum').click();
  const lines = document.querySelectorAll('#album .albslot').length;
  document.querySelector('#album .albme').click();
  const pic = new Image(); pic.src = getComputedStyle(document.querySelector('#album .skin .av')).backgroundImage.slice(5, -2);
  await pic.decode();
  const n = [lines, document.querySelectorAll('#album .skin').length, pic.naturalWidth];
  document.getElementById('tabmap').click();
  return n;
});

// friends: the way to the server (it turns an empty question away) and the first page
out.friends = await attempt(async () => {
  const r = await fetch('./push/friends', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  document.getElementById('tabfriends').click();
  const n = [r.status, (await r.json()).error, !!document.getElementById('frname'), typeof navigator.share];
  document.getElementById('tabmap').click();
  return n.join();
});

out.language = [navigator.language, document.documentElement.lang];
out.headerHidden = getComputedStyle(document.querySelector('header')).display === 'none';
out.installOffer = !document.getElementById('instrow').hidden;
out.notch = getComputedStyle(document.documentElement).getPropertyValue('--sab');
out.size = [innerWidth, innerHeight, document.documentElement.scrollWidth];
return JSON.stringify(out);
