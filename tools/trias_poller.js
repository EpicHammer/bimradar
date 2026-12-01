#!/usr/bin/env node
/* BimRadar TRIAS poller — a trial that runs BESIDE feed_poller.js.

The Verkehrsverbund Steiermark offers a free, official TRIAS interface
(VDV 431) that may be used commercially. It has no vehicle positions, but a
StopEventRequest returns every journey through a stop with its whole stop
list and live times to the second. This poller asks some twenty hub stops in
turn (for departures, and where lines end for arrivals too), keeps the
journeys it learns, and works out BY CLOCK where each vehicle is between its
last and its next stop.

It writes /api/trias.json in the same shape as /api/vehicles.json (a HAFAS
JourneyGeoPos answer), so the client could ingest it unchanged. Nothing reads
that file yet: once a minute the poller compares its positions with the
current feed and appends one line to a log, and

    node tools/trias_poller.js --report

sums that log up per hour. The switch is decided on those numbers.

Positions are estimates: a straight line between the two stops, at stop
(not platform) coordinates. Street geometry comes later.

The access URL is given out on four conditions; two of them matter here:
it must not be published or passed on, so it is read from the environment
(TRIAS_URL, on the server from /etc/bimradar/trias.env) and never logged or
committed; and the Verbund's name and brands must not be used.

    TRIAS_URL=… BM_TRIAS_OUT=./trias.json node tools/trias_poller.js --once

runs one round and prints the comparison with the live feed.

Zero npm dependencies — global fetch + node:fs only (Node >= 18). */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const TRIAS_URL = process.env.TRIAS_URL || '';
const OUT = process.env.BM_TRIAS_OUT || '/var/apps/eliashammer/bimradar/api/trias.json';
const FEED = process.env.BM_OUT || '/var/apps/eliashammer/bimradar/api/vehicles.json';   // a path or an http(s) URL
const LOG = process.env.BM_TRIAS_LOG || '/var/apps/_trias/compare.jsonl';
// Graz + surroundings; the same box as feed_poller.js
const RECT = { minLon: 15.30, maxLon: 15.60, minLat: 46.98, maxLat: 47.15 };
const REQ_GAP_S = 4;            // one request every 4 s: 15 a minute, a round of the hubs in about two minutes
const IDLE_GAP_S = 15;          // …and every 15 s while nothing is on the road (night)
const WRITE_S = 5;              // the file is recomputed from the clock, no request needed
const BACK_MIN = 35;            // ask for departures from this long ago: vehicles that already passed the hub
const ARR_BACK_MIN = 10;        // …and for arrivals from this long ago: a late vehicle is still on its way
// Minutes an answer should reach ahead, [at least, at most]. Departures: a
// quarter of an hour. Arrivals: whatever ends here within the hour is on the road now.
const AHEAD_DEP = [8, 25];
const AHEAD_ARR = [45, 70];
const STALE_S = 150;            // no answer for this long: stop writing, the file's "t" then shows it
const EVICT_MIN = 45;           // forget a journey no hub has reported for this long (it stays until it ends)
const STOPS_RADIUS_M = 30000;   // well past RECT: a vehicle leaving the box is placed towards a stop outside it
const STOPS_REFRESH_H = 24;
// Stops that between them see every line in the box, as [name, what to ask].
// 'd' asks for departures: every run through the stop, both directions. A run
// that ENDS at a stop does not depart there, so where lines end 'a' asks for
// arrivals as well. Names as TRIAS has them (stops in Graz carry no "Graz "
// prefix); resolved to ids at start, so the list survives id changes. The
// log's "miss" shows the lines that are still not seen.
const HUBS = [
  ['Jakominiplatz', 'da'], ['Hauptbahnhof', 'da'], ['Don Bosco Bahnhof', 'd'], ['Puntigam Bahnhof', 'da'], ['Andritz', 'da'],
  ['Geidorfplatz', 'd'], ['Griesplatz/tim', 'd'], ['LKH Med Uni/Klinikum Nord', 'd'], ['Liebenau Murpark', 'da'],
  ['Zentralfriedhof', 'd'], ['Ostbahnhof', 'd'], ['Wetzelsdorf', 'd'],
  // regional buses end at these two
  ['Andreas-Hofer-Platz', 'da'], ['Österreichische Gesundheitskasse', 'a'],
  // lines that pass none of the above: 82, 60, 68/69, 48, and the Mariatrost branch
  ['St.Leonhard/Klinikum Mitte', 'da'], ['Krenngasse', 'da'], ['St.Peter', 'da'], ['Gösting', 'da'], ['Mariagrün', 'd']
];

// ---- XML, just enough of it ----
function xmlTag(s, t) {          // inner text of the first <t>…</t>, or null
  const a = s.indexOf('<' + t + '>');
  if (a < 0) return null;
  const b = s.indexOf('</' + t + '>', a);
  return b < 0 ? null : s.slice(a + t.length + 2, b);
}
function xmlAll(s, t) {          // inner text of every <t>…</t>
  const out = [], open = '<' + t + '>', close = '</' + t + '>';
  for (let a = s.indexOf(open); a >= 0; a = s.indexOf(open, a + 1)) {
    const b = s.indexOf(close, a);
    if (b < 0) break;
    out.push(s.slice(a + open.length, b));
    a = b;
  }
  return out;
}
function xmlText(s) {            // <Text>…</Text> of a name element, entities decoded
  if (s == null) return null;
  const t = xmlTag(s, 'Text');
  return (t == null ? s : t).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n)).replace(/&amp;/g, '&').trim();
}
function xmlPlain(xml) { return xml.replace(/<(\/?)trias:/g, '<$1'); }

function parseCall(c) {
  const a = xmlTag(c, 'ServiceArrival') || '', d = xmlTag(c, 'ServiceDeparture') || '';
  const ms = s => { const v = s ? Date.parse(s) : NaN; return isNaN(v) ? null : v; };
  return { ref: xmlTag(c, 'StopPointRef') || '', name: xmlText(xmlTag(c, 'StopPointName')) || '',
    at: ms(xmlTag(a, 'TimetabledTime')), ae: ms(xmlTag(a, 'EstimatedTime')),
    dt: ms(xmlTag(d, 'TimetabledTime')), de: ms(xmlTag(d, 'EstimatedTime')) };
}
/** StopEventResponse -> journeys: every stop of the run in order, times in epoch ms
 *  (at/dt timetabled arrival/departure, ae/de estimated; null when not given). */
function parseStopEvents(xml) {
  const out = [];
  for (const e of xmlAll(xmlPlain(xml), 'StopEventResult')) {
    const svc = xmlTag(e, 'Service') || '', jref = xmlTag(svc, 'JourneyRef');
    if (!jref) continue;
    const calls = xmlAll(e, 'PreviousCall').map(parseCall);
    const here = calls.length, tc = xmlTag(e, 'ThisCall');
    if (tc) calls.push(parseCall(tc));
    for (const c of xmlAll(e, 'OnwardCall')) calls.push(parseCall(c));
    if (calls.length < 2) continue;
    const day = xmlTag(svc, 'OperatingDayRef') || '';
    out.push({ key: jref + '|' + day, day, line: xmlText(xmlTag(svc, 'PublishedLineName')) || '?',
      mode: xmlText(xmlTag(xmlTag(svc, 'Mode') || '', 'Name')) || '', dest: xmlText(xmlTag(svc, 'DestinationText')) || '',
      cancelled: xmlTag(svc, 'Cancelled') === 'true', here: tc ? here : -1, calls });
  }
  return out;
}
/** LocationInformationResponse -> Map(stop id -> { name, town, lat, lng }) */
function parseStops(xml) {
  const m = new Map();
  for (const l of xmlAll(xmlPlain(xml), 'LocationResult')) {
    const ref = xmlTag(l, 'StopPointRef'), lat = +xmlTag(l, 'Latitude'), lng = +xmlTag(l, 'Longitude');
    if (ref && lat && lng) m.set(stopKey(ref), { name: xmlText(xmlTag(l, 'StopPointName')) || '', town: xmlText(xmlTag(l, 'LocationName')) || '', lat, lng });
  }
  return m;
}
// a call names its platform (at:46:3047:0:15); coordinates are per stop (at:46:3047)
function stopKey(ref) { return String(ref).split(':').slice(0, 3).join(':'); }

// ---- where a vehicle is ----
/** Where journey j is at time t (epoch ms), from the best times known: live, else timetable.
 *  -> { state: 'not started' | 'at stop' | 'moving' | 'finished', i: index of the stop it is at
 *  or left last, frac: 0..1 of the way to stop i + 1, live: whether a live time was used } */
function whereAt(j, t) {
  const c = j.calls;
  const arr = k => k.ae != null ? k.ae : k.at != null ? k.at : k.de != null ? k.de : k.dt;
  const dep = k => k.de != null ? k.de : k.dt != null ? k.dt : k.ae != null ? k.ae : k.at;
  if (t < dep(c[0])) return { state: 'not started' };
  if (t >= arr(c[c.length - 1])) return { state: 'finished' };
  for (let i = c.length - 2; i >= 0; i--) {          // from the back: the latest stop already left
    if (t < arr(c[i])) continue;
    if (t < dep(c[i])) return { state: 'at stop', i, frac: 0, live: c[i].ae != null || c[i].de != null };
    const a = dep(c[i]), b = arr(c[i + 1]);
    return { state: 'moving', i, frac: b > a ? Math.min(1, (t - a) / (b - a)) : 1, live: c[i].de != null || c[i + 1].ae != null };
  }
  return { state: 'at stop', i: 0, frac: 0, live: false };
}
function bearing(a, b) {         // degrees clockwise from north
  const kx = Math.cos(a.lat * Math.PI / 180);
  return (Math.atan2((b.lng - a.lng) * kx, b.lat - a.lat) * 180 / Math.PI + 360) % 360;
}
function metres(a, b) {
  const kx = 111320 * Math.cos(a.lat * Math.PI / 180);
  return Math.hypot((b.lng - a.lng) * kx, (b.lat - a.lat) * 111320);
}
/** The point for whereAt()'s answer w: on the straight line between the two
 *  stops. null when a stop's coordinates are unknown (outside the stop list). */
function placeAt(j, w, stops) {
  const a = stops.get(stopKey(j.calls[w.i].ref)), nx = j.calls[w.i + 1], b = nx ? stops.get(stopKey(nx.ref)) : null;
  if (!a) return null;
  if (w.state === 'at stop') return { lat: a.lat, lng: a.lng, head: b ? bearing(a, b) : null };
  if (!b) return null;
  return { lat: a.lat + (b.lat - a.lat) * w.frac, lng: a.lng + (b.lng - a.lng) * w.frac, head: bearing(a, b) };
}
function inRect(p) { return p.lng >= RECT.minLon && p.lng <= RECT.maxLon && p.lat >= RECT.minLat && p.lat <= RECT.maxLat; }
/** Every journey on the road at time now that can be placed: [{ j, w, p }] */
function onRoad(journeys, stops, now) {
  const out = [];
  for (const j of journeys) {
    if (j.cancelled) continue;
    const w = whereAt(j, now);
    if (w.state !== 'moving' && w.state !== 'at stop') continue;
    const p = placeAt(j, w, stops);
    if (p && inRect(p)) out.push({ j, w, p });
  }
  return out;
}

// ---- the feed file: a HAFAS JourneyGeoPos answer, as the client reads it ----
const VIENNA = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vienna', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
/** epoch ms -> HAFAS clock 'HHMMSS' in Vienna time; 'ddHHMMSS' when the time
 *  lies dd days after the operating day ('2026-11-30') */
function hafasClock(ms, day) {
  if (ms == null) return undefined;
  const p = {};
  for (const x of VIENNA.formatToParts(new Date(ms))) p[x.type] = x.value;
  const s = p.hour + p.minute + p.second, date = p.year + '-' + p.month + '-' + p.day;
  if (!day || date === day) return s;
  const dd = Math.round((Date.parse(date) - Date.parse(day)) / 86400000);
  return dd > 0 ? String(dd).padStart(2, '0') + s : s;
}
function toFeed(journeys, stops, now) {
  const locL = [], locIx = new Map(), prodL = [], prodIx = new Map(), jnyL = [];
  const loc = name => { if (!locIx.has(name)) { locIx.set(name, locL.length); locL.push({ name }); } return locIx.get(name); };
  for (const { j, w, p } of onRoad(journeys, stops, now)) {
    const pk = j.line + '|' + j.mode, c = j.calls, last = c.length - 1;
    if (!prodIx.has(pk)) {
      prodIx.set(pk, prodL.length);
      prodL.push({ name: (j.mode + ' ' + j.line).trim(), nameS: j.line, prodCtx: { line: j.line, catOutL: j.mode } });
    }
    const stop = k => ({ locX: loc(c[k].name), aTimeS: hafasClock(c[k].at, j.day), aTimeR: hafasClock(c[k].ae, j.day),
      dTimeS: hafasClock(c[k].dt, j.day), dTimeR: hafasClock(c[k].de, j.day) });
    // stopL as the radar has it: [origin, previous, next, destination]
    const o = { jid: 'trias|' + j.key, prodX: prodIx.get(pk), dirTxt: j.dest || c[last].name,
      pos: { x: Math.round(p.lng * 1e6), y: Math.round(p.lat * 1e6) },
      stopL: [stop(0), stop(w.i), stop(Math.min(last, w.i + 1)), stop(last)], rt: w.live };
    // HAFAS's heading: 32 sectors, counterclockwise from east
    if (p.head != null) o.dirGeo = Math.round(((90 - p.head + 360) % 360) / 11.25) % 32;
    jnyL.push(o);
  }
  return { common: { locL, prodL }, jnyL };
}

// ---- comparison with the current feed ----
// The two sources spell some stops differently ("Hart b.Graz Bahnhof" / "Hart
// bei Graz", "Seiersberg Endstation (Schleife)" / "Seiersberg", "…viertel" /
// "…vt."); the same rule is applied to both sides, so it only has to be consistent.
function normStop(s) {
  return String(s || '').toLowerCase().replace(/^graz\s+/, '').replace(/\(.*?\)/g, '').replace(/ß/g, 'ss').replace(/\bb\./g, 'bei ')
    .replace(/viertel/g, 'vt').replace(/[^a-z0-9äöü]/g, '').replace(/(.)(bahnhof|endstation)$/, '$1');
}
// trains carry their name behind the number here ("IR 572 InterRegio"), not in the current feed
function normLineName(s) {
  return String(s || '').trim().toUpperCase().replace(/^(BUS|TRAM)\s+/, '').replace(/^([A-Z]{2,4} \d+)\s.*$/, '$1');
}
/** One log line: how far this poller's vehicles are from the same vehicles in
 *  the current feed. A vehicle is paired by identity, never by nearness (that
 *  would hide large errors): same line, and exactly one journey here that calls
 *  at the feed's next stop at the same timetabled minute — when both
 *  directions meet at a stop in the same minute, the one that comes from the
 *  feed's previous stop. */
function compareFeeds(feed, journeys, stops, now) {
  const res = feed.res || {}, prodL = (res.common || {}).prodL || [], locL = (res.common || {}).locL || [];
  const mine = onRoad(journeys, stops, now), dist = [], miss = {};
  let n = 0, same = 0;
  for (const v of res.jnyL || []) {
    const st = v.stopL || [];
    if (!v.pos || st.length < 3) continue;
    n++;
    const prod = prodL[v.prodX] || {}, ctx = prod.prodCtx || {};
    const line = normLineName(ctx.line && ctx.line.toLowerCase() !== 'xxx' ? ctx.line : (prod.nameS || prod.name));
    const nx = st[st.length - 2], name = normStop((locL[nx.locX] || {}).name), hhmm = String(nx.aTimeS || nx.dTimeS || '').slice(-6, -2);
    const callAt = o => o.j.calls.findIndex(c => normStop(c.name) === name && String(hafasClock(c.at != null ? c.at : c.dt) || '').slice(0, 4) === hhmm);
    let hit = mine.filter(o => normLineName(o.j.line) === line && callAt(o) >= 0);
    if (hit.length > 1) {
      const prev = normStop((locL[st[st.length - 3].locX] || {}).name);
      hit = hit.filter(o => o.j.calls.slice(0, callAt(o)).some(c => normStop(c.name) === prev));
    }
    if (hit.length !== 1) { miss[line] = (miss[line] || 0) + 1; continue; }
    const o = hit[0], next = o.j.calls[o.w.i + 1];
    dist.push(metres(o.p, { lat: v.pos.y / 1e6, lng: v.pos.x / 1e6 }));
    if (next && normStop(next.name) === name) same++;
  }
  dist.sort((a, b) => a - b);
  const q = f => dist.length ? Math.round(dist[Math.min(dist.length - 1, Math.floor(dist.length * f))]) : null;
  return { feed: n, trias: mine.length, live: mine.filter(o => o.w.live).length, paired: dist.length, same,
    d50: q(0.5), d90: q(0.9), max: q(1), miss };
}
/** Per-hour summary of the comparison log. */
function report(file) {
  const rows = new Map();
  for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    let r; try { r = JSON.parse(l); } catch (e) { continue; }
    const p = {};
    for (const x of VIENNA.formatToParts(new Date(r.t))) p[x.type] = x.value;
    const k = p.month + '-' + p.day + ' ' + p.hour + 'h';
    if (!rows.has(k)) rows.set(k, []);
    rows.get(k).push(r);
  }
  const med = a => { const s = a.filter(x => x != null).sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };
  const pad = (v, n) => String(v == null ? '-' : v).padStart(n);
  console.log('hour       samples   feed  trias  paired  same seg  live   d50 m  d90 m  max m');
  for (const [k, rs] of rows) {
    // same section: over the whole hour, not a median — it swings within every minute (see main)
    const sum = k => rs.reduce((a, r) => a + (r[k] || 0), 0);
    const paired = med(rs.map(r => r.paired)), sameP = sum('paired') ? Math.round(100 * sum('same') / sum('paired')) : null;
    const liveP = med(rs.map(r => r.trias ? Math.round(100 * r.live / r.trias) : null));
    console.log(k.padEnd(10), pad(rs.length, 7), pad(med(rs.map(r => r.feed)), 6), pad(med(rs.map(r => r.trias)), 6), pad(paired, 7),
      pad(sameP == null ? null : sameP + '%', 9), pad(liveP == null ? null : liveP + '%', 5),
      pad(med(rs.map(r => r.d50)), 7), pad(med(rs.map(r => r.d90)), 6), pad(med(rs.map(r => r.max)), 6));
  }
  const miss = {};
  for (const rs of rows.values()) for (const r of rs) for (const k in r.miss || {}) miss[k] = (miss[k] || 0) + r.miss[k];
  const top = Object.entries(miss).sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => k + ':' + v).join(' ');
  console.log('\n(medians per hour; d = distance between the two feeds for the same vehicle; "same seg" depends on the\n' +
    'second of the minute a sample was taken at, so compare it only between hours sampled the same way)\nunpaired feed vehicles by line: ' + (top || 'none'));
}

// ---- requests ----
async function trias(payload, ms = 20000) {
  const body = '<?xml version="1.0" encoding="UTF-8"?><Trias version="1.2" xmlns="http://www.vdv.de/trias" xmlns:siri="http://www.siri.org.uk/siri">' +
    '<ServiceRequest><siri:RequestTimestamp>' + new Date().toISOString() + '</siri:RequestTimestamp><siri:RequestorRef>bimradar</siri:RequestorRef>' +
    '<RequestPayload>' + payload + '</RequestPayload></ServiceRequest></Trias>';
  // the Content-Type is mandatory; without it the interface answers nothing useful
  const r = await fetch(TRIAS_URL, { method: 'POST', headers: { 'Content-Type': 'text/xml', Accept: 'text/xml' }, body, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error('TRIAS HTTP ' + r.status);
  return r.text();
}
/** type 'departure' or 'arrival'. Arrivals are asked without the stops after
 *  the hub: a run that ends there has none, and one that goes on is learned in
 *  full from the departures (see learn()). That halves those answers. */
function stopEventRequest(ref, fromMs, n, type = 'departure') {
  return '<StopEventRequest><Location><LocationRef><StopPointRef>' + ref + '</StopPointRef></LocationRef><DepArrTime>' + new Date(fromMs).toISOString() +
    '</DepArrTime></Location><Params><NumberOfResults>' + n + '</NumberOfResults><StopEventType>' + type + '</StopEventType>' +
    '<IncludePreviousCalls>true</IncludePreviousCalls><IncludeOnwardCalls>' + (type !== 'arrival') + '</IncludeOnwardCalls>' +
    // the default is false: timetable only
    '<IncludeRealtimeData>true</IncludeRealtimeData></Params></StopEventRequest>';
}
/** Take a journey from an answer into the table. An arrivals answer has the
 *  run only up to its hub: it must not shorten a run already known further,
 *  but its times for the stops it does have are the newer ones. */
function learn(journeys, j, now) {
  const old = journeys.get(j.key);
  j.seen = now;
  if (!old || old.calls.length <= j.calls.length) { journeys.set(j.key, j); return; }
  for (let k = 0; k < j.calls.length && stopKey(old.calls[k].ref) === stopKey(j.calls[k].ref); k++) {
    const o = old.calls[k], c = j.calls[k];        // an arrival at the hub comes without its departure: keep that
    old.calls[k] = { ref: c.ref, name: c.name, at: c.at != null ? c.at : o.at, ae: c.ae != null ? c.ae : o.ae,
      dt: c.dt != null ? c.dt : o.dt, de: c.de != null ? c.de : o.de };
  }
  old.seen = now; old.cancelled = j.cancelled;
}
async function loadStops() {
  const lon = (RECT.minLon + RECT.maxLon) / 2, lat = (RECT.minLat + RECT.maxLat) / 2;
  return parseStops(await trias('<LocationInformationRequest><InitialInput><GeoRestriction><Circle><Center><Longitude>' + lon + '</Longitude><Latitude>' + lat +
    '</Latitude></Center><Radius>' + STOPS_RADIUS_M + '</Radius></Circle></GeoRestriction></InitialInput>' +
    '<Restrictions><Type>stop</Type><NumberOfResults>8000</NumberOfResults></Restrictions></LocationInformationRequest>', 40000));
}
/** HUBS -> the round of requests: one entry per stop and kind of question. */
function resolveHubs(stops) {
  const hubs = [];
  for (const [name, ask] of HUBS) {
    const hit = [...stops].find(([, s]) => s.town === 'Graz' && s.name.replace(/^Graz /, '') === name);
    if (!hit) { console.error('hubs: no stop named ' + name); continue; }
    if (ask.includes('d')) hubs.push({ name, ref: hit[0], type: 'departure', n: 110 });
    if (ask.includes('a')) hubs.push({ name, ref: hit[0], type: 'arrival', n: 110 });
  }
  return hubs;
}
/** How many results to ask a hub for next time: the answer should reach
 *  between ahead[0] and ahead[1] minutes ahead — further only costs megabytes. */
function nextCount(n, lastHereMs, now, ahead = AHEAD_DEP) {
  if (lastHereMs == null) return n;
  if (lastHereMs < now + ahead[0] * 60000) return Math.min(260, n + 25);
  if (lastHereMs > now + ahead[1] * 60000) return Math.max(30, n - 15);
  return n;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function readFeed() {
  if (/^https?:/.test(FEED)) return (await fetch(FEED, { signal: AbortSignal.timeout(10000) })).json();
  return JSON.parse(fs.readFileSync(FEED, 'utf8'));
}
function writeAtomic(file, text) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);      // readers never see a half-written file
}

async function main(once) {
  if (!TRIAS_URL) { console.error('TRIAS_URL is not set (the access URL is not in the repo)'); process.exit(78); }
  const journeys = new Map();    // key -> journey (+ seen: epoch ms of the last report)
  let stops = new Map(), hubs = [], stopsAt = 0, lastOk = 0, fails = 0, reqs = 0, tookMs = 0, chars = 0, logWarned = false;

  const write = () => {
    const now = Date.now();
    if (now - lastOk > STALE_S * 1000) return;       // keep the old "t": the file shows it has gone stale
    try { writeAtomic(OUT, JSON.stringify({ t: now, src: 'trias', rect: RECT, res: toFeed([...journeys.values()], stops, now) })); }
    catch (e) { console.error('write failed: ' + e.message); }
  };
  const compare = async () => {
    try {
      const feed = await readFeed(), now = Date.now();
      if (!feed || !feed.res || now - feed.t > 30000 || now - lastOk > STALE_S * 1000) return null;
      const row = { t: now, ...compareFeeds(feed, [...journeys.values()], stops, now) };
      try { fs.mkdirSync(path.dirname(LOG), { recursive: true }); fs.appendFileSync(LOG, JSON.stringify(row) + '\n'); }
      catch (e) { if (!logWarned) { logWarned = true; console.error('cannot write ' + LOG + ': ' + e.message); } }
      return row;
    } catch (e) { return null; }
  };
  if (!once) {
    setInterval(write, WRITE_S * 1000);
    // 61 s, not 60: the current feed moves its vehicles on to the next stop in
    // one-minute steps, so "same section" swings between 40 and 85 % with the
    // second of the minute. A drifting second gives every hour all of them.
    setInterval(compare, 61000);
    setInterval(() => {
      console.log('journeys ' + journeys.size + ', on the road ' + onRoad([...journeys.values()], stops, Date.now()).length +
        ', requests ' + reqs + ' (avg ' + (reqs ? Math.round(tookMs / reqs) : 0) + ' ms, ' + (chars / 1e6).toFixed(1) + ' MB), failed ' + fails);
      reqs = 0; tookMs = 0; chars = 0; fails = 0;
    }, 600000);
  }

  for (let i = 0, streak = 0; ; i++) {
    const t0 = Date.now();
    if (!stops.size || t0 - stopsAt > STOPS_REFRESH_H * 3600000) {
      try {
        const s = await loadStops(), h = resolveHubs(s);
        if (s.size && h.length) { stops = s; hubs = h; stopsAt = Date.now(); console.log('stops ' + s.size + ', hubs ' + h.length); }
      } catch (e) { console.error('stops failed: ' + e.message); }
      if (!stops.size) { if (once) process.exit(1); await sleep(30000); continue; }
    }
    const hub = hubs[i % hubs.length];
    try {
      const arr = hub.type === 'arrival';
      const xml = await trias(stopEventRequest(hub.ref, t0 - (arr ? ARR_BACK_MIN : BACK_MIN) * 60000, hub.n, hub.type));
      const now = Date.now(), js = parseStopEvents(xml);
      reqs++; tookMs += now - t0; chars += xml.length;
      let lastHere = null;
      for (const j of js) {
        const h = j.calls[j.here], th = h && (h.dt != null ? h.dt : h.at);
        if (th != null && (lastHere == null || th > lastHere)) lastHere = th;
        learn(journeys, j, now);
      }
      hub.n = nextCount(hub.n, js.length >= hub.n ? lastHere : null, now, arr ? AHEAD_ARR : AHEAD_DEP);
      if (js.length) { lastOk = now; streak = 0; }
    } catch (e) {
      fails++; streak++;
      if (streak === 1 || streak % 20 === 0) console.error('request failed (' + hub.name + ', ' + hub.type + '): ' + e.message);
    }
    const now = Date.now();
    for (const [k, j] of journeys) {
      const end = j.calls[j.calls.length - 1], endT = end.ae != null ? end.ae : end.at != null ? end.at : end.dt;
      if (now - j.seen > EVICT_MIN * 60000 || (endT != null && now > endT + 120000)) journeys.delete(k);
    }
    if (once && i === hubs.length - 1) {
      write();
      const row = await compare();
      console.log('journeys ' + journeys.size + ', written ' + OUT + '\n' + JSON.stringify(row));
      return;
    }
    const busy = onRoad([...journeys.values()], stops, now).length > 0 || i < hubs.length;
    // back off while the interface is failing: 4, 8, 16 … 60 s
    const gap = streak ? Math.min(60, REQ_GAP_S * 2 ** Math.min(streak, 5)) : once ? 1 : busy ? REQ_GAP_S : IDLE_GAP_S;
    await sleep(Math.max(500, gap * 1000 - (Date.now() - t0)));
  }
}

if (require.main === module) {
  const a = process.argv.slice(2);
  if (a[0] === '--report') report(a[1] || LOG);
  else main(a[0] === '--once').catch(e => { console.error(e && e.stack ? e.stack : e); process.exit(1); });
}
