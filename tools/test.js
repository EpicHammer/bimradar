#!/usr/bin/env node
/* BimRadar tests — run by tools/deploy.js BEFORE anything is copied live, and
by CI. The app is one HTML file with no module system, so the pure functions
are lifted out of the source by name (brace matching) and evaluated in a vm
sandbox. No dependencies.   node tools/test.js */
'use strict';
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8').replace(/\r\n/g, '\n');
const script = html.slice(html.lastIndexOf('<script>') + 8, html.lastIndexOf('</script>'));

let failed = 0, passed = 0;
const later = [];                                   // checks that need a moment; waited for at the end
const ok = (cond, name) => { if (cond) passed++; else { failed++; console.error('FAIL  ' + name); } };
const near = (a, b, eps) => Math.abs(a - b) <= (eps == null ? 1e-6 : eps);

function lift(src, name) {                       // "function name(...) {...}" or "const name = ...;"
  let i = src.search(new RegExp('(async\\s+)?function ' + name + '\\s*\\('));
  if (i >= 0) {
    let k = src.indexOf('{', src.indexOf(')', i)), depth = 0;
    for (; k < src.length; k++) { if (src[k] === '{') depth++; else if (src[k] === '}' && --depth === 0) break; }
    return src.slice(i, k + 1);
  }
  i = src.search(new RegExp('const ' + name + ' = '));
  if (i < 0) throw new Error('cannot find ' + name);
  return src.slice(i, src.indexOf(';\n', i) + 1);
}
const box = (src, names, prelude) => {
  const ctx = vm.createContext({ Math, Date, String, Number, JSON, console });
  vm.runInContext((prelude || '') + '\n' + names.map(n => lift(src, n)).join('\n') +
    '\nthis.__x = {' + names.join(',') + '};', ctx);
  return ctx.__x;
};

// ---- 0. everything parses ----
for (const [label, code] of [['index.html inline script', script], ['sw.js', fs.readFileSync(path.join(root, 'sw.js'), 'utf8')]]) {
  try { new vm.Script(code); ok(true, label + ' parses'); } catch (e) { ok(false, label + ' parses: ' + e.message); }
}

// ---- 0b. the generated CARTO hide list (tools/carto_hide.js) ----
{
  let d = null; try { d = JSON.parse(fs.readFileSync(path.join(root, 'data', 'carto_hide.json'), 'utf8')); } catch (e) {}
  ok(d && Array.isArray(d.ids) && d.ids.length > 50 && d.ids.every(Number.isInteger), 'carto_hide.json: id list');
  ok(d && d.ids.every(id => id >= 2 ** 45), "carto_hide.json: ids of CARTO's new map data (OSM number plus kind)");
  const app = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  ok(/source: flat\.source, 'source-layer': flat\.sourceLayer/.test(app) && !/source: 'carto'/.test(app),
    "3D houses: drawn from whatever data CARTO's own flat houses use");
}

// ---- 0c. "my line": ?line= links and the remembered focus only accept line names ----
{
  const { normLine } = box(script, ['normLine']);
  ok(normLine('5') === '5' && normLine(' 31e ') === '31E' && normLine('n9') === 'N9' && normLine('SV530') === 'SV530', 'normLine: real line names');
  ok(normLine('') === null && normLine(null) === null && normLine('5<img>') === null && normLine('123456789') === null, 'normLine: junk is refused');
}

// ---- 1. time helpers ----
const T = box(script, ['hafasTime', 'hafasMins', 'delayOf', 'hafasSec', 'relSec2']);
ok(T.hafasTime('153000') === '15:30', 'hafasTime HHMMSS');
ok(T.hafasTime('01003000') === '00:30', 'hafasTime ddHHMMSS');
ok(T.hafasTime(null) === null, 'hafasTime null');
ok(T.hafasMins('01001500') === 1440 + 15, 'hafasMins day offset');
ok(T.delayOf({ dTimeS: '120000', dTimeR: '120400' }) === 4, 'delay +4');
ok(T.delayOf({ dTimeS: '235900', dTimeR: '01000200' }) === 3, 'delay across midnight');
ok(T.delayOf({ dTimeS: '120000' }) === null, 'delay without RT');
ok(T.hafasSec('010000') === 3600, 'hafasSec');
ok(T.relSec2('000020', 23 * 3600 + 59 * 60 + 40) === 40, 'relSec2 wraps midnight forward');
ok(T.relSec2('120000', 12 * 3600 + 30) === -30, 'relSec2 past');
ok(T.relSec2('235900', 60) === -120, 'relSec2 wraps midnight backward (a stop passed at 23:59, seen at 00:01)');
ok(T.relSec2('200000', 7 * 3600) === 13 * 3600, 'relSec2 keeps a departure 13 h ahead ahead');
{
  // place suggestions: one row per place, the stop wins; same-name shops elsewhere stay
  const S = box(script, ['kmFromGraz', 'metresBetween', 'sameName', 'searchWords', 'mergeSugg'], 'const GRAZ = { lat: 47.0707, lng: 15.4395 }, SEARCH_RADIUS_KM = 40;');
  const st = { name: 'Graz Jakominiplatz', sub: '', isStop: true, lid: 'S', lat: 47.0665, lon: 15.4425 };
  const ad = { name: 'Jakominiplatz, 8010 Graz', sub: '', isStop: false, lid: 'A', lat: 47.0668, lon: 15.4430 };
  const sq = { name: 'Jakominiplatz', sub: 'Graz', isStop: false, lat: 47.0670, lon: 15.4433 };
  const b1 = { name: 'Billa', sub: 'Annenstraße 5, Graz', isStop: false, lat: 47.0700, lon: 15.4300 };
  const b2 = { name: 'Billa', sub: 'Annenstraße 30, Graz', isStop: false, lat: 47.0705, lon: 15.4290 };
  const out = S.mergeSugg([ad, st], [sq, sq, b1, b2]);
  ok(out.filter(x => /jakomini/i.test(x.name)).length === 1 && out[0].isStop, 'suggestions: one Jakominiplatz row, the stop');
  ok(out.filter(x => x.name === 'Billa').length === 2, 'suggestions: same-name shops at different addresses stay');
  const shop = { name: 'Schullin', sub: 'Herrengasse 3, Graz', isStop: false, lat: 47.0707, lon: 15.4395 };
  const addr = { name: 'Herrengasse 3, 8010 Graz', sub: '', isStop: false, isAddr: true, lid: 'A', lat: 47.0712, lon: 15.4391 };
  ok(S.mergeSugg([addr], [shop], 'Herrengasse 3')[0] === undefined || S.mergeSugg([addr], [shop], 'Herrengasse 3')[0].name === addr.name,
    'suggestions: with a house number typed, the address leads the shops at it');
  ok(S.mergeSugg([addr], [shop], 'Herrengasse')[0].name === 'Schullin', 'suggestions: without a number, distance decides as before');
  const lkh = [['Graz Versorgungszentrum/LKH', 47.08122, 15.46316, false], ['Graz LKH Med Uni/Klinikum Nord', 47.08206, 15.46906, true]]
    .map(([name, lat, lon, tram]) => ({ name, lat, lon, tram, sub: '', isStop: true, lid: name }));
  ok(S.mergeSugg(lkh, [], 'LKH')[0].tram && S.mergeSugg(lkh, [], 'versorgung').length === 2, 'suggestions: "LKH" leads with the tram stop at the gate, not a campus bus stop nearer to town');
}

// ---- 2. the timetable motion model ----
{
  const ctx = vm.createContext({ Math, String });
  vm.runInContext('let __now = 0; const secNow = () => __now;\n' +
    ['hafasSec', 'relSec2', 'easeSS', 'modelTargetD'].map(n => lift(script, n)).join('\n') +
    '\nthis.at = (s, m) => { __now = s; return modelTargetD(m); };', ctx);
  const plan = { st: [{ d: 0, a: '115900', p: '120000' }, { d: 400, a: '120100', p: '120120' }, { d: 700, a: '120300', p: null }] };
  const H = 12 * 3600;
  ok(ctx.at(H - 10, plan) === 0, 'model: dwelling before first departure');
  ok(near(ctx.at(H + 30, plan), 200, 1), 'model: mid-drive is the eased midpoint');
  ok(ctx.at(H + 70, plan) === 400, 'model: dwelling at the middle stop');
  ok(ctx.at(H + 400, plan) === 700, 'model: past the plan clamps to the last stop');
  let prev = -1, mono = true;
  for (let s = H - 30; s < H + 260; s += 2) { const d = ctx.at(s, plan); if (d < prev - 1e-9) mono = false; prev = d; }
  ok(mono, 'model: position never decreases as the clock advances');
  ok(ctx.at(H, { st: [{ d: 0, a: null, p: null }, { d: 300, a: null, p: null }] }) === null, 'model: no times -> null (glide fallback)');
  let maxStep = 0; prev = ctx.at(H, plan);
  for (let s = H + 1; s <= H + 60; s++) { const d = ctx.at(s, plan); maxStep = Math.max(maxStep, d - prev); prev = d; }
  ok(maxStep < 15, 'model: plausible peak speed (' + maxStep.toFixed(1) + ' m/s)');
}

// ---- 3. classification ----
const K = box(script, ['lineName', 'kindOf']);
ok(K.kindOf({ prodCtx: { catOutL: 'Straßenbahn', line: '7' } }) === 'tram', 'kindOf tram');
ok(K.kindOf({ prodCtx: { catOutL: 'Nachtbus', line: 'N3' } }) === 'night', 'kindOf night outranks type');
ok(K.kindOf({ prodCtx: { catOutL: 'S-Bahn', line: 'S1' } }) === 'train', 'kindOf S-Bahn');
ok(K.kindOf({ prodCtx: { catOutL: 'Stadtbus', line: '40' } }) === 'bus', 'kindOf bus');
ok(['Schloßbergbahn', 'Schlossbergbahn'].every(c => K.kindOf({ prodCtx: { catOutL: c, line: 'SBB' } }) === 'cable') && K.kindOf({ prodCtx: { catOutL: 'Zug', line: 'S3' } }) === 'train',
  'kindOf: the Schloßbergbahn is no train');
ok(K.lineName({ prodCtx: { line: 'xxx' }, nameS: 'RJX 164' }) === 'RJX 164', 'lineName long-distance fallback');

// ---- 4. polyline decoding ----
const D = box(script, ['decodePath']);
const enc = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';                 // Google's reference example
const pts = D.decodePath(enc);
ok(pts.length === 3 && near(pts[0].lat, 38.5, 1e-5) && near(pts[2].lng, -126.453, 1e-5), 'decodePath reference polyline');

// ---- 6. i18n: every i18('...') key that should be German has an entry ----
{
  const m = script.match(/const DE = (\{[\s\S]*?\n {4}\});/);
  ok(!!m, 'DE dictionary found');
  if (m) {
    const DE = JSON.parse(m[1]);
    const used = new Set([...script.matchAll(/i18\('((?:[^'\\]|\\.)*)'\)/g)].map(x => JSON.parse('"' + x[1].replace(/"/g, '\\"') + '"')));
    const missing = [...used].filter(k => DE[k] == null);
    ok(missing.length === 0, 'untranslated i18 keys: ' + JSON.stringify(missing));
  }
}

// ---- 7. departure reminders: check() against a stubbed poller and push service ----
async function pushTests() {
  const src = fs.readFileSync(path.join(root, 'tools/push_server.js'), 'utf8').replace(/\r\n/g, '\n');
  const ctx = vm.createContext({ Math, Date, String, Number, JSON, console });
  vm.runInContext(
    'let watches = [], __now = 0, __pushes = [], __newres = null, __asks = [];\n' +
    'const viennaSecNow = () => __now, MSG_DIR = "/api/pushmsg", epHash = s => s, log = () => {}, save = () => {};\n' +
    'const path = { join: (...a) => a.join("/") };\n' +
    'const fs = { writeFileSync: () => {} };\n' +
    'const sendPush = async ep => { __pushes.push(ep); return 201; };\n' +
    'const newBoard = async (ref, when) => { __asks.push(ref + "@" + when); return __newres(); };\n' +
    ['secsUntil', 'hhmm', 'refOf', 'settle', 'nextLook', 'check'].map(n => lift(src, n)).join('\n') +
    '\nthis.run = async (w, now, newres) => { watches = w; __now = now; __pushes = []; __newres = newres; __asks = [];' +
    ' await check(); return { left: watches.length, pushes: __pushes, asks: __asks }; };' +
    '\nthis.refOf = refOf; this.nextLook = nextLook;', ctx);
  const H = 12 * 3600, now = Date.now();
  const dep = (jid, t) => ({ jid, stbStop: { dTimeS: t } });
  const watch = (lid, jid, lead, ageS) => ({ sub: { endpoint: 'https://fcm.googleapis.com/fcm/send/x' },
    lid, jid, line: '4', dir: '', stop: 'Graz Jakominiplatz', lead, lang: 'en', at: now - ageS * 1000 });
  const neu = (lead) => ({ ...watch('A=1@O=Graz Jakominiplatz@X=1@Y=2@U=81@L=460304700@i=A×at:46:3047@', 'trias|stv-4-1-2026-12-09', lead, 60), ref: 'at:46:3047', when: 1796801400000 });
  const nb = t => () => ({ jnyL: [dep('trias|other', '120100'), { jid: 'trias|stv-4-1-2026-12-09', stbStop: { dTimeS: '115900', dTimeR: t } }] });
  let w = neu(3), r = await ctx.run([w], H, nb('120200'));
  ok(r.pushes.length === 1 && r.left === 0 && r.asks.join() === 'at:46:3047@1796801400000',
    'push: a watch rings by the live time, asked of the poller');
  w = neu(3);
  r = await ctx.run([w], H, nb('121000'));
  const wait = w.next - Date.now();
  ok(r.pushes.length === 0 && r.left === 1 && wait > 200000 && wait <= 210000, 'push: ten minutes ahead with three to ring before: looked at again in half the time left');
  r = await ctx.run([w], H, nb('120200'));
  ok(r.asks.length === 0 && r.pushes.length === 0 && r.left === 1, 'push: …and not before');
  w.next = 0;
  r = await ctx.run([w], H, nb('120200'));
  ok(r.pushes.length === 1 && r.left === 0, 'push: …then it rings');
  w = neu(3);
  for (let k = 0; k < 2; k++) { r = await ctx.run([w], H, () => ({ jnyL: [dep('trias|other', '120100')] })); w.next = 0; }
  const kept = r.left;
  r = await ctx.run([w], H, () => ({ jnyL: [] }));
  ok(kept === 1 && r.left === 0 && r.pushes.length === 0, 'push: a run that is not among the departures three times over is given up');
  w = neu(3);
  r = await ctx.run([w], H, () => { throw new Error('poller 503'); });
  ok(r.left === 1 && w.next - Date.now() > 25000 && w.next - Date.now() <= 30000 && !w.miss, 'push: the poller busy or away keeps the watch and asks again soon');
  r = await ctx.run([{ ...neu(3), at: now - 7 * 3600e3 }], H, () => { throw new Error('must not be asked'); });
  ok(r.left === 0 && r.asks.length === 0, 'push: a 7 h old watch expires unasked');
  ok(ctx.refOf('A=1@O=Graz Jakominiplatz@X=1@Y=2@U=81@L=460304718@i=A×at:46:3047:0:18@') === 'at:46:3047' && ctx.refOf('A=1@O=x@L=460304000@') === 'at:46:3040' &&
    ctx.refOf('A=2@O=Herrengasse 1@X=1@Y=2@') === null, 'push: the source\'s stop id is read from the app\'s stop id');
  ok(ctx.nextLook(0, 5) === 30000 && ctx.nextLook(0, 600) === 300000 && ctx.nextLook(0, 5 * 3600) === 20 * 60000, 'push: never sooner than half a minute, never later than twenty');
  const P2 = box(fs.readFileSync(path.join(root, 'tools/trias_poller.js'), 'utf8').replace(/\r\n/g, '\n'), ['watchAsk']);
  const a = P2.watchAsk('/watch/at:46:3047.json?t=1796801435000', 1796801000000);
  ok(a && a.ref === 'at:46:3047' && a.t === 1796801400000 && P2.watchAsk('/watch/at:46:3047.json?t=1796801435000', 1796801000000 + 2 * 86400000) === null &&
    P2.watchAsk('/watch/at:46:3047.json', 0) === null && P2.watchAsk('/watch/x.json?t=1796801435000', 1796801000000) === null &&
    P2.watchAsk('/api/dep/at:46:3047.json?t=1796801435000', 1796801000000) === null, 'push: the poller answers only a stop id and a time near now, on its own path');
}

// ---- 8. vehicle feed: redraw from the held file ----
{
  const ctx = vm.createContext({ Math, Date, String, Number, JSON, console, Set, Map });
  vm.runInContext(
    'let __view = null, __drawn = [], feed = null; const vehicles = new Map();\n' +
    'const map = { getBounds: () => __view && { getSouthWest: () => ({ lng: __view[0], lat: __view[1] }), getNorthEast: () => ({ lng: __view[2], lat: __view[3] }) } };\n' +
    'const ingest = parts => { __drawn = parts; }, retryLineRoute = () => {};\n' +
    ['FEED_URL', 'VIEW_PAD', 'freshFeed', 'showFeed'].map(n => lift(script, n)).join('\n') +
    '\nthis.run = (view, held) => { __view = view; feed = held; __drawn = null; showFeed();' +
    ' return __drawn && __drawn.map(p => ({ stamp: p.stamp, jids: p.res.jnyL.map(j => j.jid) })); };' +
    '\nthis.drawAt = (jid, lng, lat) => vehicles.set(jid, { marker: { getPosition: () => ({ lng, lat }) } });', ctx);
  const j = (jid, lng, lat) => ({ jid, pos: { x: Math.round(lng * 1e6), y: Math.round(lat * 1e6) } });
  const now = Date.now();
  const held = { t: now, stamp: 't1', res: { common: {}, jnyL: [j('hbf', 15.41, 47.07), j('puntigam', 15.43, 47.01)] } };
  const city = [15.40, 47.05, 15.46, 47.09], styria = [14.4, 46.7, 16.5, 47.8];

  let r = ctx.run(city, held);
  ok(r.length === 1 && r[0].stamp === 't1' && r[0].jids.join() === 'hbf', 'feed: only the vehicles in view are drawn from the held file');
  ok(ctx.run(styria, held)[0].jids.join() === 'hbf,puntigam', 'feed: a wide view shows everything the file has');
  ok(ctx.run(city, { ...held, t: now - 60000 }) === null && ctx.run(city, null) === null, 'feed: a stale file is not drawn');
  // a timetable-only bus drawn in view while its report is 2 km away: zooming in on it must not drop it
  ctx.drawAt('puntigam', 15.43, 47.07);
  ok(ctx.run(city, held)[0].jids.join() === 'hbf,puntigam', 'feed: a vehicle drawn in view stays, even if its report is outside');
  // one source: nothing of the old one is left in the app or in the scripts behind it
  const old = /verbundlinie\.at|hafasRect|feedSrc|vehicles\.json|searchHafas/;
  ok(!old.test(html) && ['push_server', 'trias_poller'].every(n => !old.test(fs.readFileSync(path.join(root, 'tools/' + n + '.js'), 'utf8'))) &&
    /api\/trias\.json/.test(fs.readFileSync(path.join(root, '.github/workflows/uptime.yml'), 'utf8')) && /p === '\/api\/trias\.json'/.test(fs.readFileSync(path.join(root, 'tools/stats.js'), 'utf8')),
    'source: app, reminders, outage alarm and visitor count all use the one file');
  // the vehicle card: the stop list has timetable times, the feed's live times are filled in
  const F = box(script, ['fillLive']);
  const det = F.fillLive({ journey: { stopL: [{ aTimeS: '120000' }, { aTimeS: '120200' }, { aTimeS: '120400' }, { aTimeS: '120600' }] } }, [1, '120230', null, '120710', '120900']);
  ok(det.journey.stopL.map(s => s.aTimeR || '-').join() === '-,120230,-,120710' && F.fillLive({ journey: { stopL: [{}] } }, null).journey.stopL.length === 1,
    'card: live times go to the stops they belong to; none known leaves the timetable');
  ok(det.journey.stopL.map(s => s.past ? 1 : 0).join('') === '1000' && /stops\.filter\(st => !st\.past\)/.test(lift(script, 'drawRoute')),
    'card: stops behind a vehicle that is ahead of its timetable are not listed as coming');
}
{
  // ingest(): the first part to report a journey draws it, and a redraw from
  // the same report leaves a gliding vehicle alone
  const ctx = vm.createContext({ Math, Date, String, Number, JSON, console, Set, Map });
  vm.runInContext(
    'const vehicles = new Map(), REDUCED = true; let tripWatch = null;\n' +
    'const GAME = false, shortStop = s => s, openInfo = () => {}, vIcon = () => null, buildGlidePath = () => null;\n' +
    'const basePos = v => v.to, deoverlap = () => {}, applyFilter = () => {}, updateOcclusion = () => {};\n' +
    'const makeMarker = () => ({ el: { classList: { add() {} } }, addListener() {}, setIcon() {}, setMap() {} });\n' +
    ['lineName', 'kindOf', 'hafasTime', 'hafasMins', 'delayOf', 'EARLY_MAX', 'metresBetween', 'ingest'].map(n => lift(script, n)).join('\n') +
    '\nthis.vehicles = vehicles; this.ingest = ingest;', ctx);
  const res = (...jids) => ({ common: { prodL: [{ prodCtx: { catOutL: 'Straßenbahn', line: '4' } }] },
    jnyL: jids.map(([jid, lng]) => ({ jid, prodX: 0, pos: { x: Math.round(lng * 1e6), y: 47070000 } })) });
  ctx.ingest([{ stamp: 'p1', res: res(['a', 15.41], ['b', 15.42]) }]);
  const a = ctx.vehicles.get('a');
  ok(ctx.vehicles.size === 2 && a.stamp === 'p1', 'ingest: new vehicles carry the stamp of their report');
  a.t0 = 1;
  ctx.ingest([{ stamp: 'p1', res: res(['a', 15.41], ['b', 15.42], ['c', 15.43]) }]);
  ok(a.t0 === 1 && ctx.vehicles.size === 3, 'ingest: a redraw from the same report keeps the glide and adds newcomers');
  ctx.ingest([{ stamp: 'p2', res: res(['a', 15.411]) }, { stamp: 'h1', res: res(['a', 15.5], ['d', 15.8]) }]);
  ok(a.t0 !== 1 && a.stamp === 'p2' && a.to.lng === 15.411, 'ingest: the first part to report a journey wins');
  ok(ctx.vehicles.size === 2 && ctx.vehicles.has('d') && !ctx.vehicles.has('b'), 'ingest: vehicles no part reports are removed');
  const lead = (jid, sched, live) => ({ stamp: jid, res: { common: { prodL: [{ prodCtx: { catOutL: 'Straßenbahn', line: '5' } }], locL: [{ name: 'x' }] },
    jnyL: [{ jid, prodX: 0, pos: { x: 15410000, y: 47070000 }, stopL: [{ locX: 0, dTimeS: sched, dTimeR: sched }, { locX: 0 }, { locX: 0, aTimeS: sched, aTimeR: live }, { locX: 0 }] }] } });
  ctx.ingest([lead('far', '095900', '092300'), lead('few', '095900', '095400'), lead('late', '095900', '101500')]);
  ok(ctx.vehicles.get('far').delay === null && ctx.vehicles.get('far').nextTime === '09:23' && ctx.vehicles.get('few').delay === -5 && ctx.vehicles.get('late').delay === 16,
    'ingest: a vehicle on the wrong run (36 min "early") keeps its live time and gets no punctuality; a few minutes early or late are told');
}
{
  // phone: closing a card puts the sheet back where it was. 'half' is the
  // card's own state, the trip form must never be left in it
  const ctx = vm.createContext({ Math });
  vm.runInContext(
    'const cls = new Set(); let state = "peek";\n' +
    'const document = { body: { classList: { add: c => cls.add(c), remove: c => cls.delete(c), contains: c => cls.has(c) } },\n' +
    '  activeElement: null, getElementById: () => ({ replaceChildren() {} }), contains: () => false, querySelector: () => ({}) };\n' +
    'const MOBILE_MQ = { matches: true }, info = { close() {} }, map = null, REDUCED = true, window = { innerHeight: 800 };\n' +
    'const els = {}, $ = id => els[id] || (els[id] = { focus() {}, setAttribute() {} }), clearRoute = () => {}, endPick = () => {}, dismissKeyboard = () => {}, sheetState = () => state, setSheet = s => { state = s; };\n' +
    'let cardReturnFocus = null, cardPrevSheet = null;\n' +
    'let aim = 0;\n' + ['presentCard', 'closeCard', 'cardSheetAfter', 'openPane', 'closePane'].map(n => lift(script, n)).join('\n') + '\n' + lift(script, 'PANES') +
    '\nthis.__x = { presentCard, closeCard, openPane, closePane, state: () => state, set: s => { state = s; }, card: () => cls.has("card-mode"), sett: () => cls.has("set-mode"), hidden: id => $(id).hidden, MOBILE_MQ };', ctx);
  const c = ctx.__x;
  c.presentCard({}, null);
  ok(c.state() === 'half' && c.card(), 'card: opens in the half sheet');
  c.closeCard();
  ok(c.state() === 'peek' && !c.card(), 'card: "Map" from a map tap goes back to the stub');
  c.set('full'); c.presentCard({}, null); c.presentCard({}, null); c.closeCard();
  ok(c.state() === 'full', 'card: opened from the open sheet (even via a second card), "Map" returns to it');
  c.set('peek'); c.presentCard({}, null); c.set('full'); c.closeCard();
  ok(c.state() === 'peek', 'card: dragged to full height still closes to where it came from');
  c.presentCard({}, null); c.closeCard('full');
  ok(c.state() === 'full', 'card: a caller can name the state to land in');
  c.set('peek'); c.closeCard();
  ok(c.state() === 'peek', 'card: closing with no card open changes nothing');
  // the settings take over the sheet the same way, and the two never show together
  c.set('full'); c.openPane('setpane');
  ok(c.sett() && !c.card() && c.state() === 'full', 'settings: open in the full sheet');
  c.openPane('legalpane');
  ok(c.sett() && c.hidden('setpane') && !c.hidden('legalpane'), 'legal notice: a view of its own, without the settings');
  c.openPane('setpane');
  ok(!c.hidden('setpane') && c.hidden('legalpane'), 'settings: a view of their own, without the legal notice');
  c.presentCard({}, null);
  ok(c.card() && !c.sett(), 'settings: a tapped vehicle replaces them with its card');
  c.closeCard(); c.openPane('setpane'); c.closePane();
  ok(!c.sett() && !c.card() && c.state() === 'full', 'settings: "Back" returns to the form');
}

{
  // phone: a card swiped down to the stub (or put away with its handle) is
  // closed. Left open behind the stub, "tap to plan a trip" brought the
  // card back instead of the trip form.
  const ctx = vm.createContext({ Math, String });
  vm.runInContext(
    'const cls = new Set();\n' +
    'const document = { body: { classList: { add: c => cls.add(c), remove: (...a) => a.forEach(c => cls.delete(c)), contains: c => cls.has(c),\n' +
    '  toggle: (c, on) => { on ? cls.add(c) : cls.delete(c); } } },\n' +
    '  activeElement: null, getElementById: () => ({ replaceChildren() {} }), contains: () => false, querySelector: () => ({ scrollTo() {} }) };\n' +
    'const MOBILE_MQ = { matches: true }, info = { close() {} }, map = null, REDUCED = true;\n' +
    'const window = { innerHeight: 800, scrollTo() {} }, navigator = {};\n' +
    'const $ = () => ({ focus() {}, setAttribute() {} }), clearRoute = () => {}, endPick = () => {}, dismissKeyboard = () => {};\n' +
    'const isMobile = () => true, updatePeek = () => {}, refreshNearby = () => {}, showTrip = () => {}, closePlan = () => { cls.delete("plan-mode"); }; let isSimple = false, picking = null; const trip = { to: null }, simple = () => isSimple;\n' +
    'let cardReturnFocus = null, cardPrevSheet = null;\n' +
    'let aim = 0;\n' + ['presentCard', 'closeCard', 'cardSheetAfter', 'setSheet', 'sheetState', 'openPane', 'closePane'].map(n => lift(script, n)).join('\n') + '\n' + lift(script, 'PANES') +
    '\nthis.__x = { presentCard, setSheet, sheetState, openPane, card: () => cls.has("card-mode"), sett: () => cls.has("set-mode"), trip, plan: on => { if (on != null) { isSimple = true; on ? cls.add("plan-mode") : cls.delete("plan-mode"); } return cls.has("plan-mode"); }, pick: w => { picking = w; } };', ctx);
  const c = ctx.__x;
  c.setSheet('peek'); c.presentCard({}, null);
  ok(c.sheetState() === 'half' && c.card(), 'sheet: a card opens in the half sheet');
  c.setSheet('full');
  ok(c.sheetState() === 'full' && c.card(), 'sheet: a card pulled up to full height stays open');
  c.setSheet('half');
  ok(c.sheetState() === 'half' && c.card(), 'sheet: ...and back to half');
  c.setSheet('peek');
  ok(c.sheetState() === 'peek' && !c.card(), 'sheet: a card put away to the stub is closed');
  c.setSheet('full');
  ok(c.sheetState() === 'full' && !c.card(), 'sheet: the stub then opens the trip form, not the card');
  c.presentCard({}, null); c.setSheet('peek'); c.setSheet('full');
  ok(c.sheetState() === 'full' && !c.card(), 'sheet: also for a card opened from the open sheet');
  c.openPane('setpane'); c.setSheet('peek'); c.setSheet('full');
  ok(c.sheetState() === 'full' && !c.sett(), 'sheet: settings put away to the stub are closed too');
  // simple layout: the trip view lowered with nothing asked for gives way to the stops
  c.plan(true); c.setSheet('full'); c.setSheet('peek');
  const empty = c.plan();
  c.plan(true); c.pick('to'); c.setSheet('peek');
  const picking = c.plan();
  c.pick(null); c.trip.to = { name: 'LKH' }; c.setSheet('peek');
  ok(!empty && picking && c.plan(), 'simple layout: a lowered trip view ends when empty, and stays while a place is picked or a destination is set');
}

{
  // desktop popups are panned fully into view, clear of the side panel
  const { popupShift } = box(script, ['popupShift']);
  const view = { left: 352, top: 12, right: 1268, bottom: 788 };
  const sh = (l, t, w, h) => popupShift({ left: l, top: t, right: l + w, bottom: t + h }, view);
  ok(sh(600, 100, 300, 400).x === 0 && sh(600, 100, 300, 400).y === 0, 'popup: one that fits is left alone');
  ok(sh(600, -130, 300, 500).y === -142 && sh(600, -130, 300, 500).x === 0, 'popup: grown off the top, the map pans down');
  ok(sh(600, 500, 300, 400).y === 112, 'popup: off the bottom, the map pans up');
  ok(sh(300, 100, 300, 400).x === -52 && sh(1100, 100, 300, 400).x === 132, 'popup: clear of the side panel and the right edge');
  ok(sh(600, 100, 300, 900).y === 88, 'popup: taller than the window keeps its title in view');
}
{
  const S = box(script, ['sameName']);
  ok(S.sameName('Zentralfriedhof, Graz (Friedhof)') === S.sameName('Graz Zentralfriedhof') &&
    S.sameName('Jakominiplatz, 8010 Graz') === 'jakominiplatz', 'search: POI and stop of one name count as one place');
}
{
  // one language at a time: the labels on cards and suggestions follow the UI language
  const ctx = vm.createContext({ Math, String });
  vm.runInContext('let LANG = "en";\n' +
    ['DE', 'i18', 'KIND_LABEL', 'GENERIC_KIND', 'kindLabel', 'delayText', 'POI_LABEL', 'poiKind'].map(n => lift(script, n)).join('\n') +
    '\nthis.__x = { kindLabel, delayText, poiKind, DE, POI_LABEL, KIND_LABEL, lang: l => { LANG = l; } };', ctx);
  const L = ctx.__x;
  ok(L.kindLabel('tram', 'Straßenbahn') === 'Tram' && L.kindLabel('bus', 'Stadtbus') === 'City bus' && L.kindLabel('regio', '') === 'Regional bus',
    'labels (en): everyday vehicle words are English');
  ok(L.kindLabel('train', 'S-Bahn') === 'S-Bahn' && L.kindLabel('train', 'Railjet') === 'Railjet', 'labels (en): proper names stay');
  ok(L.delayText(0) === 'on time' && L.delayText(3) === '+3 min' && L.delayText(null) === null, 'labels (en): punctuality');
  ok(L.poiKind('amenity', 'doctors') === 'Doctor' && L.poiKind('shop', 'jewelry') === 'Shop' && L.poiKind('building', 'yes') === 'Place',
    'labels (en): suggestion kinds are words, never raw OSM values');
  L.lang('de');
  ok(L.kindLabel('tram', 'Straßenbahn') === 'Straßenbahn' && L.kindLabel('night', 'Nachtbus') === 'Nachtbus' && L.kindLabel('bus', '') === 'Stadtbus',
    'labels (de): the source\'s wording, or the German fallback');
  ok(L.delayText(1) === 'pünktlich' && L.poiKind('amenity', 'doctors') === 'Arzt' && L.poiKind('shop', 'gift') === 'Geschäft' && L.poiKind('place', 'suburb') === 'Ort',
    'labels (de): punctuality and suggestion kinds');
  const same = ['Restaurant', 'Café', 'Bar', 'Kindergarten', 'Bank', 'Museum', 'Hotel', 'Schloßbergbahn'];   // the same word in both languages
  ok([...Object.values(L.POI_LABEL), ...Object.values(L.KIND_LABEL), 'Shop', 'Place', 'Address'].every(w => L.DE[w] != null || same.includes(w)),
    'labels: every English label has its German');
}
{
  // static markup: every data-i18 text (legal notice included) has its German
  const { DE } = box(script, ['DE']);
  const keys = [...html.matchAll(/data-i18="([^"]+)"/g)].map(m => m[1]);
  const missing = keys.filter(k => DE[k] == null);
  ok(keys.length >= 5 && missing.length === 0, 'markup: every data-i18 text has a German entry' + (missing.length ? ' — missing: ' + missing.map(s => s.slice(0, 40)).join(' | ') : ''));
  // reminders: every list of departures has the bell (depRow draws it only when told the stop)
  const depCalls = [...script.matchAll(/appendChild\(depRow\(([^)]*)\)/g)].map(m => m[1].split(',').length);
  ok(depCalls.length >= 3 && depCalls.every(n => n === 3), 'reminders: every list of departures offers the bell');
  {
    // a card that opens while the map is zooming in must not leave it halfway
    const x = vm.createContext({ Math, Date });
    // (a stand-in for the map: a move goes on until the next one or until done())
    vm.runInContext('const moves = [], REDUCED = false, MOBILE_MQ = { matches: true }, info = { close() {} }, window = { innerHeight: 800 }; let easing = false, aim = 0;\n' +
      'const done = () => { if (easing) { easing = false; aim = 0; } }, go = o => { done(); easing = true; moves.push(o); }, map = { getZoom: () => 13, easeTo: go, flyTo: go, isEasing: () => easing };\n' +
      'const document = { body: { classList: { add() {}, contains: () => false } }, activeElement: null, getElementById: () => ({ replaceChildren() {} }) };\n' +
      'const $ = () => ({ focus() {} }), closePane = () => {}, endPick = () => {}, sheetState = () => "peek", setSheet = () => {}; let cardReturnFocus, cardPrevSheet;\n' +
      ['zoomIn', 'presentCard'].map(n => lift(script, n)).join('\n') +
      '\nconst p = { lat: 47, lng: 15 }; presentCard({}, p); zoomIn(p, 15.5, 700); presentCard({}, p); presentCard({}, p); done(); presentCard({}, p); this.__m = moves.map(m => m.zoom || 0);', x);
    ok(x.__m.join() === '0,15.5,15.5,15.5,0', 'card: opened while the map zooms in, it takes that zoom over, however slow the phone; afterwards it leaves the zoom alone');
    ok(/map\.on\('moveend', \(\) => \{ aim = 0; \}\);/.test(script), 'card: the end of a move clears the zoom it was heading for');
  }
  {
    // the phone's answer to "which reminders are set?" may be older than a reminder just set
    const x = vm.createContext({ Map, setTimeout });
    vm.runInContext('let rems = new Map(), remsSet = 0, answer; const NATIVE = { reminders: () => new Promise(r => { answer = r; }) }, renderRems = () => {}, saveRems = () => {}, toast = () => {}, i18 = s => s, remNote = w => w;\n' +
      ['loadRems', 'keepRem'].map(n => lift(script, n)).join('\n') +
      '\nloadRems(); keepRem({ id: "a", lead: 3 }); answer([]); this.__later = new Promise(r => setTimeout(r)).then(() => [...rems.keys()].join());', x);
    later.push(x.__later.then(v => ok(v === 'a', 'reminders: an older answer from the phone does not switch the bell off again')));
  }
  const { remsLeft } = box(script, ['remsLeft']);
  ok(remsLeft([{ id: 'a', at: 1000, lead: 3 }, { id: 'b', at: 1000, lead: 0 }, null, {}], 100000).map(r => r.id).join() === 'a', 'reminders: one stays in the list until its departure is over');
  const { without } = box(fs.readFileSync(path.join(root, 'tools/push_server.js'), 'utf8').replace(/\r\n/g, '\n'), ['without']);
  const held = [['me', 's1', 'j1'], ['me', 's1', 'j2'], ['you', 's1', 'j1']].map(([endpoint, lid, jid]) => ({ sub: { endpoint }, lid, jid }));
  ok(without(held, 'me', 's1|j1').length === 2 && without(held, 'me', 's1|j1').includes(held[2]) && without(held, 'x', 's1|j1').length === 3,
    'reminders: taking one back removes that one, and nobody else\'s');
  // the iPhone app
  const { ringAt } = box(script, ['hafasMins', 'ringAt'], 'const GRAZ_OFF = 0;');
  // 2026-12-31 17:20:30 and 2026-07-01 09:05 in Graz, whatever this machine's time zone is
  const { grazShift } = box(script, ['grazShift']), wall = t => { const d = new Date(t + grazShift(t)); return [d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()].join(); };
  ok(wall(Date.UTC(2026, 11, 31, 16, 20, 30)) === '31,17,20,30' && wall(Date.UTC(2026, 6, 1, 7, 5)) === '1,9,5,0', 'times: a phone in another time zone counts in Graz time');
  const at = (h, m, s) => new Date(2026, 11, 22, h, m, s || 0).getTime();
  ok(ringAt('171500', 3, at(17, 5, 40)) === at(17, 12) && ringAt('01000500', 3, at(23, 55)) === at(24, 2) && ringAt('170400', 3, at(17, 5)) === at(17, 1), 'iPhone app: a reminder rings its minutes before, also across midnight');
  const swift = fs.readdirSync(path.join(root, 'ios/BimRadar')).filter(f => f.endsWith('.swift')).map(f => fs.readFileSync(path.join(root, 'ios/BimRadar', f), 'utf8')).join('');
  const bridge = fs.readFileSync(path.join(root, 'ios/BimRadar/bridge.js'), 'utf8');
  try { new vm.Script(bridge); ok(true, 'bridge.js parses'); } catch (e) { ok(false, 'bridge.js parses: ' + e.message); }
  ok([...bridge.matchAll(/do: '(\w+)'/g)].every(m => swift.includes('case "' + m[1] + '"')), 'iPhone app: everything the page asks for has an answer in Bridge.swift');
  const iconPng = fs.readFileSync(path.join(root, 'ios/BimRadar/Assets.xcassets/AppIcon.appiconset/AppIcon.png'));
  ok(iconPng.readUInt32BE(16) === 1024 && iconPng.readUInt32BE(20) === 1024 && iconPng[25] === 2, 'iPhone app: the icon is 1024 px and has no transparency');
  const upload = fs.readFileSync(path.join(root, '.github/workflows/testflight.yml'), 'utf8').replace(/\r/g, '');
  ok(/\non:\n  workflow_dispatch:\n\S/.test(upload) && /\n    environment: app-store\n/.test(upload), 'iPhone app: the upload to Apple only starts by hand, with the key kept for main');
  // the Android app: only settings, so check that they fit the website
  const droid = f => fs.readFileSync(path.join(root, 'android', f), 'utf8'), manifest = droid('src/main/AndroidManifest.xml');
  const jumps = [...droid('src/main/res/xml/shortcuts.xml').matchAll(/android:data="https:\/\/bimradar\.at\/\?(\w+)=1"/g)].map(m => m[1]);
  ok(jumps.length === 2 && jumps.every(j => fs.readFileSync(path.join(root, 'manifest.json'), 'utf8').includes('"./?' + j + '=1"')), 'Android app: the icon\'s shortcuts are the website\'s');
  ok(['', '_dark'].every((d, i) => html.includes('content="' + (new RegExp('name="ground' + d + '">(#\\w+)').exec(droid('src/main/res/values/colors.xml')) || [])[1] + '" media="(prefers-color-scheme: ' + ['light', 'dark'][i] + ')"')),
    'Android app: the bars have the website\'s colours');
  ok([...manifest.matchAll(/<uses-permission android:name="android\.permission\.(\w+)"/g)].map(m => m[1]).join() === 'INTERNET,POST_NOTIFICATIONS', 'Android app: asks for nothing but internet and notifications');
  {
    // choosing a place on the map: only in its own mode, nothing changes before the button (or a tap on a stop)
    const x = vm.createContext({ Math, setTimeout, clearTimeout, Promise });
    vm.runInContext('const mk = () => ({ hidden: true, disabled: false, textContent: "", style: {}, value: "", className: "", offsetTop: 640, offsetHeight: 160, classList: { add() {}, remove() {} }, focus() {} });\n' +
      'const els = {}, $ = id => els[id] = els[id] || mk(), body = new Set(), trip = { from: null, to: null }, pins = { from: null, to: null }, MOBILE_MQ = { matches: true }, REDUCED = true;\n' +
      'const document = { querySelector: () => ({ offsetWidth: 340, offsetHeight: 500 }), body: { style: { setProperty() {} }, classList: { add: (...c) => c.forEach(k => body.add(k)), remove: (...c) => c.forEach(k => body.delete(k)), contains: c => body.has(c) } } };\n' +
      'const window = { innerWidth: 400, innerHeight: 800 }, i18 = s => s, shortStop = s => s, stopSugg = () => {}, dismissKeyboard = () => {}, meSetFollow = () => {}, info = { close() {} }, closePane = () => {}, togglePanel = () => {}, pinSvg = w => w, updateClearBtn = () => {}, isMobile = () => true, simple = () => false, autoPlan = () => {}, opened = [], openStopData = o => opened.push(o.name);\n' +
      'let sheet = "full", ctr = { lat: 47.07, lng: 15.44 }, near = [{ type: "S", name: "Jakominiplatz" }], slow = false; const setSheet = s => { sheet = s; };\n' +
      // (a stand-in for the map: one pixel is 0.0001 degrees, the window 400 x 800)
      'const map = { getContainer: () => ({ clientWidth: 400, clientHeight: 800 }), unproject: ([x, y]) => ({ lng: ctr.lng + (x - 200) / 1e4, lat: ctr.lat - (y - 400) / 1e4 }), stop() {}, getPitch: () => 0, getZoom: () => 14, getMinZoom: () => 10, setMinZoom() {}, isEasing: () => false, easeTo: o => { ctr = { lng: o.center[0] - o.offset[0] / 1e4, lat: o.center[1] + o.offset[1] / 1e4 }; pickLook(); } };\n' +
      'const innerWidth = 400, innerHeight = 800, sheetState = () => sheet; let aim = 0; $("themebtn").getBoundingClientRect = () => ({ bottom: 56 }); const stopsNear = () => slow ? new Promise(() => {}) : Promise.resolve(near), dropPin = (w, pos, name) => { pins[w] = { name, getPosition: () => pos, setMap(m) { this.on = !!m; }, on: true }; };\n' +
      ['AREA', 'inArea'].map(n => lift(script, n)).join('\n') + '\nlet picking = null, pickAt = null;\n' +
      ['zoomToFit', 'cameraInto', 'freeMap', 'showWhole', 'showEnds', 'setPlace', 'pickSpot', 'pickOffset', 'placePin', 'glideToPin', 'placeName', 'pickLook', 'startPick', 'endPick', 'usePicked', 'openStop'].map(n => lift(script, n)).join('\n') +
      '\nthis.P = { $, trip, pins, body, opened, startPick, endPick, usePicked, openStop, glideToPin, go: (lat, lng) => { ctr = { lat, lng }; pickLook(); }, at: () => pickAt, mode: () => picking, ctr: () => ctr, sheet: () => sheet, slow: v => { slow = v; } };', x);
    const { P } = x, tick = () => new Promise(r => setTimeout(r, 5)), stop = { __lid: 'A=1@L=9', __name: 'Hauptplatz', getPosition: () => ({ lat: 47.0707, lng: 15.4382 }) };
    later.push((async () => {
      P.openStop(stop);
      ok(P.opened.join() === 'Hauptplatz' && !P.trip.from && !P.trip.to, 'pick: outside the mode a tapped stop opens, no field is filled');
      P.startPick('from'); await tick();
      ok(P.mode() === 'from' && P.sheet() === 'peek' && P.body.has('pick-mode') && !P.$('pickbar').hidden && P.$('pickhead').textContent === 'Set your start' && P.$('pickname').textContent === 'Near Jakominiplatz' && !P.trip.from,
        'pick: the panel goes down, the bar says what is set and where, nothing is set yet');
      P.glideToPin({ lat: 47.08, lng: 15.45 });
      ok(Math.abs(P.at().lat - 47.08) < 1e-9 && Math.abs(P.at().lng - 15.45) < 1e-9, 'pick: a tapped place comes to rest under the pin, not in the middle of the window');
      P.endPick(true);
      ok(!P.mode() && !P.trip.from && !P.pins.from && P.$('from').value === '' && P.sheet() === 'full' && !P.body.size && P.$('pickbar').hidden, 'pick: Cancel leaves the field as it was and brings the form back');
      P.startPick('from'); await P.usePicked();
      ok(P.trip.from.name === 'Near Jakominiplatz' && P.trip.from.crd.x === 15450000 && P.$('from').value === 'Near Jakominiplatz' && P.pins.from.on && P.sheet() === 'full', 'pick: the button takes the place under the pin');
      { const y = 400 - (47.08 - P.ctr().lat) * 1e4; ok(y > 86 && y < 300, 'pick: the new pin stays in sight above the form'); }
      const was = P.pins.from; P.startPick('from');
      ok(!was.on, 'pick: choosing again, the old pin is out of the way'); P.endPick(true); ok(was.on && P.trip.from.name === 'Near Jakominiplatz', 'pick: and Cancel brings it back');
      P.startPick('to'); P.trip.finalWalk = {}; P.openStop(stop);
      ok(!P.mode() && P.trip.to.lid === stop.__lid && P.trip.finalWalk === null && P.$('to').value === 'Hauptplatz' && P.pins.to.getPosition().lat === 47.0707 && P.opened.length === 1, 'pick: a tap on a stop takes exactly that stop');
      P.endPick(); P.startPick('to'); P.go(48.2, 16.37); await P.usePicked();
      ok(P.$('pickok').disabled && P.trip.to.name === 'Hauptplatz' && P.mode() === 'to', 'pick: outside the covered area the button does nothing');
      P.go(47.06, 15.45); ok(!P.$('pickok').disabled, 'pick: back inside it works again');
      P.slow(true); P.go(47.05, 15.45); const u = P.usePicked(); P.endPick(true); await u;
      ok(P.trip.to.name === 'Hauptplatz', 'pick: cancelled while the name is still being looked up, nothing is set');
      P.startPick('to'); await P.usePicked(); ok(P.trip.to.name === 'Map point' && P.trip.to.crd, 'pick: without a name in time the place is taken all the same');
    })());
    const handlers = script.slice(script.indexOf("$('from').addEventListener('input'"), script.indexOf("$('swap').addEventListener"));
    ok(handlers.split('startPick(').length === 2 && /btn\.addEventListener\('click'[^]*startPick\(w\)/.test(handlers), 'pick: only the pin buttons start it, typing in a field does not');
  }
  // the App Store texts: Apple's limits, and no names the data source's terms rule out
  const store = JSON.parse(fs.readFileSync(path.join(root, 'ios/store/texts.json'), 'utf8')), LIMIT = { name: 30, subtitle: 30, promo: 170, description: 4000, whatsNew: 4000 };
  const tooLong = ['de', 'en'].flatMap(l => Object.keys(LIMIT).filter(k => !store[l][k] || [...store[l][k]].length > LIMIT[k]).map(k => l + '.' + k)
    .concat(Buffer.byteLength(store[l].keywords) > 100 ? [l + '.keywords'] : []));
  ok(tooLong.length === 0 && Buffer.byteLength(store.review) <= 4000, 'App Store: every text within its limit' + (tooLong.length ? ' — not: ' + tooLong.join(', ') : ''));
  ok(!/verbund ?linie|busbahnbim|vstg|holding graz|graz linien|android|google/i.test(JSON.stringify(store)), 'App Store: no name of a transport company, no other platform');
  // pulling the panel above its top stop
  const { sheetPull } = box(script, ['sheetPull']);
  const pulls = [0, -1, -20, -100, -400, -5000].map(y => sheetPull(y, 500));
  ok(sheetPull(120, 500) === 120 && sheetPull(900, 500) === 500, 'panel: between its stops it follows the finger, and never goes below the lowest');
  ok(pulls.every((p, i) => !i || p < pulls[i - 1] && p > -64) && pulls[1] < -0.5 && pulls[3] > -40, 'panel: above the top stop it follows less and less, never 64 px');
  // the privacy and help pages: both languages, a contact, reachable from the app, not swallowed by the service worker
  for (const p of ['privacy', 'support', 'licences']) {
    const t = fs.readFileSync(path.join(root, p, 'index.html'), 'utf8'), n = c => (t.match(new RegExp('class="' + c + '"', 'g')) || []).length;
    ok(n('de') > 4 && n('de') === n('en') && !/verbund ?linie|busbahnbim|holding/i.test(t), p + ' page: every text in both languages, no name of a transport company');
    ok(/href="mailto:[^"]+@[^"]+"/.test(t) && !/CONTACT/.test(t), p + ' page: names a contact address');
    ok(html.includes('href="./' + p + '/" data-page="' + p + '"') && JSON.parse(fs.readFileSync(path.join(root, 'tools/app_files.json'), 'utf8')).includes(p + '/') &&
      new RegExp('app\\|privacy\\|support\\|licences').test(fs.readFileSync(path.join(root, 'sw.js'), 'utf8')), p + ' page: linked in the app and deployed');
  }
  {
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'texts-')), at = Date.now(), name = c => c.repeat(64) + '.json';
    const { clearTexts } = vm.runInNewContext('(() => { ' + lift(fs.readFileSync(path.join(root, 'tools/push_server.js'), 'utf8').replace(/\r\n/g, '\n'), 'clearTexts') + '; return { clearTexts }; })()', { fs, path });
    for (const n of [name('a'), name('b'), 'other.txt']) fs.writeFileSync(path.join(dir, n), '{}');
    for (const n of [name('a'), 'other.txt']) fs.utimesSync(path.join(dir, n), at / 1000 - 90000, at / 1000 - 90000);
    clearTexts(dir, at);
    ok(fs.readdirSync(dir).sort().join() === [name('b'), 'other.txt'].join(), 'reminders: the text of a sent one is deleted after a day, nothing else is');
    fs.rmSync(dir, { recursive: true });
  }
  {
    // the licences: every library that is delivered has its text, every source its credit
    const texts = fs.readFileSync(path.join(root, 'vendor/licences.txt'), 'utf8'), page = fs.readFileSync(path.join(root, 'licences/index.html'), 'utf8');
    const ver = n => (script.match(n) || html.match(n) || [])[1];
    ok(texts.includes('MapLibre GL JS ' + ver(/maplibre-gl\.js\?v=([\d.]+)/)) && page.includes('</a> ' + ver(/maplibre-gl\.js\?v=([\d.]+)/) + ', BSD') &&
      ['three.js r', 'Mapbox', 'Evan Wallace', 'Mike Bostock', 'Vladimir Agafonkin', 'Gary Court', 'Apache License'].every(w => texts.includes(w)) &&
      page.includes('</a> r' + ver(/three\.module\.js\?v=0\.(\d+)/)), 'licences: the texts of the bundled software are there, for the versions in use');
    ok(['openstreetmap.org/copyright', 'opendatacommons.org/licenses/odbl', 'carto.com/attributions', 'photon.komoot.io', 'fossgis.de', 'openstreetmap.org/fixthemap',
      'Mobilitätsverbünde Österreich OG', 'Die Daten wurden verändert', './timetable-licence.pdf', '../vendor/licences.txt'].every(w => page.includes(w)) &&
      fs.readFileSync(path.join(root, 'licences/timetable-licence.pdf')).subarray(0, 5).toString() === '%PDF-', 'licences: map, search, walking routes and timetable are credited as they ask');
  }
  // the page that shows how to install the app
  const page = fs.readFileSync(path.join(root, 'app/index.html'), 'utf8'), body = page.slice(page.indexOf('<body>'), page.indexOf('<script>'));
  const files = [...page.matchAll(/(?:href|src)="(\.\.?\/[^"?]*)/g)].map(m => m[1]);
  ok(files.length >= 6 && files.every(f => fs.existsSync(path.join(root, 'app', f))) && JSON.parse(fs.readFileSync(path.join(root, 'tools/app_files.json'), 'utf8')).includes('app/'),
    'app page: every file it uses exists, and it is deployed');
  ok((body.match(/class="de"/g) || []).length === (body.match(/class="en"/g) || []).length && !/verbund ?linie|busbahnbim/i.test(page), 'app page: every text in both languages, no name of the transport association');
  ok(/href="\.\/app\/"/.test(html), 'app page: the settings lead to it');
  // the map ends where the data does
  {
    // a route has to end up in the free strip of the map, not behind the panel
    const C = box(script, ['zoomToFit', 'cameraInto']), H = 874, r = { minLat: 47.0665, maxLat: 47.0835, minLon: 15.4165, maxLon: 15.4635 };
    const strip = { l: 30, r: 372, t: 56, b: 178 }, rad = Math.PI / 180, kx = Math.cos(47.075 * rad);
    // where a tilted map draws a point: `dn` / `de` map pixels north / east of its centre
    const draw = (dn, de, p) => { const D = 1.5 * H, k = D / (D + dn * Math.sin(p)); return { x: 201 + de * k, y: H / 2 - dn * Math.cos(p) * k }; };
    for (const pitch of [0, 45]) {
      const cam = C.cameraInto(r, strip, H, pitch), p = pitch * rad, px = 512 * 2 ** cam.zoom / 360;
      let mid = -600; while (draw(mid, 0, p).y > cam.y) mid += 0.25;            // ground distance of the wanted spot
      const h = (r.maxLat - r.minLat) / kx * px / 2, w = (r.maxLon - r.minLon) * px / 2;
      const c = [[h, -w], [h, w], [-h, -w], [-h, w]].map(([n, e]) => draw(mid + n, e, p));
      ok(c.every(q => q.x > strip.l - 1 && q.x < strip.r + 1 && q.y > strip.t - 1 && q.y < strip.b + 1) &&
        Math.max(...c.map(q => q.x)) - Math.min(...c.map(q => q.x)) > 200, 'trip map: the whole route lies in the free strip (tilt ' + pitch + ')');
    }
  }
  const Z = box(script, ['AREA', 'ZOOM_OUT', 'inArea', 'zoomToFit']), served = box(fs.readFileSync(path.join(root, 'tools/trias_poller.js'), 'utf8').replace(/\r\n/g, '\n'), ['RECT']).RECT;
  const seen = (z, px) => px * 360 / 512 / 2 ** z;                  // degrees of longitude across px pixels
  ok([[375, 812], [812, 375], [1920, 1000], [768, 1024]].every(([w, h]) => { const z = Z.zoomToFit(Z.ZOOM_OUT, w, h);
    const lon = seen(z, w), lat = seen(z, h) * Math.cos(47.065 * Math.PI / 180);
    return lon >= 0.2099 && lat >= 0.1499 && (Math.abs(lon - 0.21) < 1e-6 || Math.abs(lat - 0.15) < 1e-6); }), 'map limits: all of the city fits at the lowest zoom, and no more than that');
  ok(Z.inArea(47.0707, 15.4395) && Z.inArea(46.7817, 15.5469) && !Z.inArea(48.2, 16.37) && !Z.inArea(47.38, 15.09 - 0.2) && Z.AREA.minLon < served.minLon && Z.AREA.maxLat > served.maxLat,
    'map limits: Graz, Leibnitz and all the server covers are inside, Wien is not');
  // the source's terms rule out its operator's name: the legal notice does without it
  ok(!/verbund ?linie|busbahnbim/i.test((html.match(/<div class="about note"[\s\S]*?<\/div>/) || ['verbundlinie'])[0]) &&
    keys.filter(k => /interface|server/i.test(k)).every(k => !/verbund ?linie|busbahnbim/i.test(k + DE[k])), 'legal notice: no name of the transport association');
  ok(/id="aboutbtn"[^>]*data-i18="Legal notice"/.test(html) && DE['Legal notice'] === 'Impressum' &&
    /Medieninhaber und Herausgeber: Elias Hammer, Graz/.test(DE['BimRadar is a private, non-commercial project by Elias Hammer, Graz.']),
    'legal notice: the link is there and names who runs the site');
}
{
  // every landmark story (and each building's own blurb) has its German text
  const a = script.indexOf("name: 'Uhrturm', info:"), b = script.indexOf('// Draw-call diet for phones', a);
  const stories = [...script.slice(a, b).matchAll(/\b(?:info|i): ("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g)].map(m => vm.runInNewContext(m[1]));
  const assign = script.slice(script.indexOf('Object.assign(DE, {'), script.indexOf('\n    });', script.indexOf('Object.assign(DE, {')) + 8);
  const ctx = vm.createContext({ String, Object });
  vm.runInContext('let LANG = "de";\n' + lift(script, 'DE') + '\n' + assign + '\n' + lift(script, 'i18') + '\n' + lift(script, 'storyText') +
    '\nthis.__x = { storyText, i18, DE, lang: l => { LANG = l; } };', ctx);
  const X = ctx.__x, missing = stories.filter(s => X.storyText(s) === s);
  ok(a > 0 && b > a && stories.length > 80, 'landmarks: the story list is found (' + stories.length + ')');
  ok(missing.length === 0, 'landmarks: every story has a German text' + (missing.length ? ' — missing: ' + missing.map(s => s.slice(0, 40)).join(' | ') : ''));
  ok(X.storyText('HNO of the LKH-Universitätsklinikum Graz.') === 'HNO des LKH-Universitätsklinikums Graz.', 'landmarks: the LKH buildings share one German sentence');
  ok(['West Wing', 'Head Office', 'Chemistry Institutes', 'Parking Garage', 'Headquarters'].every(n => X.DE[n]) && X.i18('Burgtor') === 'Burgtor',
    'landmarks: English building names have a German one, German ones stay');
  const nums = s => (s.match(/\d+(?:[.,]\d+)?/g) || []).map(n => n.replace(/[.,]/g, '')).sort().join(' ');
  const off = stories.filter(s => X.DE[s] && nums(s) !== nums(X.DE[s]));
  ok(off.length === 0, 'landmarks: German and English carry the same figures' + (off.length ? ' — differ: ' + off.map(s => s.slice(0, 40)).join(' | ') : ''));
  X.lang('en');
  ok(X.storyText(stories[0]) === stories[0], 'landmarks: English stays English');
}

// ---- 10b. nearby departures: on by default only on a desktop, and what the user said last wins ----
{
  const ctx = vm.createContext({});
  vm.runInContext('let nearWanted = null, mob = true, isSimple = false; const simple = () => isSimple && mob, MOBILE_MQ = { get matches() { return mob; } };\n' + lift(script, 'nearOn') +
    '\nthis.t = (w, m, s) => { nearWanted = w; mob = m; isSimple = !!s; return nearOn(); };', ctx);
  ok(ctx.t(null, true) === false && ctx.t(null, false) === true, 'nearby: a phone asks first, a desktop shows the list');
  ok(ctx.t(true, true) === true && ctx.t(false, false) === false && ctx.t(false, true) === false, 'nearby: asked for it or closed it, on either');
  ok(ctx.t(null, true, true) === true && ctx.t(false, true, true) === true, 'simple layout: the departures around you are always on');
}

// ---- 10b2. the simple phone layout: a trip searches by itself, the collection lists the numbered trams ----
{
  const ctx = vm.createContext({});
  vm.runInContext('let n = 0, on = true, at = null, err = "", start = null, planSeq = 0; const simple = () => on, trip = { to: null, hold: null }, planTrip = () => { n++; }, dismissKeyboard = () => {}, mkEl = () => 0, i18 = s => s;\n' +
    'const els = {}, $ = i => els[i] || (els[i] = { replaceChildren() {} }), hereNow = async () => at, inArea = la => la < 48, fromHere = ll => { start = ll; }, showTripErr = m => { err = m; };\n' + lift(script, 'autoPlan') +
    '\nthis.t = async (to, hold, me, s, then) => { n = 0; err = ""; start = null; at = me; on = s !== false; trip.to = to; trip.hold = hold; const p = autoPlan(); if (then) then(trip); await p; return [n, !!start, err]; };', ctx);
  const b = { name: 'b' }, me = { lat: 47.07, lng: 15.44 };
  later.push((async () => {
    const t = async (...a) => JSON.stringify(await ctx.t(...a));
    ok(await t(b, null, me) === '[1,true,""]' && await t(null, null, me) === '[0,false,""]', 'simple layout: a chosen destination starts the search from where you are');
    ok(await t(b, b, me) === '[0,false,""]' && await t(b, null, me, false) === '[0,false,""]', 'simple layout: ...not while the stop to get off at is still looked up, and not in the old layout');
    ok(await t(b, null, me, true, trip => { trip.to = null; }) === '[0,false,""]', 'simple layout: ...nor for a search ended while the phone looks up where you are');
    ok(/needs your location/.test(await t(b, null, null)) && /outside the area/.test(await t(b, null, { lat: 48.2, lng: 16.4 })), 'simple layout: without a location, or far from Graz, it says so instead of searching');
  })());
  const { layoutOf, byAndroidApp } = box(script, ['layoutOf', 'byAndroidApp']);
  ok(byAndroidApp('android-app://at.bimradar.app/') && !byAndroidApp('') && !byAndroidApp('https://bimradar.at/privacy/') && !byAndroidApp('android-app://com.google.android.gm/'), 'the Android app is recognised, a visit from another app is not');
  ok(JSON.stringify([null, '1', '0'].map(v => layoutOf(v))) === '[{"simple":true,"game":false},{"simple":true,"game":true},{"simple":false,"game":false}]' && layoutOf(null, {}).game && !layoutOf('0', {}).game, 'phones: the simple layout for everyone, the collection only when asked for');
  const { albumLines } = box(script, ['NOT_RIDDEN', 'albumLines']);
  const list = albumLines({ 17: { t: 'tram' }, 5: { t: 'tram' }, E: { t: 'tram' }, '3/5': { t: 'tram' }, 23: { t: 'tram' }, 40: { t: 'bus' } }, { 5: { n: 3, gold: 1 }, 40: { n: 9 } });
  ok(JSON.stringify(list) === '[{"line":"5","rides":3,"gold":1},{"line":"17","rides":0,"gold":0}]', 'collection: the numbered tram lines that run, in order, with their rides');
  const { purse, SKINS } = box(script, ['GOLD', 'COINS', 'SKINS', 'purse']);
  const cost = SKINS.map(s => s.cost);
  ok(purse({ 5: { n: 2, gold: 1 } }, []) === 270, 'coins: a golden Bim brings 200 on top');
  const { isGolden, GOLD } = box(script, ['GOLD', 'luck', 'isGolden']);
  const ids = []; for (let d = 0; d < 20; d++) for (let i = 0; i < 1500; i++) ids.push('trias|stv-330' + (10 + i % 7) + '-R-j27-' + i + '-2027-01-' + (10 + d));
  const hits = ids.filter(id => isGolden('tram', '5', id)), days = new Set(hits.map(id => id.slice(-10)));
  ok(near(hits.length, 30000 / GOLD.every, 45) && days.size === 20, 'golden: about one trip in ' + GOLD.every + ', on every day (' + hits.length + ' of 30000)');
  ok(hits.every(id => isGolden('tram', '7', id) && !isGolden('bus', '5', id) && !isGolden('tram', 'E1', id)), 'golden: the same for everyone, and only trams');
  ok(purse({}, []) === 0 && purse({ 4: { n: 1 } }, []) === 50 && purse({ 4: { n: 3 }, 7: { n: 1 } }, []) === 140 && purse({ 4: { n: 3 }, 7: { n: 1 } }, ['pigeon']) === 90,
    'coins: 50 for a new line, 20 for each further ride, less what the avatars cost');
  ok(purse({ 4: { n: 1 } }, ['tower']) === 0 && purse({ 4: {} }, ['nobody']) === 0, 'coins: never below nothing, whatever is stored');
  ok(cost[0] === 50 && cost.every((c, i) => !i || c > cost[i - 1]), 'coins: the first line pays for the first avatar, the rest get dearer');
  const av = x => JSON.stringify(box(script, ['SKINS', 'avatar'], 'const localStorage = { getItem: () => ' + JSON.stringify(x) + ' };').avatar());
  ok(av(null) === '{"own":[],"on":""}' && av('{oops') === av(null) && av('{"own":["tower"],"on":"pigeon"}') === '{"own":["tower"],"on":""}' && av('{"own":["pigeon","x"],"on":"pigeon"}') === '{"own":["pigeon"],"on":"pigeon"}',
    'avatar: the blue dot unless one is chosen that is owned');
  const names = /const NAMES = \[([^\]]+)\]/.exec(fs.readFileSync(path.join(__dirname, 'make_avatars.js'), 'utf8'))[1].replace(/['\s]/g, '');
  ok(names === SKINS.map(s => s.id).join(), 'avatar: the picture holds the figures in the order of the shop');
  const { cabinSvg } = box(script, ['MODEL', 'CABIN', 'DETAIL', 'mixHex', 'cabinSvg']);
  ok(/^<svg /.test(cabinSvg('#d42a1c')) && !/NaN|undefined/.test(cabinSvg('#d42a1c')), 'collection: and so is the cabin of the Schloßbergbahn');
  const { stickerSvg } = box(script, ['stickerSvg', 'mixHex']);
  ok(/^<svg /.test(stickerSvg('#cf181f')) && !/NaN|undefined/.test(stickerSvg('#cf181f')), 'collection: a sticker is a clean drawing');
}

// ---- 10b3. catching a line by riding it ----
{
  const { rideTrack, rideStep, rideDone, rideBest } = box(script, ['metresBetween', 'lerp', 'modelPoint', 'projectOnPts', 'RIDE', 'rideTrack', 'rideStep', 'rideBest', 'rideDone'], 'const bearing = () => 0;');
  // a street due north with a stop every 400 m; a vehicle knows the piece from its last stop to the second next
  const LAT = 47, LNG = 15.44, at = (d, side) => ({ lat: LAT + d / 111320, lng: LNG + (side || 0) / 75900, acc: 10 });
  const line = (jid, line, speed, start, tram) => {
    let tr = null;
    return t => {
      const d = start + speed * t, n = Math.floor(d / 400), p = k => { const q = at(400 * k); return [q.lat * 1e6, q.lng * 1e6]; };
      tr = rideTrack(tr, { up: [n], seg: [p(n), p(n + 1), p(n + 2)], st: [0, 400, 800].map(x => ({ d: x })) });
      return { jid, line, tram: tram !== false, dir: 'North', tr, at: tr.off + d - 400 * n };
    };
  };
  // looks every 7 s: `me(t)` is where the phone is, null while it is in the pocket
  const go = (cars, me, secs) => {
    const cands = new Map();
    for (let t = 0; t <= secs; t += 7) { const v = cars.map(c => c(t)), fix = me(t); if (!fix) continue; rideStep(cands, fix, v, t * 1000); const l = rideDone(cands); if (l.length) return [t, ...l.map(c => c.line)].join(); }
    return 'nothing';
  };
  const tr = line('x', '7', 5, 100)(0).tr, later7 = (() => { const c = line('x', '7', 5, 100); c(0); return c(80).tr; })();
  ok(tr.off === 0 && near(later7.off, 400, 1) && later7.stops[0].n === 0 && later7.cum[0] === 0, 'riding: a route is strung together from its pieces');
  ok(/^1\d\d,7$/.test(go([line('a', '7', 5, 100)], t => at(5 * t), 300)), 'riding: two stops together with a tram catch its line, though it is drawn 100 m off');
  ok(go([line('a', '7', 5, 0)], () => at(420), 300) === 'nothing', 'riding: standing at a stop while trams go by catches nothing');
  ok(go([line('a', '7', 5, 0), line('b', '7', 5, -900)], t => at(1.3 * t), 900) === 'nothing', 'riding: nor does walking along the tracks');
  ok(go([line('a', '7', 5, 100)], t => at(5 * t, 150), 300) === 'nothing', 'riding: nor going the same way in the next street');
  ok(go([line('a', '7', 5, 0)], t => at(1500 - 5 * t), 300) === 'nothing', 'riding: nor going the other way');
  ok(/,7,1$/.test(go([line('a', '7', 5, 60), line('b', '1', 5, 180)], t => at(5 * t), 300)), 'riding: of two lines close together both are offered');
  ok(/^\d+,7$/.test(go([line('a', '7', 5, 60), line('b', '1', 5, 700)], t => at(5 * t), 300)), 'riding: ...not when one is clearly closer');
  ok(/^\d+,40$/.test(go([line('a', '40', 5, 20, false), line('b', '7', 5, 500)], t => at(5 * t), 300)), 'riding: someone in a bus is taken to be in the bus');
  ok(/^2\d\d,7$/.test(go([line('a', '7', 5, 60)], t => t < 40 || t > 220 ? at(5 * t) : null, 400)), 'riding: the phone may be put away in between');
}

{
  const { cableStep, CABLE } = box(script, ['metresBetween', 'lerp', 'modelPoint', 'projectOnPts', 'CABLE', 'CABLE_RIDE', 'cableStep'], 'const bearing = () => 0;');
  const [a, , mid, b] = CABLE.way, aside = [47.0748, 15.4372];      // aside: the foot of the stairs
  // [minute, place]: how often a ride counts
  const go = steps => { let s = null, n = 0; for (const [m, p] of steps) { s = cableStep(s, { lat: p[0], lng: p[1], acc: 10 }, m * 60000); if (s && s.done) n++; } return n; };
  ok(go([[0, a], [1, a], [2, mid], [3, b], [4, b]]) === 1 && go([[0, b], [2, a]]) === 1 && go([[0, a], [6, b]]) === 1, 'Schloßbergbahn: from one end to the other counts once, up or down, also with the phone put away');
  ok(go([[0, a], [2, b], [30, b], [32, a]]) === 2, 'Schloßbergbahn: up and later down are two rides');
  ok(go([[0, a], [9, b]]) === 0 && go([[0, a], [3, aside], [6, b]]) === 0 && go([[0, a], [1, mid], [2, a]]) === 0 && go([[0, a], [5, a]]) === 0, 'Schloßbergbahn: walking up, or only standing there, does not');
}

// ---- 10b4. the iPhone app: asking for the location while it is being watched ----
later.push((async () => {
  let now = 1e6; const asked = [], got = [], W = { webkit: { messageHandlers: { bim: { postMessage: async m => { asked.push(m); return 'granted'; } } } } };
  const D = class extends Date { static now() { return now; } };
  const ctx = vm.createContext({ window: W, navigator: { permissions: { query: async () => ({}) } }, document: { documentElement: { classList: { add() {} } }, addEventListener() {} }, MutationObserver: class { observe() {} }, setTimeout, clearTimeout, console, Date: D, Map, Object, Promise, JSON, Math });
  vm.runInContext(fs.readFileSync(path.join(root, 'ios', 'BimRadar', 'bridge.js'), 'utf8'), ctx);
  const geo = ctx.navigator.geolocation, ask = o => new Promise(done => geo.getCurrentPosition(p => done(p.coords.latitude), e => done('error ' + e.code), o)), fix = lat => W.__bimLocation({ latitude: lat, longitude: 15, accuracy: 5 }, 0, now);
  const id = geo.watchPosition(p => got.push(p.coords.latitude), () => {}, { enableHighAccuracy: true });
  fix(47.1); now += 600000;
  ok(await ask({ timeout: 40 }) === 47.1, 'iPhone: standing still, whoever asks gets the watched position');
  fix(47.2);
  ok(got.join() === '47.1,47.2' && await ask({ timeout: 40 }) === 47.2, 'iPhone: ...and after a move the new one');
  geo.clearWatch(id); now += 60000;
  ok(asked[asked.length - 1].on === false && await ask({ timeout: 40 }) === 'error 3', 'iPhone: once the watch has ended an old position is not passed off as new');
})().catch(e => ok(false, 'iPhone location test threw: ' + e.message)));
// ---- 10b5. friends (tools/friends.js) ----
{
  const F = require('./friends.js'), dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'bmf-')), file = path.join(dir, 'f.json');
  const key = c => c.repeat(32), S = F.open(file), A = key('a'), B = key('b'), C = key('c'), T = Date.now();
  const save = (k, name, got, s = S, t = T) => s.ask({ do: 'save', key: k, name, av: 'pigeon', got }, '1', t);
  const [, a] = save(A, '  Anna\n\u202e  Lena ', { 5: [3, 1], 7: ['x'], '<b>': [1], 1: [2, 9] }), [, b] = save(B, 'Ben', {});
  ok(a.me.name === 'Anna Lena' && JSON.stringify(a.me.got) === '{"1":[2,2],"5":[3,1]}' && /^[A-HJKMNP-Z2-9]{6}$/.test(a.code) && a.code !== b.code && !a.friends.length,
    'friends: a profile holds a clean name, the lines caught and a code');
  const [c1, r1] = S.ask({ do: 'add', key: B, code: a.code.slice(0, 3).toLowerCase() + ' ' + a.code.slice(3) }, '1', T);
  ok(c1 === 200 && r1.friends[0].name === 'Anna Lena' && save(A, 'Anna', {})[1].friends[0].name === 'Ben', 'friends: a code makes friends both ways, however it is typed');
  ok(!('code' in r1.friends[0]) && !JSON.stringify(r1).includes(a.code), 'friends: nobody learns a friend\'s code');
  ok(S.ask({ do: 'add', key: B, code: b.code }, '1', T)[1].error === 'self' && S.ask({ do: 'add', key: B, code: 'ZZZZZZ' }, '1', T)[0] === 404 && S.ask({ do: 'add', key: C, code: a.code }, '1', T)[0] === 404 &&
    S.ask({ do: 'save', key: 'short', name: 'x' }, '1', T)[0] === 400 && S.ask({ do: 'save', key: C, name: ' \n ' }, '1', T)[0] === 400 && S.ask(null, '1', T)[0] === 400, 'friends: nonsense is turned away');
  let n = 0; while (S.ask({ do: 'add', key: B, code: 'ZZZZZ' + n }, '2', T)[0] === 404 && n < 200) n++;
  ok(n === 30 && S.ask({ do: 'add', key: B, code: a.code }, '2', T)[0] === 429 && S.ask({ do: 'add', key: B, code: a.code }, '3', T)[0] === 200, 'friends: codes cannot be tried out');
  S.flush(); const disk = fs.readFileSync(file, 'utf8');
  ok(JSON.stringify(F.open(file + '2').ask({ do: 'save', key: A, name: 'Anna', got: { SBB: [2, 0], XYZ: [1, 0] } }, '1', T)[1].me.got) === '{"SBB":[2,0]}', 'friends: the Schloßbergbahn is in the album they see, made-up lines are not');
  ok(!disk.includes(A) && !disk.includes('"1.') && F.open(file).ask({ do: 'save', key: A, name: 'Anna', got: {} }, '1', T)[1].friends.length === 1, 'friends: kept over a restart, the keys themselves are not');
  const [, r2] = S.ask({ do: 'drop', key: A, id: save(A, 'Anna', {})[1].friends[0].id }, '1', T);
  ok(!r2.friends.length && !save(B, 'Ben', {})[1].friends.length, 'friends: ended by one, ended for both');
  S.ask({ do: 'add', key: A, code: b.code }, '1', T); S.ask({ do: 'forget', key: B }, '1', T);
  ok(S.size() === 1 && !save(A, 'Anna', {})[1].friends.length && S.ask({ do: 'add', key: A, code: b.code }, '1', T)[0] === 404, 'friends: a deleted profile is gone everywhere');
  S.tidy(T + 401 * 86400e3); ok(S.size() === 0, 'friends: a profile not opened for 400 days goes by itself');
  S.flush(); fs.rmSync(dir, { recursive: true, force: true });
}

// ---- 10c. the offer to install: only in a browser that can, never in the app, never after "not now" ----
{
  const { instMode } = box(script, ['instMode']);
  ok(instMode({}, false, false, false) === 'ask' && instMode(null, true, false, false) === 'ios' && instMode({}, true, false, false) === 'ask',
    'install: a browser with a prompt gets the button, an iPhone the two taps');
  ok(instMode(null, false, false, false) === '' && instMode({}, true, true, false) === '' && instMode({}, true, false, true) === '',
    'install: nothing to offer, already the app, or closed before: no row');
}

// ---- 11. TRIAS poller: stop events -> journeys -> estimated positions -> a feed the client reads ----
{
  const src = fs.readFileSync(path.join(root, 'tools/trias_poller.js'), 'utf8').replace(/\r\n/g, '\n');
  try { new vm.Script(src.replace(/^#!.*\n/, '')); ok(true, 'trias_poller.js parses'); } catch (e) { ok(false, 'trias_poller.js parses: ' + e.message); }
  // the only URLs in it are the XML namespaces; the access URL comes from the environment
  ok((src.match(/https?:\/\/[^\s'"<>]+/g) || []).every(u => /^http:\/\/www\.(vdv\.de\/trias|siri\.org\.uk\/siri)$/.test(u)) && /process\.env\.TRIAS_URL/.test(src),
    'trias: the access URL is not in the source');
  const P = box(src, ['RECT', 'VIENNA', 'xmlTag', 'xmlAll', 'xmlText', 'xmlPlain', 'own', 'modeOf', 'parseCall', 'unserved1', 'servedCalls', 'parseStopEvents', 'parseStops', 'stopKey',
    'arrOf', 'depOf', 'whereAt', 'bearing', 'metres', 'placeAt', 'inRect', 'onRoad', 'VIENNA_OFF', 'viennaOffset', 'hafasClock', 'drivePlan', 'runId', 'encodePoly', 'runDetails', 'toFeed',
    'AHEAD_DEP', 'AHEAD_ARR', 'RARE_EVERY', 'EVICT_MIN', 'farStop', 'isOver', 'packJourneys', 'unpackJourneys', 'LATE_MIN', 'AUTO_RUNS', 'AUTO_MAX', 'entryStop', 'lateFrom', 'noteLate', 'addAuto', 'autoHubs', 'nextHub', 'nextCount', 'HUBS', 'resolveHubs', 'stopEventRequest', 'EARLY_MIN', 'moveUp', 'learn', 'BOARD_N', 'BOARD_MAX', 'BOARD_BACK_MIN', 'boardRef', 'boardRequest', 'parseBoard', 'toBoard', 'UNSERVED_DAYS', 'saysUnserved', 'noteUnserved', 'stopsFile', 'TRIP_N', 'TRIP_MAX', 'TRIP_CHANGES', 'tripEnd', 'tripQuery', 'planRequest', 'parseTrips', 'stopName', 'toTrips',
    'PATH_RETRY_H', 'PATH_OFF_M', 'cumOf', 'mkPath', 'nearestOn', 'slicePath', 'simplify', 'splitLeg', 'pointAt', 'pathJob', 'retrySoon', 'tripRequest', 'parseTripLegs']);
  const C = box(script, ['lineName', 'kindOf', 'hafasMins', 'delayOf']);
  // one tram, three stops: left A at 20:21:30Z (30 s late), due at B 20:23:00Z (live 20:23:30Z), ends at C
  const call = (tagName, ref, name, arr, dep) => '<trias:' + tagName + '><trias:CallAtStop><trias:StopPointRef>' + ref + '</trias:StopPointRef>' +
    '<trias:StopPointName><trias:Text>' + name + '</trias:Text><trias:Language>de</trias:Language></trias:StopPointName>' +
    (arr ? '<trias:ServiceArrival><trias:TimetabledTime>' + arr[0] + '</trias:TimetabledTime>' + (arr[1] ? '<trias:EstimatedTime>' + arr[1] + '</trias:EstimatedTime>' : '') + '</trias:ServiceArrival>' : '') +
    (dep ? '<trias:ServiceDeparture><trias:TimetabledTime>' + dep[0] + '</trias:TimetabledTime>' + (dep[1] ? '<trias:EstimatedTime>' + dep[1] + '</trias:EstimatedTime>' : '') + '</trias:ServiceDeparture>' : '') +
    '</trias:CallAtStop></trias:' + tagName + '>';
  const event = (jref, line, calls) => '<trias:StopEventResult><trias:StopEvent>' + calls +
    '<trias:Service><trias:OperatingDayRef>2026-11-30</trias:OperatingDayRef><trias:JourneyRef>' + jref + '</trias:JourneyRef>' +
    '<trias:Mode><trias:PtMode>tram</trias:PtMode><trias:Name><trias:Text>Straßenbahn</trias:Text><trias:Language>de</trias:Language></trias:Name></trias:Mode>' +
    '<trias:PublishedLineName><trias:Text>' + line + '</trias:Text></trias:PublishedLineName>' +
    '<trias:DestinationText><trias:Text>Krenngasse &amp; mehr</trias:Text></trias:DestinationText></trias:Service></trias:StopEvent></trias:StopEventResult>';
  const xml = '<trias:Trias><trias:StopEventResponse>' +
    event('j1', '5',
      call('PreviousCall', 'at:46:1:0:2', 'Astop', null, ['2026-11-30T20:21:00Z', '2026-11-30T20:21:30Z']) +
      call('ThisCall', 'at:46:2:0:1', 'Graz Bstop (Platz)', ['2026-11-30T20:23:00Z', '2026-11-30T20:23:30Z'], ['2026-11-30T20:23:00Z', '2026-11-30T20:24:00Z']) +
      call('OnwardCall', 'at:46:3:0:1', 'Cstop', ['2026-11-30T23:10:00Z', null], null)) +
    event('j2', '5',          // the same line the other way, no live data
      call('ThisCall', 'at:46:3:0:2', 'Cstop', null, ['2026-11-30T20:20:00Z', null]) +
      call('OnwardCall', 'at:46:9:0:1', 'Nowhere', ['2026-11-30T20:26:00Z', null], null)) +
    '</trias:StopEventResponse></trias:Trias>';
  const js = P.parseStopEvents(xml), j = js[0], at = s => Date.parse('2026-11-30T' + s + 'Z');
  ok(js.length === 2 && j.key === 'j1|2026-11-30' && j.line === '5' && j.mode === 'Straßenbahn' && j.dest === 'Krenngasse & mehr',
    'trias: a stop event becomes a journey with line, mode and destination');
  {
    // runs put in on the day come with the source's own code instead of the name (2026-12-26: a grey tram called "at:stv:5:")
    const kind = (pt, line, code) => { const m = P.parseStopEvents(xml.replace(/<trias:PtMode>tram</g, '<trias:PtMode>' + pt + '<').replace(/>Straßenbahn</g, '>' + code + '<')
      .replace(/(PublishedLineName><trias:Text>)5</g, '$1' + line + '<'))[0].mode; return m + '/' + C.kindOf({ nameS: line, prodCtx: { catOutL: m } }); };
    ok(kind('tram', '5', 'at:stv:5:') === 'Straßenbahn/tram' && kind('bus', '31E', 'at:stv:31E:') === 'Stadtbus/bus' && kind('bus', '470', 'at:stv:470:') === 'RegioBus/regio' &&
      kind('rail', 'S1', '') === 'Zug/train' && kind('bus', '63', 'Stadtbus') === 'Stadtbus/bus', 'trias: a code in place of the name does not reach the app');
  }
  ok(j.calls.length === 3 && j.here === 1 && j.calls[0].de === at('20:21:30') && j.calls[0].at === null && j.calls[2].ae === null && j.calls[1].ref === 'at:46:2:0:1',
    'trias: all stops of the run, timetabled and live times');
  ok(P.whereAt(j, at('20:21:10')).state === 'not started' && P.whereAt(j, at('23:10:00')).state === 'finished', 'trias: before the first departure / after the last arrival');
  {
    // 31 December 2026, city centre closed: line 7 leaves out Hauptplatz and goes by Andreas-Hofer-Platz, which the source puts before Jakominiplatz
    const mark = (c, m) => c.replace('</trias:CallAtStop>', '<trias:' + m + '>true</trias:' + m + '></trias:CallAtStop>'), z = s => '2026-11-30T' + s + ':00Z';
    const st = (tag, ref, a, d, live, m) => { const c = call(tag, ref, ref, [z(a), live && z(live)], [z(d), live && z(live)]); return m ? mark(c, m) : c; };
    const div = '<trias:X>' + event('d7', '7', st('PreviousCall', 'at:46:3048:0:3', '20:20', '20:20', '20:20') + st('PreviousCall', 'at:46:3046:0:8', '20:24', '20:24', '20:24', 'UnplannedStop') +
      st('ThisCall', 'at:46:3047:0:15', '20:22', '20:25', '20:22') + st('OnwardCall', 'at:46:4164:0:1', '20:25', '20:25', '20:25', 'UnplannedStop') +
      st('OnwardCall', 'at:46:4046:0:4', '20:27', '20:27', null, 'NotServicedStop') + st('OnwardCall', 'at:46:3687:0:1', '20:31', '20:31', '20:31')) + '</trias:X>';
    const way = r => r.calls.map(c => c.ref.split(':')[2]).join(), d = P.parseStopEvents(div)[0];
    ok(way(d) === '3048,3047,3046,4164,3687' && d.here === 1 && !d.cancelled, 'diversion: stops left out are gone, added ones stand where their time belongs');
    ok(way(P.parseStopEvents(div.replace(/<trias:UnplannedStop>true<\/trias:UnplannedStop>/g, ''))[0]) === '3048,3046,3047,4164,3687', 'diversion: a planned stop is never moved');
    ok(P.parseStopEvents('<trias:X>' + event('d8', '7', st('ThisCall', 'at:46:1:0:1', '20:00', '20:00', null, 'NotServicedStop') + st('OnwardCall', 'at:46:2:0:1', '20:05', '20:05', null, 'NotServicedStop')) + '</trias:X>')[0].cancelled,
      'diversion: a run that serves none of its stops counts as cancelled');
    const at46 = P.parseBoard('<trias:X>' + event('d9', '7', st('ThisCall', 'at:46:4046:0:4', '20:27', '20:27', null, 'NotServicedStop')) + event('d10', '3', st('ThisCall', 'at:46:4046:0:4', '20:28', '20:28', '20:28')) + '</trias:X>');
    ok(at46.length === 2 && P.toBoard(at46, at('20:20:00'), 12).jnyL.length === 1, 'diversion: the board of a stop does not list a run that leaves it out');
    const known = () => ({ key: d.key, cancelled: false, seen: 1, calls: ['3048:0:3', '3047:0:15', '4046:0:4', '3687:0:1', '9:0:1'].map((r, i) => ({ ref: 'at:46:' + r, name: r, at: i, ae: null, dt: i, de: null })) });
    const into = j => { const m = new Map([[d.key, known()]]); P.learn(m, j, 2); return m.get(d.key); };
    const none = c => ({ key: d.key, cancelled: true, none: true, whole: false, calls: known().calls.slice(0, c) });
    ok(!into(none(2)).cancelled && into(none(2)).calls.length === 5 && into(none(5)).cancelled, 'diversion: a run that only starts after the hub is not taken for cancelled there, one that ends there is');
    ok(into({ ...d, whole: false, calls: [d.calls[0], { ...d.calls[1], ref: 'at:46:3047' }] }).calls[1].ref === 'at:46:3047:0:15', 'diversion: a stop named without its platform keeps the one known');
    ok(way(into({ ...d })) === way(d), 'diversion: the whole new way replaces the old one, even with fewer stops');
    ok(way(into({ ...d, whole: false, calls: d.calls.slice(0, 5) })) === '3048,3047,3046,4164,3687,9', 'diversion: an answer up to its hub changes the way up to there and keeps the rest');
  }
  // departure boards, asked for by the app
  ok(P.boardRef('/api/dep/at:46:3047.json') === 'at:46:3047' && P.boardRef('/api/dep/at%3A46%3A3047.json?x=1') === 'at:46:3047', 'board: the stop id from the request path');
  ok(['/api/dep/at:46:3047:0:1.json', '/api/dep/at:46:1</x>.json', '/api/dep/../trias.json', '/api/dep/%E0.json', '/api/dep/at:46:.json', '/api/vehicles.json']
    .every(u => P.boardRef(u) === null), 'board: anything that is not exactly a stop id is refused');
  const breq = P.boardRequest('at:46:3047', at('20:00:00'), 30);
  ok(/<StopPointRef>at:46:3047<\/StopPointRef>/.test(breq) && /<IncludeOnwardCalls>false</.test(breq) && /<IncludeRealtimeData>true</.test(breq) &&
    /<DepArrTime>2026-11-30T20:00:00/.test(breq) && /<NumberOfResults>30</.test(breq), 'board: the departures of one stop, live, without the runs\' other stops');
  const rows = P.parseBoard(xml);
  ok(rows.length === 2 && rows[0].key === 'j1|2026-11-30' && rows[0].dt === at('20:23:00') && rows[0].de === at('20:24:00') && rows[1].de === null &&
    rows[0].dest === 'Krenngasse & mehr' && rows[0].mode === 'Straßenbahn', 'board: one row per departure, timetabled and live time');
  // at 20:21: j2 (20:20, no live time) has left, j3 is cancelled, j4 leaves before j1 (live 20:24)
  const more = [...rows, { ...rows[1], key: 'j3|2026-11-30', line: '7', dt: at('20:22:00'), cancelled: true }, { ...rows[1], key: 'j4|2026-11-30', line: '7', dt: at('20:22:30') }];
  const bd = P.toBoard(more, at('20:21:00'), 12);
  ok(bd.jnyL.length === 2 && bd.jnyL[0].jid === 'trias|j4-2026-11-30' && bd.jnyL[1].jid === 'trias|j1-2026-11-30', 'board: in the order they leave, without what has left or is cancelled');
  ok(bd.jnyL[0].stbStop.dTimeS === '212230' && bd.jnyL[0].stbStop.dTimeR === undefined && bd.jnyL[1].stbStop.dTimeS === '212300' && bd.jnyL[1].stbStop.dTimeR === '212400',
    'board: Vienna clock times, a live one only where there is one');
  ok(C.lineName(bd.common.prodL[bd.jnyL[1].prodX]) === '5' && C.kindOf(bd.common.prodL[bd.jnyL[1].prodX]) === 'tram' && bd.jnyL[1].dirTxt === 'Krenngasse & mehr' &&
    P.toBoard(more, at('20:21:00'), 1).jnyL.length === 1, 'board: the client reads line, kind and direction; no more rows than asked for');
  ok(P.BOARD_N >= 4 * P.BOARD_BACK_MIN + 2 * P.BOARD_MAX, 'board: at four departures a minute the request still reaches the ones to come');
  {
    // the card of a stop: the next eight, the rest on request, nothing hours away
    const { splitBoard } = box(script, ['BOARD_FIRST', 'BOARD_ALL', 'splitBoard'], 'const minsUntil = t => t;');
    const mk = a => a.map(m => ({ stbStop: { dTimeS: m } })), n = a => splitBoard(mk(a)).map(l => l.length).join();
    ok(n([1, 2, 3]) === '3,0' && n([0, 1, 2, 3, 4, 5, 5, 5, 6, 9, 14]) === '8,3' && n([0, 1, 2, 3, 4, 5, 5, 5, 6, 400, 401]) === '8,1' && n([]) === '0,0',
      'board: a stop shows eight departures and keeps the later ones ready, up to three hours ahead');
    ok(+/BOARD_ALL = (\d+)/.exec(script)[1] === P.BOARD_MAX, 'board: the app asks for as many as the poller hands out');
  }
  ok((html.match(/<input id="(from|to)"[^>]*autocorrect="off" spellcheck="false"/g) || []).length === 2, 'search: the phone does not mark or change the names of streets and stops');
  {
    // Android draws the small symbol of a notification from its transparency alone: an icon without any becomes a plain square
    const f = (/badge: '\.\/([^'?]+)/.exec(fs.readFileSync(path.join(root, 'sw.js'), 'utf8')) || [])[1], png = fs.readFileSync(path.join(root, f));
    ok(f === 'icons/badge-96.png' && png.readUInt32BE(16) === 96 && png.readUInt32BE(20) === 96 && png[25] === 6, 'reminder: its small symbol is a picture with transparency');
  }
  const { triasRef } = box(script, ['triasRef']);
  const { orNone } = box(script, ['orNone'], 'const i18 = s => s;');
  ok(orNone({ children: [], textContent: '', classList: { add() {} } }).textContent === 'No departures right now.' && orNone({ children: [{}], textContent: '4 Liebenau' }).textContent === '4 Liebenau' &&
    (script.match(/orNone\(rows\)/g) || []).length === 3, 'board: an empty one says so, also in the nearby list and on a landmark\'s card');
  ok(triasRef('A=1@O=Graz Jakominiplatz@X=15442083@Y=47067267@U=81@L=460304700@i=A×at:46:3047@') === 'at:46:3047' &&
    triasRef('A=1@O=Graz Jakominiplatz@l=x (Gleis/Steig E)@X=1@Y=2@U=81@L=460304718@i=A×at:46:3047:0:18@') === 'at:46:3047',
    'board: the app finds the stop id inside its own (a platform asks for its stop)');
  ok(triasRef('A=1@O=Graz Hauptbahnhof@X=1@Y=2@U=81@L=460304000@') === 'at:46:3040' && triasRef('A=2@O=Herrengasse 1@X=1@Y=2@') === null && triasRef(null) === null,
    'board: …or works it out from the number; an address has none');
  {
    // the stop list the poller publishes, and what the app makes of it with the switch on
    const loc = (ref, name, town, lon, lat, modes) => '<trias:LocationResult><trias:Location><trias:StopPoint><trias:StopPointRef>' + ref + '</trias:StopPointRef>' +
      '<trias:StopPointName><trias:Text>' + name + '</trias:Text></trias:StopPointName></trias:StopPoint><trias:LocationName><trias:Text>' + town + '</trias:Text></trias:LocationName>' +
      '<trias:GeoPosition><trias:Longitude>' + lon + '</trias:Longitude><trias:Latitude>' + lat + '</trias:Latitude></trias:GeoPosition></trias:Location><trias:Complete>true</trias:Complete>' +
      modes.map(m => '<trias:Mode><trias:PtMode>' + m + '</trias:PtMode></trias:Mode>').join('') + '</trias:LocationResult>';
    const parsed = P.parseStops(loc('at:46:3047', 'Jakominiplatz', 'Graz', '15.442081', '47.067274', ['tram', 'bus']) +
      loc('at:46:3040', 'Hauptbahnhof', 'Graz', '15.41693', '47.07274', ['rail', 'tram', 'bus']) + loc('at:46:1000', 'Schwarzweg', 'Steinberg (Vasoldsberg)', '15.54073', '47.04663', ['bus']));
    ok(parsed.get('at:46:3047').tram && !parsed.get('at:46:3047').rail && parsed.get('at:46:3040').rail && !parsed.get('at:46:1000').tram, 'stops: the list says where trams and trains stop');
    const rows = JSON.parse(JSON.stringify(P.stopsFile(parsed, new Map(), 0)));
    ok(rows.length === 3 && rows.map(r => r[0]).join() === 'at:46:1000,at:46:3040,at:46:3047' &&
      JSON.stringify(rows[2]) === '["at:46:3047","Jakominiplatz","Graz",47.06727,15.44208,1]' && rows[1][5] === 3 && rows[0][5] === 0,
      'stops: the published file has one short row per stop, in a fixed order');
    {
      // stops no line serves: learned from the boards people open, left out of the file
      const answer = (code, text) => '<trias:Trias><trias:StopEventResponse><trias:ErrorMessage><trias:Code>' + code + '</trias:Code><trias:Text><trias:Text>' + text +
        '</trias:Text><trias:Language>de</trias:Language></trias:Text></trias:ErrorMessage></trias:StopEventResponse></trias:Trias>';
      const none = answer('-4030', 'STOPEVENT_LOCATIONUNSERVED'), quiet = answer('-4050', 'STOPEVENT_NOEVENTFOUND');
      ok(P.saysUnserved(none) && P.saysUnserved(none.replace(/trias:/g, '')) && !P.saysUnserved(quiet) && !P.saysUnserved(xml) && P.parseBoard(none).length === 0,
        'unserved: told apart from a stop that merely has no departures now');
      const un = new Map(), t0 = at('20:00:00'), day = 86400000, note = (ref, x, now) => P.noteUnserved(un, parsed, ref, x, P.parseBoard(x), now);
      const ids = now => P.stopsFile(parsed, un, now).map(r => r[0]).join();
      ok(note('at:46:1000', quiet, t0) === false && note('at:46:1000', '', t0) === false && note('at:46:777', none, t0) === false && un.size === 0,
        'unserved: no departures, an empty answer or an id that is not in the list is not remembered');
      ok(note('at:46:1000', none, t0) === true && un.get('at:46:1000') === t0 && ids(t0) === 'at:46:3040,at:46:3047' && parsed.size === 3,
        'unserved: such a stop is left out of the published list, the poller itself keeps it');
      ok(ids(t0 + (P.UNSERVED_DAYS - 1) * day) === 'at:46:3040,at:46:3047' && ids(t0 + P.UNSERVED_DAYS * day) === 'at:46:1000,at:46:3040,at:46:3047',
        'unserved: after a while it is listed again, in case a line goes there now');
      ok(note('at:46:1000', xml, t0) === true && un.size === 0 && note('at:46:1000', xml, t0) === false, 'unserved: departures at the stop end it at once');
    }
    const A = box(script, ['GRAZ', 'kmFromGraz', 'metresBetween', 'searchWords', 'stopWords', 'stopFullName', 'triasLid', 'triasStops', 'nearStops', 'matchStops',
      'triasRef', 'POI_LABEL', 'poiKind', 'STREET', 'photonItems'], 'const i18 = s => s;');
    ok(A.stopFullName('Jakominiplatz', 'Graz') === 'Graz Jakominiplatz' && A.stopFullName('Schwarzweg', 'Steinberg (Vasoldsberg)') === 'Steinberg Schwarzweg' &&
      A.stopFullName('Altreiteregg', 'Altreiteregg') === 'Altreiteregg' && A.stopFullName('Großsulzer Straße', 'Großsulz') === 'Großsulz Großsulzer Straße' &&
      A.stopFullName('Weiz Bahnhof', 'Weiz') === 'Weiz Bahnhof', 'stops: place and name read as one, the place never twice');
    const lid = A.triasLid('at:46:3047', 'Graz Jakominiplatz', 47.06727, 15.44208);
    ok(lid === 'A=1@O=Graz Jakominiplatz@X=15442080@Y=47067270@U=81@L=460304700@i=A\u00d7at:46:3047@' && A.triasRef(lid) === 'at:46:3047' &&
      /@L=460000100@/.test(A.triasLid('at:46:1', 'Voitsberg Josefskirche', 47.05, 15.14)) && A.triasLid('at:46:3047:0:15', 'x', 1, 2) === null && A.triasLid('de:1:2', 'x', 1, 2) === null,
      'stops: each gets the id the trip search and the departure board know it by');
    const list = A.triasStops(rows.concat([['at:46:3046', 'Hauptplatz', 'Graz', 47.07093, 15.43823, 1], ['at:46:812', 'Hauptplatz', 'Weiz', 47.21791, 15.6238, 0],
      ['at:46:5000', 'Bahnhofstraße', 'Lieboch', 46.9742, 15.3373, 0], ['at:46:6000', 'Mühlgasse', 'Gleisdorf', 47.105, 15.708, 0], ['nonsense', 'x', 'y', 47, 15, 0],
      ['at:46:7000', 'Zentrum', 'Premstätten (Stmk)', 46.964, 15.403, 0]]));
    ok(list.length === 8 && list[7].name === 'Premstätten Zentrum' && list[7].sub === '' && list[2].name === 'Graz Jakominiplatz' && list[2].tram && list[0].sub === 'Steinberg (Vasoldsberg)' && list[2].sub === '' &&
      A.triasRef(list[1].lid) === 'at:46:3040', 'stops: the app reads the file, and leaves out what it cannot name');
    const nearL = A.nearStops(list, 47.0700, 15.4400, 700, 12);
    ok(nearL.map(l => l.name).join('|') === 'Graz Hauptplatz|Graz Jakominiplatz' && nearL[0].tram && nearL[0].ref === 'at:46:3046' &&
      nearL[1].lng === 15.44208 && nearL[1].lat === 47.06727 && A.nearStops(list, 47.07, 15.44, 700, 1).length === 1 && A.nearStops(list, 47.07, 15.44, 100, 5).length === 0,
      'stops: the nearest ones first, within the distance asked');
    const found = q => A.matchStops(list, q, 30).map(x => x.name).join('|');
    ok(found('jako') === 'Graz Jakominiplatz' && found('Graz Jakominiplatz') === 'Graz Jakominiplatz' && found('hauptpl') === 'Graz Hauptplatz|Weiz Hauptplatz' &&
      found('weiz haupt') === 'Weiz Hauptplatz' && found('xyz') === '' && found(' ') === '', 'stop search: every word typed is in the name, nearest to Graz first');
    ok(found('bahnhof') === 'Graz Hauptbahnhof|Lieboch Bahnhofstraße' && found('muhlgasse') === 'Gleisdorf Mühlgasse' && found('Bahnhofstrasse') === 'Lieboch Bahnhofstraße' &&
      A.matchStops(list, 'graz', 1).length === 1 && found('vasoldsberg schwarz') === 'Steinberg Schwarzweg' && found('stmk') === '', 'stop search: a word inside a name counts too; umlauts and ß may be typed plain; a village is found by its municipality');
    const ft = (p, lon, lat) => ({ properties: p, geometry: { coordinates: [lon, lat] } });
    const feats = [ft({ osm_key: 'shop', osm_value: 'jewelry', name: 'Schullin', street: 'Herrengasse', housenumber: '3', postcode: '8010', city: 'Graz' }, 15.4395, 47.0707),
      ft({ osm_key: 'amenity', osm_value: 'cafe', name: 'Zeitlos', street: 'Herrengasse', housenumber: '3', postcode: '8010', city: 'Graz' }, 15.4395, 47.0707),
      ft({ osm_key: 'building', osm_value: 'yes', street: 'Herrengasse', housenumber: '3', postcode: '8230', city: 'Hartberg' }, 15.97, 47.28),
      ft({ osm_key: 'highway', osm_value: 'pedestrian', name: 'Herrengasse', postcode: '8010', city: 'Graz' }, 15.4393, 47.0700),
      ft({ osm_key: 'highway', osm_value: 'footway', name: 'Murpromenade', city: 'Graz' }, 15.43, 47.07)];
    const items = A.photonItems(feats, 'Herrengasse 3');
    ok(items.map(x => x.kind + ' ' + x.name + ' · ' + x.sub).join('|') ===
      'Address Herrengasse 3 · 8010 Graz|Shop Schullin · Herrengasse 3, Graz|Café Zeitlos · Herrengasse 3, Graz|Address Herrengasse 3 · 8230 Hartberg|Address Herrengasse · 8010 Graz' &&
      items[0].isAddr && !items[0].isStop && A.photonItems(feats, 'Schullin').filter(x => x.isAddr).map(x => x.sub).join('|') === '8230 Hartberg|8010 Graz',
      'place search: streets and house numbers are offered as addresses, each once, and a footway is no place');
  }
  {
    // trip planning: the question, the request, and the answer in TripSearch shape
    const now = Date.parse('2026-12-09T07:40:30Z'), T = s => '2026-12-09T' + s + 'Z';
    const q = P.tripQuery('{"from":"at:46:3047","to":[47.03970001,15.4634]}', now);
    ok(q && q.from.ref === 'at:46:3047' && q.to.lat === 47.0397 && q.to.lng === 15.4634 && q.t === Date.parse(T('07:40:00')) && q.arr === false,
      'trips: a question from a stop to a point, leaving now');
    ok(P.tripQuery('{"from":"at:46:3047","to":"at:46:982","t":' + (now + 3600000) + ',"arr":true}', now).arr === true &&
      P.tripQuery('{"from":"at:46:3047</x>","to":"at:46:982"}', now) === null && P.tripQuery('{"from":[47,15],"to":[0,0]}', now) === null &&
      P.tripQuery('{"from":["47","15"],"to":"at:46:1"}', now) === null && P.tripQuery('{"from":"at:46:1","to":"at:46:2","t":"now"}', now) === null &&
      P.tripQuery('{"from":"at:46:1"}', now) === null && P.tripQuery('nonsense', now) === null && P.tripQuery('null', now) === null,
      'trips: anything that is not a stop id or a point near here is refused');
    const rq = P.planRequest(q), rqa = P.planRequest({ ...q, arr: true });
    ok(rq.indexOf('<Origin><LocationRef><StopPointRef>at:46:3047</StopPointRef></LocationRef><DepArrTime>2026-12-09T07:40:00.000Z</DepArrTime></Origin>') > 0 &&
      rq.indexOf('<Destination><LocationRef><GeoPosition><Longitude>15.4634</Longitude><Latitude>47.0397</Latitude></GeoPosition>') > 0 &&
      rq.indexOf('<IncludeRealtimeData>true<') > 0 && rqa.indexOf('</LocationRef></Origin>') > 0 && /<\/LocationRef><DepArrTime>[^<]+<\/DepArrTime><\/Destination>/.test(rqa),
      'trips: the request asks from a stop or a point, with the time at the end it belongs to');
    const tx = (tag, v) => '<trias:' + tag + '>' + v + '</trias:' + tag + '>', name = (tag, v) => tx(tag, tx('Text', v));
    const track = pts => tx('LegTrack', tx('TrackSection', tx('Projection', pts.map(p => tx('Position', tx('Longitude', p[1]) + tx('Latitude', p[0]))).join(''))));
    const ride = (o) => tx('TripLeg', tx('TimedLeg',
      tx('LegBoard', tx('StopPointRef', o.a) + name('StopPointName', o.an) + tx('ServiceDeparture', tx('TimetabledTime', T(o.dt)) + (o.de ? tx('EstimatedTime', T(o.de)) : ''))) +
      tx('LegAlight', tx('StopPointRef', o.b) + name('StopPointName', o.bn) + tx('ServiceArrival', tx('TimetabledTime', T(o.at)))) +
      tx('Service', tx('OperatingDayRef', '2026-12-09') + tx('JourneyRef', o.j) + tx('ServiceSection', tx('Mode', tx('PtMode', 'bus') + name('Name', o.mode)) + name('PublishedLineName', o.line)) +
        (o.cancelled ? tx('Cancelled', 'true') : '') + name('DestinationText', o.dest)) + track(o.pts)));
    const sp = (ref, n) => tx('StopPointRef', ref) + name('LocationName', n), gp = (lat, lng, n) => tx('GeoPosition', tx('Longitude', lng) + tx('Latitude', lat)) + name('LocationName', n);
    const walk = (tag, a, b, from, to, dur, mode) => tx('TripLeg', tx(tag, (mode ? tx('InterchangeMode', mode) : '') + tx('LegStart', a) + tx('LegEnd', b) +
      (from ? tx('TimeWindowStart', T(from)) + tx('TimeWindowEnd', T(to)) : '') + tx('Duration', dur)));
    const tripX = legs => tx('TripResult', tx('Trip', tx('Duration', 'PT38M') + legs.join('')));
    const gone = tripX([ride({ a: 'at:46:3047:0:3', an: 'Jakominiplatz', dt: '07:30:00', b: 'at:46:3024:0:2', bn: 'Liebenau Postamt', at: '07:50:00', j: 'stv:64:1', mode: 'Stadtbus', line: '64', dest: 'Puntigam', pts: [[47.067, 15.442], [47.039, 15.46]] })]);
    const seated = tripX([
      ride({ a: 'at:46:3047:0:3', an: 'Jakominiplatz', dt: '07:45:00', de: '07:47:00', b: 'at:46:4040:0:1', bn: 'Schulzentrum St.Peter', at: '07:55:00', j: 'stv:64:2', mode: 'Stadtbus', line: '64', dest: 'Schulzentrum St. Peter', pts: [[47.067, 15.442], [47.065, 15.45], [47.06, 15.464]] }),
      walk('InterchangeLeg', sp('at:46:4040:0:1', 'Graz Schulzentrum St.Peter'), sp('at:46:4040:0:1', 'Graz Schulzentrum St.Peter'), null, null, 'PT2M', 'remainInVehicle'),
      ride({ a: 'at:46:4040:0:1', an: 'Schulzentrum St.Peter', dt: '07:57:00', b: 'at:46:3024:0:2', bn: 'Liebenau Postamt', at: '08:06:00', j: 'stv:64:3', mode: 'Stadtbus', line: '64', dest: 'Puntigam', pts: [[47.06, 15.464], [47.039, 15.46]] }),
      walk('ContinuousLeg', sp('at:46:3024:0:2', 'Graz Liebenau Postamt'), gp(47.0397, 15.4634, 'Graz, Ziel'), '08:06:00', '08:11:00', 'PT5M')]);
    const off = tripX([ride({ a: 'at:46:3047:0:1', an: 'Jakominiplatz', dt: '07:50:00', b: 'at:46:3024:0:2', bn: 'Liebenau Postamt', at: '08:10:00', j: 'stv:74:1', mode: 'Stadtbus', line: '74', dest: 'Thondorf', cancelled: true, pts: [[47.067, 15.442], [47.039, 15.46]] })]);
    const change = tripX([
      ride({ a: 'at:46:3047:0:5', an: 'Graz Jakominiplatz', dt: '07:42:00', b: 'at:46:5001:0:1', bn: 'Steyrergasse', at: '07:46:00', j: 'stv:4:1', mode: 'Straßenbahn', line: '4', dest: 'Liebenau', pts: [[47.067, 15.442], [47.061, 15.444]] }),
      walk('InterchangeLeg', sp('at:46:5001:0:1', 'Graz Steyrergasse'), sp('at:46:5002:0:1', 'Graz Steyrergasse Remise'), null, null, 'PT4M', 'walk'),
      ride({ a: 'at:46:5002:0:1', an: 'Steyrergasse Remise', dt: '07:52:00', b: 'at:46:9999:0:1', bn: 'Weit Weg Ort', at: '08:20:00', j: 'stv:72:1', mode: 'Stadtbus', line: '72', dest: 'Weit Weg', pts: [[47.061, 15.4441], [47.0, 15.6]] })]);
    const afoot = tripX([walk('ContinuousLeg', sp('at:46:3047', 'Graz, Jakominiplatz'), gp(47.0397, 15.4634, 'Graz, Ziel'), '07:40:00', '08:30:00', 'PT50M')]);
    const trips = P.parseTrips(gone + seated + off + change + afoot);
    ok(trips.length === 4 && trips[1].legs.length === 4 && trips[1].legs[0].ride && trips[1].legs[0].de === Date.parse(T('07:47:00')) && trips[1].legs[0].pts.length === 3 &&
      !trips[1].legs[1].ride && trips[1].legs[1].secs === 120 && trips[1].legs[1].dt === null && trips[1].legs[1].stay && !trips[3].legs[1].stay && trips[1].legs[3].to.lat === 47.0397 && trips[1].legs[3].at === Date.parse(T('08:11:00')) &&
      trips[2].legs[0].cancelled && trips[3].legs[0].mode === 'Straßenbahn' && trips[3].legs[0].key === 'stv:4:1|2026-12-09',
      'trips: rides and walks are read from the answer; a trip all on foot is left out');
    const stopsT = new Map([['at:46:3047', { name: 'Jakominiplatz', town: 'Graz', lat: 47.06727, lng: 15.44208 }], ['at:46:3024', { name: 'Liebenau Postamt', town: 'Graz', lat: 47.03923, lng: 15.4602 }],
      ['at:46:4040', { name: 'Schulzentrum St.Peter', town: 'Graz', lat: 47.06024, lng: 15.46388 }], ['at:46:5001', { name: 'Steyrergasse', town: 'Graz', lat: 47.0612, lng: 15.4439 }],
      ['at:46:5002', { name: 'Remise', town: 'Steyrergasse (Graz)', lat: 47.06107, lng: 15.44406 }]]);
    const r = JSON.parse(JSON.stringify(P.toTrips(trips, q, stopsT))), L = r.common.locL, c0 = r.outConL[0], c1 = r.outConL[1];
    ok(r.outConL.length === 2 && c0.dep.dTimeS === '084200' && c1.dep.dTimeS === '084500', 'trips: connections that have left or have a cancelled ride are left out, the rest in the order they leave');
    ok(c1.secL.length === 2 && c1.chg === 0 && c1.secL[0].type === 'JNY' && c1.secL[0].jny.jid === 'trias|stv-64-2-2026-12-09' && c1.secL[0].jny.dirTxt === 'Puntigam' &&
      L[c1.secL[0].arr.locX].name === 'Graz Liebenau Postamt' && c1.secL[0].arr.aTimeS === '090600' && C.lineName(r.common.prodL[c1.secL[0].jny.prodX]) === '64' &&
      P.encodePoly([[47.067, 15.442], [47.065, 15.45], [47.06, 15.464], [47.06, 15.464], [47.039, 15.46]]).indexOf(r.common.polyL[c1.secL[0].jny.polyG.polyXL[0]].crdEncYX.slice(0, 8)) === 0,
      'trips: a vehicle that runs on under its line number is one ride, with one track');
    ok(c1.date === '20261209' && c1.dep.dTimeR === '084700' && c1.arr.aTimeS === '091100' && c1.dur === '002400' && c1.secL[1].type === 'WALK' && c1.secL[1].gis.dur === '000500' &&
      L[c1.dep.locX].name === 'Graz Jakominiplatz' && L[c1.dep.locX].crd.x === 15442080 && L[c1.arr.locX].end === 'to' && L[c1.arr.locX].name === '' &&
      L[c1.arr.locX].crd.y === 47039700 && L[c1.dep.locX].lid === undefined && L[c1.dep.locX].ref === 'at:46:3047' && L[c1.arr.locX].ref === undefined,
      'trips: Vienna clock times, live where there is one; the point at the end is the one asked for and has no name here');
    ok(c0.chg === 1 && c0.secL.map(s => s.type).join() === 'JNY,WALK,JNY' && c0.secL[1].gis.dur === '000400' && c0.secL[1].dep.dTimeS === '084600' && c0.secL[1].arr.aTimeS === '085000' &&
      L[c0.secL[1].arr.locX].name === 'Steyrergasse Remise' && L[c0.arr.locX].name === 'Weit Weg Ort' && L[c0.arr.locX].crd.x === 15600000 && c0.dep.locX === c1.dep.locX &&
      C.kindOf(r.common.prodL[c0.secL[0].jny.prodX]) === 'tram' && r.common.polyL.length === 3,
      'trips: a change on foot between two stops is a walk with its minutes; a stop the list lacks sits where its ride ends');
    const byArr = t => P.toTrips(trips, { ...q, arr: true, t: Date.parse(T(t)) }, stopsT).outConL.map(c => c.arr.aTimeS).join();
    ok(byArr('08:10:00') === '085000' && byArr('08:11:00') === '085000,091100', 'trips: asked by arrival, what comes too late is left out');
    const { tripEndArg, tripQuestion } = box(script, ['triasRef', 'tripEndArg', 'tripQuestion']);
    const jako = { lid: 'A=1@O=Graz Jakominiplatz@X=15442083@Y=47067267@U=81@L=460304718@i=A×at:46:3047:0:18@', name: 'Graz Jakominiplatz' };
    ok(tripEndArg(jako) === 'at:46:3047' && tripEndArg({ crd: { x: 15450000, y: 47075500 }, name: 'My location' }).join() === '47.0755,15.45' &&
      tripEndArg({ lid: 'A=2@O=Herrengasse 3, 8010 Graz@X=15439100@Y=47071200@U=103@', name: 'x' }).join() === '47.0712,15.4391' && tripEndArg({ name: 'x' }) === null,
      'trips: the app asks with a stop id where it has one, else with the point');
    const q2 = tripQuestion(jako, { crd: { x: 15463400, y: 47039700 }, name: 'Herrengasse 3' }, { outDate: '20261209', outTime: '084500', outFrwd: false });
    ok(JSON.stringify(tripQuestion(jako, jako, {})) === '{"from":"at:46:3047","to":"at:46:3047"}' && q2.t === new Date(2026, 11, 9, 8, 45).getTime() && q2.arr === true &&
      JSON.stringify(q2).indexOf('Herrengasse') < 0 && tripQuestion(jako, jako, { outDate: '20261209', outTime: '084500', outFrwd: true }).arr === undefined &&
      tripQuestion(jako, { name: 'x' }, {}) === null && P.tripQuery(JSON.stringify(q2), q2.t) !== null,
      'trips: the question carries places and time, and no name the user typed');
  }
  const w = P.whereAt(j, at('20:22:30'));
  ok(w.state === 'moving' && w.i === 0 && near(w.frac, 0.5) && w.live, 'trias: halfway between two stops by the live times, not the timetable');
  const dwell = P.whereAt(j, at('20:23:45'));
  ok(dwell.state === 'at stop' && dwell.i === 1 && P.whereAt(j, at('20:24:00')).state === 'moving', 'trias: standing at a stop until its live departure');
  ok(P.whereAt(js[1], at('20:23:00')).live === false && near(P.whereAt(js[1], at('20:23:00')).frac, 0.5), 'trias: without live data the timetable places the vehicle');
  const stops = new Map([['at:46:1', { lat: 47.07, lng: 15.44 }], ['at:46:2', { lat: 47.08, lng: 15.44 }], ['at:46:3', { lat: 47.08, lng: 15.46 }]]);
  const p = P.placeAt(j, w, stops);
  ok(near(p.lat, 47.075) && near(p.lng, 15.44) && near(p.head, 0), 'trias: the point halfway along the straight line, heading north');
  ok(P.placeAt(js[1], P.whereAt(js[1], at('20:23:00')), stops) === null, 'trias: no position when a stop has no coordinates');
  ok(P.stopKey('at:46:3047:0:15') === 'at:46:3047' && P.parseStops('<trias:LocationResult><trias:Location><trias:StopPoint><trias:StopPointRef>at:46:3047</trias:StopPointRef>' +
    '<trias:StopPointName><trias:Text>Jakominiplatz</trias:Text></trias:StopPointName></trias:StopPoint><trias:LocationName><trias:Text>Graz</trias:Text></trias:LocationName>' +
    '<trias:GeoPosition><trias:Longitude>15.44208</trias:Longitude><trias:Latitude>47.06727</trias:Latitude></trias:GeoPosition></trias:Location></trias:LocationResult>')
    .get('at:46:3047').town === 'Graz', 'trias: stop list with coordinates, platforms map to their stop');
  ok(P.hafasClock(at('20:22:05')) === '212205' && P.hafasClock(at('23:15:00'), '2026-11-30') === '01001500' && P.hafasClock(null) === undefined &&
    P.hafasClock(Date.parse('2026-07-01T10:00:00Z')) === '120000', 'trias: HAFAS clock strings in Vienna time, past midnight and in summer');
  const feed = P.toFeed(js, stops, at('20:22:30')), v = feed.jnyL[0], names = v.stopL.map(s => feed.common.locL[s.locX].name);
  ok(feed.jnyL.length === 1 && v.pos.y === 47075000 && v.pos.x === 15440000 && v.dirGeo === 8 && v.jid === 'trias|j1-2026-11-30' && v.rt === true && !v.seg,
    'trias feed: only placeable vehicles, position in microdegrees, HAFAS heading');
  ok(names.join('|') === 'Astop|Astop|Graz Bstop (Platz)|Cstop' && v.stopL[2].aTimeS === '212300' && v.stopL[2].aTimeR === '212330' && v.stopL[3].aTimeS === '01001000',
    'trias feed: stopL is origin, previous, next, destination');
  const prod = feed.common.prodL[v.prodX];
  ok(C.kindOf(prod) === 'tram' && C.lineName(prod) === '5' && C.delayOf(v.stopL[1]) === 0 && C.delayOf(v.stopL[2]) === 1 && JSON.stringify(v).indexOf('undefined') < 0,
    'trias feed: the client reads line, kind and delay from it');
  const now = at('20:00:00');
  ok(P.nextCount(110, now + 5 * 60000, now) === 135 && P.nextCount(250, now + 60000, now) === 260 && P.nextCount(110, now + 15 * 60000, now) === 110 &&
    P.nextCount(110, now + 40 * 60000, now) === 95 && P.nextCount(20, now + 40 * 60000, now) === 10 && P.nextCount(110, null, now) === 110,
    'trias: the request size follows how far ahead the answer reaches');
  ok(P.nextCount(110, now + 30 * 60000, now, P.AHEAD_ARR) === 135 && P.nextCount(110, now + 60 * 60000, now, P.AHEAD_ARR) === 110 &&
    P.nextCount(110, now + 80 * 60000, now, P.AHEAD_ARR) === 95, 'trias: arrivals are asked about an hour ahead');
  // hubs marked 'r' are asked in the first round and then in every RARE_EVERY-th, each in its own
  const ring = [{}, { rare: true }, {}, { rare: true }], asked = [];
  for (let i = 0; i < ring.length * (1 + 2 * P.RARE_EVERY);) { i = P.nextHub(ring, i); asked.push(i++); }
  const later = k => asked.filter(i => i >= ring.length && i < ring.length * (1 + 2 * P.RARE_EVERY) && i % ring.length === k);
  ok(asked.slice(0, 4).join() === '0,1,2,3' && later(0).length === 2 * P.RARE_EVERY && later(2).length === 2 * P.RARE_EVERY && later(1).length === 2 && later(3).length === 2 &&
    later(1)[1] - later(1)[0] === P.RARE_EVERY * ring.length && later(1)[0] + 2 !== later(3)[0] && P.nextHub([{ rare: true }], 1) === P.RARE_EVERY,
    'trias: rare hubs are asked every few rounds, the others in every one');
  // a run on its way stays until its end, however long ago a hub reported it
  const ride = (from, to, seen) => ({ seen: at(seen), calls: [{ ref: 'a', dt: at(from) }, { ref: 'b', at: at(to) }] });
  ok(!P.isOver(ride('18:30:00', '20:30:00', '19:00:00'), now) && P.isOver(ride('18:30:00', '19:57:00', '19:59:00'), now) && !P.isOver(ride('18:30:00', '19:59:00', '19:59:00'), now) &&
    P.isOver(ride('20:10:00', '20:30:00', '19:00:00'), now) && !P.isOver(ride('20:10:00', '20:30:00', '19:30:00'), now) &&
    P.isOver({ seen: at('19:00:00'), calls: [{ ref: 'a', dt: at('18:30:00') }, { ref: 'b' }] }, now), 'trias: a run is forgotten at its end, or when it was never seen to start');
  // over a restart: what is still on its way comes back as it was, what ended in between does not
  const before = new Map([['on', Object.assign(ride('19:30:00', '20:30:00', '19:58:00'), { key: 'on', line: '714' })], ['done', Object.assign(ride('19:30:00', '19:59:00', '19:58:00'), { key: 'done' })]]);
  const kept = P.packJourneys(before, at('19:59:00')), restored = P.unpackJourneys(kept, at('20:02:00'));
  ok(restored.size === 1 && JSON.stringify(restored.get('on')) === JSON.stringify(before.get('on')), 'trias: journeys survive a restart, ended ones are left out');
  ok(P.unpackJourneys(kept, at('20:29:00')).size === 1 && P.unpackJourneys(P.packJourneys(before, at('19:30:00')), at('20:20:00')).size === 0 && P.unpackJourneys('{}', now).size === 0,
    'trias: journeys from a file that is too old are not used');
  // a run first seen when it has been on the map for minutes: the stop it came on at
  const mapSpots = new Map([['at:46:70', { lat: 47.4, lng: 15.9 }], ['at:46:71', { lat: 47.07, lng: 15.44, name: 'Start', town: 'Graz' }], ['at:46:72', { lat: 47.03, lng: 15.5, name: 'Kreisverkehr', town: 'Raaba' }]]);
  const lateRun = (a, b, c) => ({ line: '62', calls: [{ ref: 'at:46:70:0:1', dt: at(a) }, { ref: 'at:46:71:0:1', at: at(b), dt: at(b) }, { ref: 'at:46:72:0:1', at: at(c) }] });
  ok(P.entryStop(lateRun('19:00:00', '19:50:00', '20:30:00'), mapSpots) === 1 && P.lateFrom(lateRun('19:00:00', '19:50:00', '20:30:00'), mapSpots, now) === 'at:46:71' &&
    P.lateFrom(lateRun('19:00:00', '19:58:00', '20:30:00'), mapSpots, now) === null && P.lateFrom(lateRun('19:00:00', '20:10:00', '20:30:00'), mapSpots, now) === null &&
    P.lateFrom(lateRun('19:00:00', '19:30:00', '19:59:00'), mapSpots, now) === null && P.lateFrom(Object.assign(lateRun('19:00:00', '19:50:00', '20:30:00'), { cancelled: true }), mapSpots, now) === null &&
    P.lateFrom({ calls: [{ ref: 'at:46:70:0:1', dt: at('19:00:00') }, { ref: 'at:46:71:0:1', at: at('20:30:00') }] }, mapSpots, now) === null,
    'trias: a run first seen minutes after it came onto the map is late, at the stop it came on at');
  const lateLog = new Map([['at:46:71', [[now - 25 * 3600000, '62']]]]), lateHits = [];
  for (let k = 0; k < P.AUTO_RUNS; k++) lateHits.push(P.noteLate(lateLog, 'at:46:71', '62', now + k * 60000));
  ok(lateHits.filter(Boolean).length === 1 && lateHits[P.AUTO_RUNS - 1] && lateLog.get('at:46:71').length === P.AUTO_RUNS, 'trias: a stop counts once it had several late runs within a day');
  const autoSet = new Map();
  for (let k = 1; k <= P.AUTO_MAX; k++) P.addAuto(autoSet, 's' + k, k);
  ok(P.addAuto(autoSet, 'at:46:72', now) && autoSet.size === P.AUTO_MAX && !autoSet.has('s1') && autoSet.has('s2') && !P.addAuto(autoSet, 'at:46:72', now + 1),
    'trias: a stop added by itself is added once, and the oldest makes room');
  const autoIn = new Map([['at:46:71', 1], ['at:46:72', 2], ['at:46:99', 3]]), autoAsk = P.autoHubs(autoIn, mapSpots, [{ ref: 'at:46:71', type: 'departure' }]);
  ok(autoAsk.length === 1 && autoAsk[0].ref === 'at:46:72' && autoAsk[0].name === 'Raaba Kreisverkehr' && autoAsk[0].rare && autoAsk[0].auto && autoAsk[0].type === 'departure' &&
    P.autoHubs(autoIn, mapSpots, [{ ref: 'at:46:71', type: 'arrival' }]).map(h => h.name).join() === 'Start,Raaba Kreisverkehr',
    'trias: stops added by itself are asked for departures, unless the list does that already or the stop is gone');
  // an express run between a stop of the list and one far away: that one is looked up, the one after it is not
  const trip = { calls: [{ ref: 'at:46:1:0:1', dt: at('19:50:00') }, { ref: 'at:46:2:0:1', at: at('20:10:00'), dt: at('20:10:00') }, { ref: 'at:46:3:0:1', at: at('20:30:00') }] };
  const known = new Map([['at:46:1', {}]]), beyond = new Map(), asks = new Map(), look = t => P.farStop([trip], known, beyond, asks, at(t));
  ok(look('19:40:00') === null && look('20:00:00') === 'at:46:2' && look('20:20:00') === null, 'trias: the far end of an express leg is looked up');
  asks.set('at:46:2', now); ok(look('20:00:00') === null, 'trias: a far stop is not asked for again and again');
  known.set('at:46:2', {}); beyond.set('at:46:2', {}); ok(look('20:20:00') === null, 'trias: a far stop does not lead to the next one');
  // a run that ends at a hub never departs there: such hubs are asked for arrivals too
  const town = new Map(P.HUBS.map(([name, , t], k) => ['at:46:' + k, { name, town: t || 'Graz' }]).concat([['at:46:900', { name: 'Jakominiplatz', town: 'Elsewhere' }]]));
  const round = P.resolveHubs(town), jako = round.filter(h => h.name === 'Jakominiplatz');
  ok(round.length === P.HUBS.reduce((a, [, ask]) => a + ask.replace('r', '').length, 0) && jako.map(h => h.type).join() === 'departure,arrival' && jako.every(h => h.ref === 'at:46:0') &&
    P.HUBS.every(([name, ask, t]) => /^(d|a|da)r?$/.test(ask) && P.HUBS.filter(h => h[0] === name && h[2] === t && h[1].includes('r') === ask.includes('r')).length === 1),
    'trias: every hub is asked for departures, arrivals or both, by its stop in Graz');
  const dep = P.stopEventRequest('at:46:1', at('20:00:00'), 50), arr = P.stopEventRequest('at:46:1', at('20:00:00'), 50, 'arrival');
  ok(/<StopEventType>departure</.test(dep) && /<IncludeOnwardCalls>true</.test(dep) && /<StopEventType>arrival</.test(arr) && /<IncludeOnwardCalls>false</.test(arr) &&
    [dep, arr].every(x => /<IncludeRealtimeData>true</.test(x) && /<IncludePreviousCalls>true</.test(x) && /<DepArrTime>2026-11-30T20:00:00.000Z</.test(x)),
    'trias: arrivals are asked without the stops after the hub, both with live data');
  // an arrivals answer has the run only up to its hub
  const run = (n, late) => ({ key: 'k', cancelled: false, calls: ['at:46:1:0:1', 'at:46:2:0:1', 'at:46:3:0:1'].slice(0, n).map((ref, k) => ({ ref, name: 's' + k, at: k * 60000, ae: k * 60000 + late, dt: n === 3 ? k * 60000 + 5000 : null, de: null })) });
  const table = new Map();
  P.learn(table, run(2, 0), 1);
  P.learn(table, run(3, 10000), 2);
  ok(table.get('k').calls.length === 3 && table.get('k').seen === 2, 'trias: a run known up to a hub is replaced by the whole run');
  P.learn(table, run(2, 20000), 3);
  const k = table.get('k');
  ok(k.calls.length === 3 && k.calls[1].ae === 80000 && k.calls[1].dt === 65000 && k.calls[2].ae === 130000 && k.seen === 3,
    'trias: a shorter answer refreshes the times it has, keeps the hub\'s departure and never shortens the run');
  // a departures answer has the whole run, but its own stop without the arrival: that is kept from before too
  const full = run(3, 30000); full.calls[1].at = null; full.calls[1].ae = null;
  P.learn(table, full, 4);
  const k4 = table.get('k');
  ok(k4 === full && k4.calls[1].at === 60000 && k4.calls[1].ae === 80000 && k4.calls[2].ae === 150000 && k4.calls[0].ae === 30000 && k4.seen === 4,
    'trias: a whole-run answer takes over, with the times it lacks kept from the one before');
  // the source puts a tram on a run 36 min later; the hub's arrivals answer says so first
  const ahead = (n, min, dwell) => ({ key: 'e', day: '2026-11-30', line: '5', mode: 'Straßenbahn', dest: '', cancelled: false, here: 0, calls: ['at:46:1:0:1', 'at:46:2:0:1', 'at:46:3:0:1'].slice(0, n).map((ref, k) => {
    const t = at('20:40:00') + k * 600000, hub = n === 2 && k === 1;
    return { ref, name: 's' + k, at: k ? t : null, ae: k && min != null ? t + min * 60000 : null, dt: hub ? null : t, de: hub || min == null ? null : t + (min + (dwell || 0)) * 60000 };
  }) });
  const merge = (first, second) => { const m = new Map(); P.learn(m, first, 1); P.learn(m, second, 2); return m.get('e'); };
  const jumped = merge(ahead(3, 0), ahead(2, -36)), blank = merge(ahead(3, null), ahead(2, -36));
  ok([jumped, blank].every(e => e.calls[1].de === at('20:14:00') && e.calls[2].ae === at('20:24:00') && P.whereAt(e, at('20:19:00')).state === 'moving' && near(P.whereAt(e, at('20:19:00')).frac, 0.5)),
    'trias: a tram put on a run half an hour later drives on past the hub instead of standing there until the old time');
  ok(merge(ahead(3, 0), ahead(2, -5)).calls[1].de === at('20:50:00') && merge(ahead(3, 0), ahead(2, -5)).calls[2].ae === at('21:00:00') &&
    merge(ahead(3, 0), ahead(2, 12)).calls[2].ae === at('21:00:00') && merge(ahead(3, -36), ahead(2, -36)).calls[2].ae === at('20:24:00') &&
    merge(ahead(3, -36), ahead(2, null)).calls[1].ae === at('20:14:00') && merge(ahead(3, 0), ahead(2, null)).calls[2].ae === at('21:00:00') &&
    merge(ahead(3, -34), ahead(2, -36)).calls[2].ae === at('20:26:00') && merge(ahead(2, -36), ahead(3, 0)).calls[2].ae === at('21:00:00'),
    'trias: a few minutes early leaves the later stops alone, and so do later stops that know already');
  ok(P.hafasClock(at('22:59:59'), '2026-11-30') === '235959' && P.hafasClock(at('23:00:00'), '2026-11-30') === '01000000' && P.hafasClock(Date.parse('2026-03-29T00:59:59Z')) === '015959' &&
    P.hafasClock(Date.parse('2026-03-29T01:00:00Z')) === '030000' && P.hafasClock(Date.parse('2026-10-25T00:30:00Z')) === '023000' && P.hafasClock(Date.parse('2026-10-25T01:30:00Z')) === '023000',
    'trias: clock strings across midnight and across both summer-time changes');
  // ---- street paths: a trip answer's track, cut at its stops ----
  // an L: 1113 m north from A to the corner, then 759 m east to C; B lies 300 m before the corner
  const leg = (refs, pts) => '<trias:TripLeg><trias:TimedLeg><trias:LegBoard><trias:StopPointRef>' + refs[0] + '</trias:StopPointRef></trias:LegBoard>' +
    refs.slice(1, -1).map(r => '<trias:LegIntermediates><trias:StopPointRef>' + r + '</trias:StopPointRef></trias:LegIntermediates>').join('') +
    '<trias:LegAlight><trias:StopPointRef>' + refs[refs.length - 1] + '</trias:StopPointRef></trias:LegAlight><trias:Service><trias:JourneyRef>x</trias:JourneyRef></trias:Service>' +
    '<trias:LegTrack><trias:TrackSection><trias:TrackStart><trias:StopPointRef>' + refs[0] + '</trias:StopPointRef></trias:TrackStart><trias:Projection>' +
    pts.map(q => '<trias:Position><trias:Longitude>' + q[1] + '</trias:Longitude><trias:Latitude>' + q[0] + '</trias:Latitude></trias:Position>').join('') +
    '</trias:Projection></trias:TrackSection></trias:LegTrack></trias:TimedLeg></trias:TripLeg>';
  const track = [[47.07, 15.44], [47.072, 15.44], [47.075, 15.44], [47.078, 15.44], [47.08, 15.44], [47.08, 15.45], [47.08, 15.46]];
  const legs = P.parseTripLegs('<trias:TripResponse>' + leg(['at:46:1:0:1', 'at:46:4:0:1', 'at:46:3:0:1'], track) + '</trias:TripResponse>');
  ok(legs.length === 1 && legs[0].refs.join() === 'at:46:1:0:1,at:46:4:0:1,at:46:3:0:1' && legs[0].pts.length === 7 && legs[0].pts[5][1] === 15.45,
    'trias paths: a trip answer gives the leg\'s platforms in order and its track');
  const tr = P.tripRequest('at:46:1:0:1', 'at:46:3:0:1', at('20:00:00'), 'stv:33004::R', 'inward');
  ok(/<Params><LineFilter><Line><LineRef>stv:33004::R<\/LineRef><DirectionRef>inward<\/DirectionRef><\/Line><Exclude>false<\/Exclude><\/LineFilter>/.test(tr) &&
    /<Origin><LocationRef><StopPointRef>at:46:1:0:1</.test(tr) && /<Destination><LocationRef><StopPointRef>at:46:3:0:1</.test(tr) && /<IncludeLegProjection>true</.test(tr) &&
    !/LineFilter/.test(P.tripRequest('a', 'b', 0, '', '')), 'trias paths: the trip is asked for on the run\'s own line, with its track');
  // the stop list knows B a little off the track (stop, not platform, coordinates)
  const stops4 = new Map([...stops, ['at:46:4', { lat: 47.0773, lng: 15.4403 }]]);
  const cut = new Map(P.splitLeg(legs[0], stops4)), ab = cut.get('at:46:1:0:1>at:46:4:0:1'), bc = cut.get('at:46:4:0:1>at:46:3:0:1');
  ok(cut.size === 2 && ab.length === 2 && near(ab[1][0], 47.0773) && near(ab[1][1], 15.44) && bc.length === 3 && near(bc[1][0], 47.08) && near(bc[1][1], 15.44) && near(bc[2][1], 15.46),
    'trias paths: the track is cut at its stops, straight stretches thinned, the corner kept');
  ok(near(P.cumOf(ab)[1], 813, 3) && near(P.cumOf(bc)[2], 300 + 1516, 6), 'trias paths: lengths along the track');
  ok(P.splitLeg(legs[0], new Map([...stops, ['at:46:4', { lat: 47.0773, lng: 15.4440 }]])).length === 0 &&
    P.splitLeg(legs[0], stops).length === 0 && P.splitLeg({ refs: legs[0].refs, pts: track }, new Map([...stops4, ['at:46:1', { lat: 47.2, lng: 15.44 }]])).length === 0,
    'trias paths: a stop far from the track, or unknown, leaves its stretches out; a track that starts elsewhere is not used');
  // a run that comes back along the same street: the second visit is found after the first, not at it
  const there = [[47.07, 15.44], [47.08, 15.44], [47.07, 15.44001]], back = P.splitLeg({ refs: ['at:46:1:0:1', 'at:46:2:0:1', 'at:46:1:0:2', 'at:46:9:0:1'], pts: there.concat([[47.07, 15.45]]) },
    new Map([...stops, ['at:46:9', { lat: 47.07, lng: 15.45 }]]));
  ok(back.length === 3 && near(P.cumOf(back[0][1])[1], 1113, 3) && near(P.cumOf(back[1][1])[1], 1113, 3) && near(back[1][1][1][0], 47.07),
    'trias paths: a stop passed twice is placed in the order of the run');
  // along the path: half the time between B and C is past the corner, not on the chord
  const table4 = new Map([...cut].map(([k2, pts]) => [k2, P.mkPath(pts)]));
  const jr = { key: 'r', cancelled: false, lineRef: 'L', dirRef: 'outward', calls: [
    { ref: 'at:46:1:0:1', name: 'A', at: null, ae: null, dt: at('20:00:00'), de: null }, { ref: 'at:46:4:0:1', name: 'B', at: at('20:02:00'), ae: null, dt: at('20:02:00'), de: null },
    { ref: 'at:46:3:0:1', name: 'C', at: at('20:06:00'), ae: null, dt: null, de: null }] };
  const mid = P.placeAt(jr, P.whereAt(jr, at('20:04:00')), stops4, table4), chord = P.placeAt(jr, P.whereAt(jr, at('20:04:00')), stops4);
  ok(mid.road === true && near(mid.lat, 47.08) && near(mid.lng, 15.44 + (908 - 300) / 75900, 0.0002) && near(mid.head, 90, 1) && !chord.road && near(chord.lat, (47.0773 + 47.08) / 2),
    'trias paths: a vehicle is placed along the street path, heading along it; without one on the straight line');
  const stand = P.placeAt(jr, P.whereAt(jr, at('20:02:00')), stops4, table4);
  ok(P.whereAt(jr, at('20:02:00')).state === 'moving' && near(stand.lat, 47.0773) && near(stand.lng, 15.44) && near(stand.head, 0, 1), 'trias paths: at a stop it stands on the track, not at the stop\'s centre');
  const fd = P.toFeed([jr], stops4, at('20:04:00'), table4).jnyL[0];
  ok(near(fd.pos.y / 1e6, 47.08) && fd.dirGeo === 0, 'trias feed: the position and heading come from the path');
  // which run to ask a path for
  const triedM = new Map(), nowP = at('20:03:00');
  const job = P.pathJob([jr], stops4, new Map(), triedM, nowP);
  ok(job && job.a === 0 && job.b === 2 && job.key === 'L|outward|at:46:1:0:1|at:46:3:0:1' && P.pathJob([jr], stops4, table4, triedM, nowP) === null &&
    P.pathJob([jr], stops4, new Map(), new Map([[job.key, nowP - 3600000]]), nowP) === null && P.pathJob([jr], stops4, new Map(), new Map([[job.key, nowP - 13 * 3600000]]), nowP) !== null &&
    P.pathJob([jr], stops4, new Map(), triedM, at('21:00:00')) === null,
    'trias paths: asked for runs on the road with a stretch missing, once in twelve hours');
  // a run from outside the stop list: asked for from its first stop inside; when that gave no trip, the whole run
  const far = { key: 'f', cancelled: false, lineRef: 'X', dirRef: 'inward', calls: [{ ref: 'at:46:77:0:1', name: 'Far', at: null, ae: null, dt: at('19:30:00'), de: null }].concat(jr.calls) };
  const part = P.pathJob([far], stops4, new Map(), new Map(), nowP), pk = 'X|inward|at:46:1:0:1|at:46:3:0:1';
  const again = P.pathJob([far], stops4, new Map(), new Map([[pk, nowP - 1000], [pk + '|whole', 0]]), nowP);
  ok(part.a === 1 && part.b === 3 && part.key === pk && P.pathJob([far], stops4, new Map(), new Map([[pk, nowP - 1000]]), nowP) === null &&
    again.a === 0 && again.b === 3 && again.key === pk + '|whole' && P.pathJob([far], stops4, new Map(), new Map([[pk, nowP - 1000], [pk + '|whole', nowP - 500]]), nowP) === null,
    'trias paths: a run that cannot be boarded at its first stop in the area is asked for as a whole');
  const failedAt = new Map([[job.key, P.retrySoon(nowP)]]);
  ok(P.pathJob([jr], stops4, new Map(), failedAt, nowP) === null && P.pathJob([jr], stops4, new Map(), failedAt, nowP + 60000) === null &&
    P.pathJob([jr], stops4, new Map(), failedAt, at('20:05:00')) === null,
    'trias paths: a request that failed outright is not repeated at once');
  const late = { ...jr, calls: jr.calls.map(c => ({ ...c, at: c.at && c.at + 600000, dt: c.dt && c.dt + 600000 })) };
  ok(P.pathJob([late], stops4, new Map(), failedAt, nowP + 9 * 60000) === null && P.pathJob([late], stops4, new Map(), failedAt, nowP + 10 * 60000) !== null,
    'trias paths: …but ten minutes later, not twelve hours');

  // ---- what the app needs to draw from this feed: the drive plan, and the card of a tapped vehicle ----
  // A -> B is 813 m, B -> C 1816 m. Half a minute out of A: the plan runs A, B, C
  const plan = P.drivePlan(jr, P.whereAt(jr, at('20:00:30')), table4);
  ok(plan.st.length === 3 && plan.st[0].d === 0 && near(plan.st[1].d, 813, 3) && near(plan.st[2].d, 813 + 1816, 8) && near(plan.sp, 813 / 4, 2) &&
    plan.st[0].p === '210000' && plan.st[1].a === '210200' && plan.st[1].p === '210200' && plan.st[2].a === '210600',
    'trias plan: last stop, next stop and the one after, with metres along the path and clock times');
  ok(plan.seg.length === 4 && plan.seg[0].join() === '47070000,15440000' && plan.seg[3].join() === '47080000,15460000' && near(plan.seg[1][0], 47077300, 2),
    'trias plan: the two street paths joined, in microdegrees, the shared stop once');
  // …and the client's own motion model, given that plan, puts the vehicle where the poller does
  {
    const ctx = vm.createContext({ Math, String });
    vm.runInContext('let __now = 0; const secNow = () => __now;\n' + ['hafasSec', 'relSec2', 'easeSS', 'modelTargetD'].map(n => lift(script, n)).join('\n') +
      '\nthis.at = (s, m) => { __now = s; return modelTargetD(m); };', ctx);
    const H = 21 * 3600;
    ok(near(ctx.at(H + 60, plan), 813 / 2, 3) && near(ctx.at(H + 120 + 120, plan), 813 + 1816 / 2, 6) && near(ctx.at(H + 400, plan), 813 + 1816, 8),
      'trias plan: the client\'s clock model follows it from stop to stop');
  }
  const lastLeg = P.drivePlan(jr, P.whereAt(jr, at('20:04:00')), table4);
  ok(lastLeg.st.length === 2 && lastLeg.seg.length === 3 && near(lastLeg.sp, 908, 4) && P.drivePlan(jr, P.whereAt(jr, at('20:04:00')), new Map()) === null &&
    P.drivePlan(jr, P.whereAt(jr, at('20:00:30')), new Map([['at:46:1:0:1>at:46:4:0:1', table4.get('at:46:1:0:1>at:46:4:0:1')]])).st.length === 2,
    'trias plan: it ends where the run or the known paths end; no path ahead, no plan');
  ok(fd.seg && fd.st.length === 2 && fd.sp === lastLeg.sp && fd.up.join() === '1,,' && v.up.join() === '0,212130,212330,' && JSON.stringify(fd).indexOf('undefined') < 0,
    'trias feed: carries the plan, and the live times of the next stops for the card');
  // the card: every stop and the route line, in the shape of the answer the client already reads
  const enc2 = P.encodePoly([[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]);
  ok(enc2 === enc && D.decodePath(P.encodePoly([[47.07, 15.44], [47.0773, 15.44], [47.08, 15.46]])).map(q => q.lat + ',' + q.lng).join(' ') === '47.07,15.44 47.0773,15.44 47.08,15.46',
    'trias card: the route line is encoded the way the client decodes it');
  const det = P.runDetails(jr, stops4, table4), line = D.decodePath(det.common.polyL[0].crdEncYX);
  ok(det.journey.stopL.length === 3 && det.common.locL.map(l => l.name).join('') === 'ABC' && det.journey.stopL[1].locX === 1 && det.journey.stopL[1].aTimeS === '210200' &&
    det.journey.stopL[0].aTimeS === undefined && det.journey.stopL[0].dTimeS === '210000' && !/TimeR/.test(JSON.stringify(det)),
    'trias card: all stops with their timetable times, no live times (those change, the file should not)');
  ok(line.length === 4 && near(line[0].lat, 47.07) && near(line[1].lat, 47.0773) && near(line[2].lng, 15.44) && near(line[3].lng, 15.46),
    'trias card: the route line follows the street paths');
  const bare = D.decodePath(P.runDetails(jr, stops4, new Map()).common.polyL[0].crdEncYX);
  ok(bare.length === 3 && near(bare[1].lng, 15.4403) && P.runDetails(jr, new Map(), new Map()).common.polyL.length === 0,
    'trias card: without paths the line runs straight from stop to stop; without coordinates there is none');
  ok(P.runId('j1|2026-11-30') === 'j1-2026-11-30' && P.runId('stv:33004::R:j26:12|2026-12-02') === 'stv-33004-R-j26-12-2026-12-02' && /^[A-Za-z0-9-]+$/.test(P.runId('../a b?c#')),
    'trias card: a journey\'s file name is made of letters, digits and dashes only');
}

// ---- one line picked: fades the others only while it is on the screen, gone after a restart ----
{
  const store = { bm_line: '61' }, calls = [];
  const ctx = vm.createContext({ String, URLSearchParams, innerWidth: 400, innerHeight: 800, map: { project: ([x, y]) => ({ x, y }) }, location: { search: '' },
    localStorage: { getItem: k => k in store ? store[k] : null, removeItem: k => { delete store[k]; } }, calls });
  vm.runInContext('let lineFocus = null; const vehicles = new Map(); const setLineFocus = l => { calls.push(l); };\n' +
    ['normLine', 'lineInView', 'restoreLineFocus'].map(n => lift(script, n)).join('\n') +
    '\nthis.out = (focus, lines) => { lineFocus = focus; vehicles.clear(); lines.forEach(([l, x], i) => vehicles.set(i, { line: l, marker: { getPosition: () => ({ lng: x, lat: 300 }) } })); return lineInView(); };' +
    '\nthis.start = s => { location.search = s; calls.length = 0; restoreLineFocus(); return calls.slice(); };', ctx);
  ok(ctx.out('61', [['17', 9], ['39', 9]]) === false && ctx.out('17', [['17', 9], ['39', 9]]) === true && ctx.out('17', [['17', 460], ['39', 9]]) === false && ctx.out(null, [['17', 9]]) === false,
    'line view: the others fade only while a vehicle of the line is on the screen');
  ok(ctx.start('').length === 0 && !('bm_line' in store), 'line view: a line from an earlier visit is not brought back');
  ok(ctx.start('?line=5').join() === '5', 'line view: a ?line= link still opens with its line');
}

{
  const ctx = vm.createContext({ Math, Set, innerWidth: 400, innerHeight: 800, map: { project: ([x, y]) => ({ x, y }) } });
  vm.runInContext('let tripFade = null, drawn = 0; const updateOcclusion = () => { drawn++; };\n' + ['setTripFade', 'tripInView'].map(n => lift(script, n)).join('\n') +
    '\nthis.T = { setTripFade, tripInView, get: () => tripFade, drawn: () => drawn };', ctx);
  const { T } = ctx, route = x0 => Array.from({ length: 500 }, (_, i) => ({ lng: x0 + i / 10, lat: 300 }));
  T.setTripFade(['5', '63'], route(10));
  ok(T.tripInView() && T.get().lines.has('63') && !T.get().lines.has('1') && T.get().pts.length <= 63 && T.drawn() === 1, 'chosen trip: its lines stay bright while its route is on the screen');
  T.setTripFade(['5'], route(500)); const away = T.tripInView();
  T.setTripFade([], []);
  ok(!away && !T.tripInView() && T.get() === null, 'chosen trip: nothing fades when the route is out of the picture or the trip is closed');
}

// ---- the tilt stays: two fingers on the map must not flatten it ----
ok(/new maplibregl\.Map\(\{[\s\S]{0,1200}touchPitch: false/.test(script), 'map: no two-finger tilt, so the view cannot be flattened by accident');

// ---- light and dark: the button must not cut the app off from the phone's setting for good ----
later.push((async () => {
  const ctx = vm.createContext({});
  vm.runInContext('let phone = "light", pref = "auto"; const window = { matchMedia: () => ({ matches: phone === "dark" }) };\n' +
    'const themePref = () => pref, setThemePref = v => { pref = v; }, isDark = () => pref === "auto" ? phone === "dark" : pref === "dark";\n' +
    lift(script, 'flipTheme') + '\nthis.press = async p => { if (p) phone = p; await flipTheme(); return pref; };' +
    '\nthis.native = p => { window.BIM_NATIVE = { phoneLook: async () => p }; };', ctx);
  ok(await ctx.press() === 'dark' && await ctx.press() === 'auto', 'look: pressed twice, the app follows the phone again');
  ok(await ctx.press('dark') === 'light' && await ctx.press() === 'auto', 'look: the same on a dark phone');
  ctx.native('light');                             // the page sees dark, the iPhone is light
  ok(await ctx.press('dark') === 'auto', 'look: in the iPhone app the phone itself is asked');
})());

pushTests().catch(e => ok(false, 'push tests threw: ' + e.message)).then(() => Promise.all(later)).then(() => {
  console.log((failed ? 'FAILED ' : 'ok ') + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
});
