// The App Store pictures: what the app shows in each. Used by shots.sh (on the
// simulator) and frame.js (headline around it). `go` runs inside the app.
const until = `const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (f, s) => { for (let i = 0; i < s * 4; i++) { const v = f(); if (v) return v; await sleep(250); } throw new Error('nothing after ' + s + ' s: ' + f); };
await until(() => document.querySelectorAll('.veh').length, 60);
await until(() => window.__map && window.__map.isStyleLoaded() && window.__map.areTilesLoaded(), 60);
`;
module.exports = [
  { id: '1-map', query: 'lat=47.0690&lon=15.4400&z=14.3', look: 'light',
    de: ['Alle Bims und Busse live', 'Sieh auf der Karte, wo sie gerade fahren'], en: ['Every tram and bus, live', 'See on the map where they are right now'],
    go: until + `await sleep(6000); return '{}'` },
  { id: '2-line', query: 'lat=47.0672&lon=15.4425&z=15.8', look: 'light',
    de: ['Pünktlich oder verspätet?', 'Tippe ein Fahrzeug an und sieh die nächsten Halte'], en: ['On time or running late?', 'Tap a vehicle to see its next stops'],
    go: until + `const trams = [...document.querySelectorAll('.veh')].filter(e => /^(1|3|4|5|6|7|13)$/.test(e.textContent.trim()));
const mid = e => { const b = e.getBoundingClientRect(); return Math.hypot(b.x + b.width / 2 - innerWidth / 2, b.y + b.height / 2 - innerHeight / 2); };
trams.sort((a, b) => mid(a) - mid(b))[0].click(); await sleep(9000); return '{}'` },
  { id: '3-stop', query: 'nearby=1', look: 'light',
    de: ['Was fährt gleich bei dir?', 'Abfahrten in der Nähe, mit Erinnerung davor'], en: ['What leaves near you?', 'Departures nearby, with a reminder before'],
    go: until + `const later = r => { const t = r.querySelector('.tm').textContent; return t.includes(':') || parseInt(t, 10) >= 5; };   // closer ones are too late for a reminder
(await until(() => [...document.querySelectorAll('main .strow:has(.bell)')].find(later), 30)).querySelector('.bell').click(); await sleep(8000); return '{}'` },
  { id: '4-trip', query: 'plan=1', look: 'light',
    de: ['Von A nach B in Graz', 'Jetzt, später oder pünktlich zur Ankunft'], en: ['From A to B in Graz', 'Leave now, leave later or arrive on time'],
    go: until + `await sleep(1500); for (const [id, text] of [['from', 'Hauptbahnhof'], ['to', 'Universität']]) {
  const f = document.getElementById(id); f.focus(); f.value = text; f.dispatchEvent(new Event('input', { bubbles: true }));
  await until(() => document.querySelector('#sugg-' + id + ' [role=option]'), 20); await sleep(1500);
  f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await sleep(500);
}
document.activeElement.blur(); document.getElementById('go').click();
await until(() => document.querySelector('#results .opt'), 30); await sleep(5000); return '{}'` },
  { id: '5-dark', query: 'lat=47.0688&lon=15.4404&z=15.5', look: 'dark',
    de: ['Auch schön bei Nacht', 'Graz in 3D, vom Uhrturm bis zum Rathaus'], en: ['Made for the night, too', 'Graz in 3D, from the clock tower to the city hall'],
    go: until + `const seen = () => [...document.querySelectorAll('.veh')].filter(e => { const b = e.getBoundingClientRect(); return b.x > 40 && b.right < innerWidth - 40 && b.y > innerHeight * .25 && b.bottom < innerHeight * .72; }).length;
for (let i = 0; i < 90 && seen() < 4; i++) await sleep(1000);      // a picture with trams in it, if some come by
await sleep(4000); return '{}'` }
];
if (require.main === module) {                       // node scenes.js [number field]: for shots.sh
  const [n, field] = process.argv.slice(2);
  console.log(n === undefined ? module.exports.length : module.exports[n][field]);
}
