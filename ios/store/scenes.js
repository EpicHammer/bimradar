// The App Store pictures: what the app shows in each. Used by shots.sh (on the
// simulator) and frame.js (headline around it). `go` runs inside the app.
// `only: 'iphone'`: not for Google Play, whose app does not show it.
const until = `const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (f, s) => { for (let i = 0; i < s * 4; i++) { const v = f(); if (v) return v; await sleep(250); } throw new Error('nothing after ' + s + ' s: ' + f); };
await until(() => document.querySelectorAll('.veh').length, 60);
await until(() => window.__map && window.__map.isStyleLoaded() && window.__map.areTilesLoaded(), 60);
// a picture with n vehicles in it, if they come by, and none across the clock or the battery
const traffic = async (n, bottom) => { for (let i = 0; i < 60; i++) {
  const all = [...document.querySelectorAll('.veh')].map(e => e.getBoundingClientRect()).filter(b => b.right > 0 && b.x < innerWidth && b.bottom > 0);
  if (!all.some(b => b.y < 75) && all.filter(b => b.x > 40 && b.right < innerWidth - 40 && b.y > innerHeight * .2 && b.bottom < innerHeight * bottom).length >= n) return;
  await sleep(1000);
} };
const calm = () => { const x = document.querySelector('#goldbar:not([hidden]) .x'); if (x) x.click(); };      // the news of a golden Bim: not in every picture
const stop = () => until(() => document.querySelectorAll('#nearrow .strow').length > 2, 60);      // the nearest stop, on the lowered panel
`;
// an album as it looks after some weeks; forgotten again at once, so that the next picture starts empty
const album = `localStorage.setItem('bm_caught', '{"1":{"n":9,"first":1},"3":{"n":2,"first":1},"4":{"n":4,"first":1},"5":{"n":12,"first":1,"gold":1},"7":{"n":3,"first":1},"17":{"n":1,"first":1}}');
localStorage.setItem('bm_avatar', '{"own":["pigeon","student"],"on":"student"}');
const forget = () => { localStorage.removeItem('bm_caught'); localStorage.removeItem('bm_avatar'); };
calm(); document.getElementById('tabalbum').click(); await until(() => document.querySelector('.albme'), 10); forget();
await sleep(3000); if ([...document.querySelectorAll('#album img')].some(i => !i.naturalWidth)) throw new Error('a picture is missing');
`;
module.exports = [
  { id: '1-map', query: 'lat=47.0690&lon=15.4400&z=15.35', look: 'light',
    de: ['Alle Bims und Busse live', 'Sieh auf der Karte, wo sie gerade fahren'], en: ['Every tram and bus, live', 'See on the map where they are right now'],
    go: until + `await stop(); await traffic(4, .62); calm(); return '{}'` },
  { id: '2-line', query: 'lat=47.0672&lon=15.4425&z=15.8', look: 'light',
    de: ['Pünktlich oder verspätet?', 'Tippe ein Fahrzeug an und sieh die nächsten Halte'], en: ['On time or running late?', 'Tap a vehicle to see its next stops'],
    go: until + `const trams = [...document.querySelectorAll('.veh')].filter(e => /^(1|3|4|5|6|7|13)$/.test(e.textContent.trim()));
const mid = e => { const b = e.getBoundingClientRect(); return Math.hypot(b.x + b.width / 2 - innerWidth / 2, b.y + b.height / 2 - innerHeight / 2); };
for (const t of trams.sort((a, b) => mid(a) - mid(b)).slice(0, 4)) {      // the first one whose stops are known
  t.click();
  try { await until(() => document.querySelectorAll('main .stops .strow').length > 2, 12); break; } catch (e) {}
}
await sleep(4000); calm(); return '{}'` },
  { id: '3-stop', query: 'nearby=1', look: 'light',
    de: ['Was fährt gleich bei dir?', 'Abfahrten in der Nähe, mit Erinnerung davor'], en: ['What leaves near you?', 'Departures nearby, with a reminder before'],
    go: until + `const later = r => { const t = r.querySelector('.tm').textContent; return t.includes(':') || parseInt(t, 10) >= 8; };   // a closer one rings before the picture is taken, and its bell goes off
const row = await until(() => [...document.querySelectorAll('main .strow:has(.bell)')].find(later), 90);
if (!row.querySelector('.bell.on')) row.querySelector('.bell').click();      // on already: set for the picture in the other language
await until(() => row.querySelector('.bell.on'), 20);
if (row.getBoundingClientRect().bottom > innerHeight * .9) document.body.classList.remove('panel-half');      // pull the panel up: the bell is what this picture is about
await sleep(8000); if (!row.isConnected || !row.querySelector('.bell.on') || window.__map.getZoom() < 15) throw new Error('bell ' + !!document.querySelector('main .bell.on') + ', same row ' + row.isConnected + ', zoom ' + window.__map.getZoom());
calm(); return '{}'` },
  { id: '4-trip', query: 'plan=1', look: 'light',
    de: ['Wohin willst du?', 'Ziel eintippen, los geht es dort, wo du bist'], en: ['Where to?', 'Type a destination, you start where you are'],
    go: until + `for (const b of document.querySelectorAll('#remrow .rem button')) b.click();      // the reminders of the picture before
await sleep(1500); const f = document.getElementById('to');
f.focus(); f.value = 'Universität'; f.dispatchEvent(new Event('input', { bubbles: true }));
await until(() => document.querySelector('#sugg-to [role=option]'), 20); await sleep(1500);
f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await sleep(500);
document.activeElement.blur();
await until(() => document.querySelector('#results .opt'), 45); await sleep(5000); calm(); return '{}'` },
  { id: '5-dark', query: 'lat=47.0688&lon=15.4404&z=15.5', look: 'dark',
    de: ['Graz in 3D', 'Vom Uhrturm bis zum Rathaus, bei Tag und Nacht'], en: ['Graz in 3D', 'From the clock tower to the city hall, day and night'],
    go: until + `await stop(); await traffic(4, .62); calm(); return '{}'` },
  // the collection is only in the iPhone app so far
  { id: '6-collection', only: 'iphone', query: 'lat=47.0690&lon=15.4400', look: 'light',
    de: ['Sammle die Bims von Graz', 'Fahr mit und fang jede Linie'], en: ['Collect the trams of Graz', 'Ride along and catch every line'],
    go: until + album + `return '{}'` },
  { id: '7-avatar', only: 'iphone', query: 'lat=47.0690&lon=15.4400', look: 'light',
    de: ['Wer fährt mit?', 'Hol dir mit deinen Münzen eine Figur für die Karte'], en: ['Who is riding along?', 'Spend your coins on a figure for the map'],
    go: until + album.replace('forget();', `document.querySelector('.albme').click(); await until(() => document.querySelectorAll('.skin').length > 7, 10); forget();`) + `return '{}'` }
];
if (require.main === module) {                       // node scenes.js [number field]: for shots.sh
  const [n, field] = process.argv.slice(2);
  console.log(n === undefined ? module.exports.length : module.exports[n][field]);
}
