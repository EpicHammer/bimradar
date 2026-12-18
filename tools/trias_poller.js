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
JourneyGeoPos answer, with the same drive plan "seg"/"st"/"sp" per vehicle),
so the client ingests it unchanged. The app reads that file only when its
test switch is on ("New data source (test)", in the settings). For the card of
a tapped vehicle it also writes /api/run/<id>.json per vehicle on the road:
every stop of the run and its route line, shaped like a HAFAS JourneyDetails
answer.

With the switch on, the app's departure boards come from here as well. They
cannot be files: any stop may be asked for. So the poller listens on a local
port (BM_TRIAS_PORT, 9093) and nginx hands /api/dep/ to it; a request for
/api/dep/<stop id>.json is one StopEventRequest for that stop, answered in the
shape of a HAFAS StationBoard and kept for 20 s. The stop ids are the
interface's own ("at:46:3047"); the app finds them inside its HAFAS stop ids.
Trip searches come the same way: the app posts its question to /api/trip, the
poller asks one TripRequest and answers in the shape of a HAFAS TripSearch,
with the track of every ride. Both are rationed, so the app cannot multiply
the load on the interface. The reminder service (push_server.js) asks here
too, for a watched run's live departure: /watch/<stop id>.json?t=<when>, a
path only this machine can reach.

The stops themselves are a file: /api/stops.json, every stop within 40 km of
Graz with its place, position and whether trams or trains call there. The
poller loads that list once a day anyway (to place vehicles) and writes it
out; with the switch on the app draws its stop badges from it and searches
it, without asking anyone per pan or per key. Some stops in the list have no
line at all; nothing in the list says so, only the answer to a departure board
does. Such a stop is remembered (in a file) and left out the next time the
list is written.

Once a minute the poller compares its positions with the current feed and
appends one line to a log, and

    node tools/trias_poller.js --report

sums that log up per hour. The switch is decided on those numbers.

Positions are estimates. Where the street path between two stops is known the
vehicle is placed along it, else on the straight line between the stops. The
paths come from the same interface: a TripRequest restricted to the vehicle's
line returns the track of the whole run, which is cut at its stops and kept
per pair of platforms (in a file, so a restart does not ask again). While
paths are missing, every fourth request fetches one.

Which stops to ask is a list in this file (HUBS), and the poller adds to it
by itself: a run it sees for the first time when it has been on the map for
minutes was missing from the map until then, and a stop where that keeps
happening is asked as well from then on (kept in a file). Its log says how
many runs it first saw late, which is the measure of what the map lacks.

The journeys known are kept in a file too, once a minute and when the service
is stopped. A round of the stops takes minutes and only finds runs that pass
one of them about now, so a restart without it would leave the map thin.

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
const http = require('node:http');

const TRIAS_URL = process.env.TRIAS_URL || '';
const OUT = process.env.BM_TRIAS_OUT || '/var/apps/eliashammer/bimradar/api/trias.json';
const FEED = process.env.BM_OUT || '/var/apps/eliashammer/bimradar/api/vehicles.json';   // a path or an http(s) URL
const LOG = process.env.BM_TRIAS_LOG || '/var/apps/_trias/compare.jsonl';
const PATHS = process.env.BM_TRIAS_PATHS || '/var/apps/_trias/paths.json';
const KEPT = process.env.BM_TRIAS_KEPT || '/var/apps/_trias/journeys.json';
const RUNS = process.env.BM_TRIAS_RUNS || path.join(path.dirname(OUT), 'run');
const STOPS_OUT = process.env.BM_TRIAS_STOPS || path.join(path.dirname(OUT), 'stops.json');
const AUTO = process.env.BM_TRIAS_AUTO || '/var/apps/_trias/hubs.json';
const UNSERVED = process.env.BM_TRIAS_UNSERVED || '/var/apps/_trias/unserved.json';
// Street paths. While a run on the road has a stretch without one, every
// PATH_EVERY-th request asks for it instead of a hub; a run whose path could
// not be had is asked again after PATH_RETRY_H hours. A stop further than
// PATH_OFF_M metres from the track it is said to lie on is not trusted.
const PATH_EVERY = 4;
const PATH_RETRY_H = 12;
const PATH_OFF_M = 150;
// Graz + surroundings; the same box as feed_poller.js
const RECT = { minLon: 15.30, maxLon: 15.60, minLat: 46.98, maxLat: 47.15 };
const REQ_GAP_S = 4;            // one request every 4 s: 15 a minute, a round of the hubs in about two minutes
const IDLE_GAP_S = 15;          // …and every 15 s while nothing is on the road (night)
const WRITE_S = 5;              // the file is recomputed from the clock, no request needed
const RUN_S = 15;               // the per-vehicle files are looked over this often; one is written only when it changed
const API_PORT = process.env.BM_TRIAS_PORT === undefined ? 9093 : +process.env.BM_TRIAS_PORT;   // departure boards on request; 0 = none
const BOARD_TTL_S = 20;         // one stop is asked for at most this often, however many people look at it
const BOARD_PER_MIN = 20;       // …and all stops together at most this often: the app cannot multiply the load on the interface
// Departures are asked for from BOARD_BACK_MIN ago (a late run is still to
// come) and the app gets the next BOARD_MAX that have not left. The busiest
// stop has about four departures a minute in rush hour, so the number asked
// for has to reach past the minutes asked back: 30 from ten minutes ago were
// all gone by the time they arrived.
const BOARD_N = 50;
const BOARD_MAX = 12;
const BOARD_BACK_MIN = 5;
// The reminder service (push_server.js) asks for the departures of a stop
// around the time a watched run is due there, at most this often altogether,
// from this long before that time, and this many: enough to reach the run at
// the busiest stop (about four departures a minute).
const WATCH_PER_MIN = 10;
const WATCH_BACK_MIN = 2;
const WATCH_N = 40;
const TRIP_PER_MIN = 10;        // trip searches a minute, all users together: each is one request, and a large answer
const TRIP_TTL_S = 30;          // the same question again within this time gets the same answer
// connections asked for (the first is often one that has just left), how many the app gets, and changes at most
const TRIP_N = 6;
const TRIP_MAX = 5;
const TRIP_CHANGES = 3;
const BACK_MIN = 35;           // ask for departures from this long ago: vehicles that already passed the hub
const ARR_BACK_MIN = 10;        // …and for arrivals from this long ago: a late vehicle is still on its way
// Minutes an answer should reach ahead, [at least, at most]. Departures: a
// quarter of an hour. Arrivals: whatever ends here within the hour is on the road now.
const AHEAD_DEP = [8, 25];
const AHEAD_ARR = [45, 70];
// A stop marked 'r' in HUBS is asked in every third round only, so its answers have to reach further ahead.
const RARE_EVERY = 3;
const AHEAD_RARE = [45, 70];
// A stop asked in every round is asked for whole runs (every stop of each: megabytes) in every
// SHORT_EVERY-th of its turns only, and for its own stop alone in between (see refresh()): the
// stops of a run stay the same, what changes is how late it is. 1 = whole runs every time.
// A run first seen in a short answer waits for the next long one, so the answers of these
// stops reach SHORT_AHEAD_MIN further ahead.
const SHORT_EVERY = 3;
const SHORT_AHEAD_MIN = 8;
const STALE_S = 150;            // no answer for this long: stop writing, the file's "t" then shows it
// forget a journey no hub has reported for this long, unless it is on its way: that one stays until it ends
const EVICT_MIN = 45;
// …and leave out runs that start later than this: a small stop's answer reaches hours ahead
const START_MAX_MIN = 90;
// A run first seen more than LATE_MIN after it came onto the map was missing from it for that long.
// A stop where AUTO_RUNS such runs a day came on is asked as well from then on, like an 'r' stop;
// at most AUTO_MAX of them. Nothing is counted in the first CALM_MIN after a start, a failed
// request or a quiet night: runs are seen late then whatever is asked.
const LATE_MIN = 3;
const AUTO_RUNS = 4;
const AUTO_MAX = 20;
const CALM_MIN = 15;
const STOPS_RADIUS_M = 40000;   // well past RECT: a vehicle leaving the box is placed towards a stop outside it; also how far the app's stop search reaches
const STOPS_REFRESH_H = 24;
// a stop no line serves is left out of the app's list this long, then listed again: it may have got one
const UNSERVED_DAYS = 30;
// Stops that between them see every line in the box, as [name, what to ask].
// 'd' asks for departures: every run through the stop, both directions. A run
// that ENDS at a stop does not depart there, so where lines end 'a' asks for
// arrivals as well. Arrivals alone only where runs end: an arrival tells the
// stops up to this one, so a run passing through would end here for the map
// unless another stop reports the rest. Names as TRIAS has them (stops in Graz carry no "Graz "
// prefix); resolved to ids at start, so the list survives id changes. A third
// entry names the town of a stop outside Graz. 'r' marks a stop asked less
// often (RARE_EVERY): short lines with few runs, there for one line or two,
// and stops where lines start or end. A run is only known once a stop it
// passes has been asked, and a busy stop is asked a few minutes ahead: a line
// that starts away from all of them would drive its first minutes unseen. Its
// end stop, asked an hour ahead, knows the run before it starts. A stop may be
// listed twice, once of each kind.
// The log's "miss" shows the lines that are still not seen. What the list
// lacks the poller adds by itself (see lateFrom).
const HUBS = [
  ['Jakominiplatz', 'da'], ['Hauptbahnhof', 'da'], ['Don Bosco Bahnhof', 'd'], ['Puntigam Bahnhof', 'da'], ['Andritz', 'da'],
  ['Griesplatz/tim', 'd'], ['Liebenau Murpark', 'da'], ['Ostbahnhof', 'd'], ['Wetzelsdorf', 'd'],
  // regional buses end at these two
  ['Andreas-Hofer-Platz', 'a'], ['Österreichische Gesundheitskasse', 'a'],
  // lines that pass none of the above: 82, 60, 68/69, 48, and the Mariatrost branch
  // (Teichhof: the E1 bus passes it both ways, Mariagrün only on its way out)
  ['St.Leonhard/Klinikum Mitte', 'da'], ['Krenngasse', 'da'], ['St.Peter', 'da'], ['Gösting', 'da'], ['Teichhof', 'd'],
  // 660, 451 and 452 go round the city, the 451 from this station and back to it
  ['Bahnhof', 'd', 'Raaba'],
  // the shuttle inside the hospital grounds, the funicular
  ['Versorgungszentrum/LKH', 'dr'], ['Schloßbergbahn Bergstation', 'dar'],
  // 81, in short pieces between these two schools, Hilmteich and Andritz
  ['Volksschule Mariagrün', 'dar'], ['Lernvilla Mariagrün', 'dar'],
  // local runs north of the city: 110, 111, 125, 130 / 121 / 241 / 260
  ['Bahnhof', 'dr', 'Gratwein-Gratkorn'], ['Hauptplatz', 'dr', 'Judendorf (Gratwein-Straßengel)'],
  ['Abzw Rinnegg', 'dar', 'Weinitzen'], ['Busbahnhof', 'dar', 'Faßlberg'],
  // 72 and 75 turn at this roundabout; 710, 712, 714 and others meet west of the city
  ['Kreisverkehr', 'dar', 'Raaba'], ['Busbahnhof', 'dar', 'Hitzendorf (Stmk)'],
  // where city lines start or end away from the stops above: 63, 66 / 62 / late runs of many lines
  ['Schulzentrum St.Peter', 'dr'], ['WKO–WIFI/tim', 'dr'], ['Don Bosco Bahnhof', 'ar'],
  // Worked out from the timetable of a whole day: where runs came onto the map before any stop
  // above had reported them. 511, 514, 515 / 62, 1 / 451, 452 / 421, 425, 68 / 717, 711
  ['Wagersfeldstraße', 'dr', 'Wagersbach'], ['Auster Sport- und Wellnessbad', 'dr'], ['Bahnhof', 'ar', 'Raaba'],
  ['Lustbühel', 'dar'], ['Feichtinger', 'dr', 'Attendorfberg'],
  // 110, 120, 125, 130 / 420, 421 / 541, 551 / 67, 671 / 665 / 512 / 720, 740
  ['Hauptplatz', 'dr', 'Gratwein'], ['Kirchweg', 'dr', 'Hönigtal'], ['Ort', 'dr', 'Prosdorf'], ['Trattenweg', 'dr'],
  ['Endstation', 'dr', 'Seiersberg'], ['Schulzentrum', 'ar', 'Hausmannstätten'], ['Ort', 'dr', 'Lieboch'],
  // trams and buses that start at the depot or in the west of the city
  ['Alte Poststraße', 'dar'], ['Grottenhofstraße', 'dr'],
  // 665 / 121, 718 / 440, 441, 420 / 32, 62 / 710, 714
  ['Erlenweg', 'dr', 'Gedersberg'], ['Hochschlossweg', 'dr', 'Plankenwarth'], ['Busbahnhof', 'ar', 'Nestelbach bei Graz'],
  ['Bad Straßgang', 'dr'], ['Fürndörflersiedlung', 'dr', 'Hitzendorf (Stmk)']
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
// A piece cut out of an answer keeps the whole answer alive for as long as it
// lives (the engine does not copy substrings), and answers are megabytes. So
// every string that is kept after parsing is copied out first.
function own(s) { return s == null ? s : JSON.parse(JSON.stringify(s)); }

function parseCall(c) {
  const a = xmlTag(c, 'ServiceArrival') || '', d = xmlTag(c, 'ServiceDeparture') || '';
  const ms = s => { const v = s ? Date.parse(s) : NaN; return isNaN(v) ? null : v; };
  return { ref: own(xmlTag(c, 'StopPointRef') || ''), name: own(xmlText(xmlTag(c, 'StopPointName')) || ''),
    at: ms(xmlTag(a, 'TimetabledTime')), ae: ms(xmlTag(a, 'EstimatedTime')),
    dt: ms(xmlTag(d, 'TimetabledTime')), de: ms(xmlTag(d, 'EstimatedTime')) };
}
/** StopEventResponse -> journeys: every stop of the run in order, times in epoch ms
 *  (at/dt timetabled arrival/departure, ae/de estimated; null when not given). */
function parseStopEvents(xml, short = false) {
  const out = [];
  for (const e of xmlAll(xmlPlain(xml), 'StopEventResult')) {
    const svc = xmlTag(e, 'Service') || '', jref = xmlTag(svc, 'JourneyRef');
    if (!jref) continue;
    const calls = xmlAll(e, 'PreviousCall').map(parseCall);
    const here = calls.length, tc = xmlTag(e, 'ThisCall');
    if (tc) calls.push(parseCall(tc));
    for (const c of xmlAll(e, 'OnwardCall')) calls.push(parseCall(c));
    if (calls.length < (short ? 1 : 2)) continue;       // a short answer has the asked stop alone
    const day = own(xmlTag(svc, 'OperatingDayRef') || '');
    out.push({ key: own(jref + '|' + day), day, line: own(xmlText(xmlTag(svc, 'PublishedLineName')) || '?'),
      lineRef: own(xmlTag(svc, 'LineRef') || ''), dirRef: own(xmlTag(svc, 'DirectionRef') || ''),
      mode: own(xmlText(xmlTag(xmlTag(svc, 'Mode') || '', 'Name')) || ''), dest: own(xmlText(xmlTag(svc, 'DestinationText')) || ''),
      cancelled: xmlTag(svc, 'Cancelled') === 'true', here: tc ? here : -1, calls });
  }
  return out;
}
/** LocationInformationResponse -> Map(stop id -> { name, town, lat, lng, tram, rail }) */
function parseStops(xml) {
  const m = new Map();
  for (const l of xmlAll(xmlPlain(xml), 'LocationResult')) {
    const ref = xmlTag(l, 'StopPointRef'), lat = +xmlTag(l, 'Latitude'), lng = +xmlTag(l, 'Longitude');
    if (ref && lat && lng) m.set(own(stopKey(ref)), { name: own(xmlText(xmlTag(l, 'StopPointName')) || ''), town: own(xmlText(xmlTag(l, 'LocationName')) || ''), lat, lng,
      tram: l.indexOf('<PtMode>tram</PtMode>') >= 0, rail: l.indexOf('<PtMode>rail</PtMode>') >= 0 });
  }
  return m;
}
// a call names its platform (at:46:3047:0:15); coordinates are per stop (at:46:3047)
function stopKey(ref) { return String(ref).split(':').slice(0, 3).join(':'); }

// ---- where a vehicle is ----
// the best time known for a stop: live, else timetable
function arrOf(k) { return k.ae != null ? k.ae : k.at != null ? k.at : k.de != null ? k.de : k.dt; }
function depOf(k) { return k.de != null ? k.de : k.dt != null ? k.dt : k.ae != null ? k.ae : k.at; }
/** Where journey j is at time t (epoch ms), from the best times known: live, else timetable.
 *  -> { state: 'not started' | 'at stop' | 'moving' | 'finished', i: index of the stop it is at
 *  or left last, frac: 0..1 of the way to stop i + 1, live: whether a live time was used } */
function whereAt(j, t) {
  const c = j.calls, arr = arrOf, dep = depOf;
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
/** The point for whereAt()'s answer w: along the street path between the two
 *  stops when paths (see below) has it, else on the straight line between
 *  them. null when a stop's coordinates are unknown (outside the stop list). */
function placeAt(j, w, stops, paths) {
  const c = j.calls;
  if (paths) {
    const fwd = c[w.i + 1] ? paths.get(c[w.i].ref + '>' + c[w.i + 1].ref) : null;
    if (fwd) return pointAt(fwd, w.state === 'at stop' ? 0 : w.frac);
    // standing at a stop with no path ahead (the end of the run): where the path into it ends
    const back = w.state === 'at stop' && w.i > 0 ? paths.get(c[w.i - 1].ref + '>' + c[w.i].ref) : null;
    if (back) return pointAt(back, 1);
  }
  const a = stops.get(stopKey(j.calls[w.i].ref)), nx = j.calls[w.i + 1], b = nx ? stops.get(stopKey(nx.ref)) : null;
  if (!a) return null;
  if (w.state === 'at stop') return { lat: a.lat, lng: a.lng, head: b ? bearing(a, b) : null };
  if (!b) return null;
  return { lat: a.lat + (b.lat - a.lat) * w.frac, lng: a.lng + (b.lng - a.lng) * w.frac, head: bearing(a, b) };
}
function inRect(p) { return p.lng >= RECT.minLon && p.lng <= RECT.maxLon && p.lat >= RECT.minLat && p.lat <= RECT.maxLat; }
/** Every journey on the road at time now that can be placed: [{ j, w, p }] */
function onRoad(journeys, stops, now, paths) {
  const out = [];
  for (const j of journeys) {
    if (j.cancelled) continue;
    const w = whereAt(j, now);
    if (w.state !== 'moving' && w.state !== 'at stop') continue;
    const p = placeAt(j, w, stops, paths);
    if (p && inRect(p)) out.push({ j, w, p });
  }
  return out;
}

// ---- street paths: a polyline [[lat, lng], …] per pair of platforms, key 'refA>refB' ----
function cumOf(pts) {            // metres along the polyline at each of its points
  const cum = [0];
  for (let k = 1; k < pts.length; k++) cum.push(cum[k - 1] + metres({ lat: pts[k - 1][0], lng: pts[k - 1][1] }, { lat: pts[k][0], lng: pts[k][1] }));
  return cum;
}
function mkPath(pts) { return { pts, cum: cumOf(pts) }; }
/** The point of a polyline nearest to p ([lat, lng]), looking only between the
 *  route distances lo and hi: { d: metres along, off: metres away }, or null. */
function nearestOn(pts, cum, p, lo, hi) {
  const ky = 111320, kx = 111320 * Math.cos(p[0] * Math.PI / 180);
  let best = null;
  for (let i = 0; i + 1 < pts.length; i++) {
    if (cum[i + 1] < lo || cum[i] > hi) continue;
    const a = pts[i], b = pts[i + 1], len = cum[i + 1] - cum[i];
    const px = (p[1] - a[1]) * kx, py = (p[0] - a[0]) * ky, bx = (b[1] - a[1]) * kx, by = (b[0] - a[0]) * ky, L2 = bx * bx + by * by;
    const t0 = len ? Math.max(0, (lo - cum[i]) / len) : 0, t1 = len ? Math.min(1, (hi - cum[i]) / len) : 1;
    const t = Math.min(t1, Math.max(t0, L2 ? (px * bx + py * by) / L2 : 0));
    const off = Math.hypot(px - t * bx, py - t * by);
    if (!best || off < best.off) best = { d: cum[i] + t * len, off };
  }
  return best;
}
/** The part of a polyline between the route distances a and b, ends interpolated. */
function slicePath(pts, cum, a, b) {
  const at = d => {
    let i = 1;
    while (i < cum.length - 1 && cum[i] < d) i++;
    const len = cum[i] - cum[i - 1], t = len ? Math.max(0, Math.min(1, (d - cum[i - 1]) / len)) : 0;
    return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t];
  };
  const out = [at(a)];
  for (let i = 0; i < pts.length; i++) if (cum[i] > a && cum[i] < b) out.push(pts[i]);
  out.push(at(b));
  return out;
}
/** Douglas-Peucker: drop points that lie within tol metres of the line through their neighbours. */
function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = pts.map((p, i) => i === 0 || i === pts.length - 1), todo = [[0, pts.length - 1]];
  while (todo.length) {
    const [a, b] = todo.pop(), ky = 111320, kx = 111320 * Math.cos(pts[a][0] * Math.PI / 180);
    const bx = (pts[b][1] - pts[a][1]) * kx, by = (pts[b][0] - pts[a][0]) * ky, L2 = bx * bx + by * by;
    let worst = 0, at = -1;
    for (let i = a + 1; i < b; i++) {
      const px = (pts[i][1] - pts[a][1]) * kx, py = (pts[i][0] - pts[a][0]) * ky;
      const t = L2 ? Math.max(0, Math.min(1, (px * bx + py * by) / L2)) : 0, d = Math.hypot(px - t * bx, py - t * by);
      if (d > worst) { worst = d; at = i; }
    }
    if (worst > tol) { keep[at] = true; todo.push([a, at], [at, b]); }
  }
  return pts.filter((p, i) => keep[i]);
}
/** A leg's track cut at its stops: [['refA>refB', [[lat, lng], …]], …]. The track
 *  runs from the first stop to the last; each stop between is put at the nearest
 *  point of the track AFTER the stop before it and not too far on (a run that
 *  loops or comes back along a street passes near a stop more than once). Stop
 *  coordinates are per stop, not per platform, so "near" is generous; a stop
 *  that is not near, or has no coordinates, leaves its two stretches out. */
function splitLeg(leg, stops) {
  const pts = leg.pts, refs = leg.refs, out = [];
  if (pts.length < 2 || refs.length < 2) return out;
  const cum = cumOf(pts), total = cum[cum.length - 1], at = [0], first = stops.get(stopKey(refs[0]));
  if (first && metres(first, { lat: pts[0][0], lng: pts[0][1] }) > 400) return out;      // not this run's track
  let last = 0, reach = 0, prev = first;
  for (let k = 1; k < refs.length - 1; k++) {
    const s = stops.get(stopKey(refs[k]));
    reach = s && prev ? reach + 3 * metres(prev, s) + 400 : Infinity;
    prev = s;
    const n = s ? nearestOn(pts, cum, [s.lat, s.lng], last, Math.min(total, last + reach)) : null;
    if (!n || n.off > PATH_OFF_M) { at.push(null); continue; }
    at.push(n.d); last = n.d; reach = 0;
  }
  at.push(total);
  for (let k = 0; k + 1 < refs.length; k++) {
    if (at[k] == null || at[k + 1] == null || at[k + 1] - at[k] < 1) continue;
    out.push([refs[k] + '>' + refs[k + 1], simplify(slicePath(pts, cum, at[k], at[k + 1]), 2).map(p => [+p[0].toFixed(5), +p[1].toFixed(5)])]);
  }
  return out;
}
/** The point frac (0..1) of the way along a path, and the heading there. */
function pointAt(path, frac) {
  const pts = path.pts, cum = path.cum, d = Math.max(0, Math.min(1, frac)) * cum[cum.length - 1];
  let i = 1;
  while (i < cum.length - 1 && cum[i] < d) i++;
  const len = cum[i] - cum[i - 1], t = len ? (d - cum[i - 1]) / len : 0, a = pts[i - 1], b = pts[i];
  let h = i;                     // the heading of this stretch, or of the next one that has a length
  while (h < cum.length - 1 && cum[h] === cum[h - 1]) h++;
  return { lat: a[0] + (b[0] - a[0]) * t, lng: a[1] + (b[1] - a[1]) * t, road: true,
    head: cum[h] > cum[h - 1] ? bearing({ lat: pts[h - 1][0], lng: pts[h - 1][1] }, { lat: pts[h][0], lng: pts[h][1] }) : null };
}
/** What to note in "tried" for a run whose path request failed outright (a
 *  timeout, the network): due again in ten minutes, not in PATH_RETRY_H hours. */
function retrySoon(now) { return now - PATH_RETRY_H * 3600000 + 600000; }
/** The next run on the road with a stretch that has no street path yet:
 *  { j, a, b, key } — the trip from its call a to its call b is to be asked
 *  for. Only stretches between stops with coordinates count (the box and 30 km
 *  around it); a run asked for within the last PATH_RETRY_H hours is skipped. */
function pathJob(journeys, stops, paths, tried, now) {
  for (const j of journeys) {
    if (j.cancelled) continue;
    const w = whereAt(j, now);
    if (w.state !== 'moving' && w.state !== 'at stop') continue;
    const c = j.calls, has = c.map(x => stops.has(stopKey(x.ref))), a = has.indexOf(true), b = has.lastIndexOf(true);
    if (a < 0 || b <= a) continue;
    let gap = false;
    for (let k = a; k < b && !gap; k++) gap = has[k] && has[k + 1] && !paths.has(c[k].ref + '>' + c[k + 1].ref);
    if (!gap) continue;
    const key = j.lineRef + '|' + j.dirRef + '|' + c[a].ref + '|' + c[b].ref, whole = key + '|whole';
    const due = k => now - (tried.get(k) || 0) >= PATH_RETRY_H * 3600000;
    if (due(key)) return { j, a, b, key };
    // main() notes it under "whole" when the planner had no trip between those
    // two stops: in town an inbound regional bus only lets people off, so
    // nobody can board at a. From the run's first stop to its last there is one.
    if (tried.has(whole) && due(whole)) return { j, a: 0, b: c.length - 1, key: whole };
  }
  return null;
}

// ---- the feed file: a HAFAS JourneyGeoPos answer, as the client reads it ----
const VIENNA = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vienna', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
/** epoch ms -> HAFAS clock 'HHMMSS' in Vienna time; 'ddHHMMSS' when the time
 *  lies dd days after the operating day ('2026-11-30') */
function hafasClock(ms, day) {
  if (ms == null) return undefined;
  const t = ms + viennaOffset(ms), s = Math.floor(t / 1000) % 86400;
  const two = n => (n < 10 ? '0' : '') + n;
  const clock = two(Math.floor(s / 3600)) + two(Math.floor(s / 60) % 60) + two(s % 60);
  if (!day) return clock;
  const dd = Math.floor(t / 86400000) - Math.round(Date.parse(day) / 86400000);
  return dd > 0 ? two(dd) + clock : clock;
}
// Vienna's offset from UTC in ms, per hour of the epoch (summer time changes on
// the hour). Asked of Intl once an hour, not for each of the thousands of
// clock strings a minute: that alone was most of the poller's garbage.
const VIENNA_OFF = new Map();
function viennaOffset(ms) {
  const h = Math.floor(ms / 3600000);
  let off = VIENNA_OFF.get(h);
  if (off === undefined) {
    const p = {};
    for (const x of VIENNA.formatToParts(new Date(ms))) p[x.type] = x.value;
    off = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
    if (VIENNA_OFF.size > 500) VIENNA_OFF.clear();
    VIENNA_OFF.set(h, off);
  }
  return off;
}
/** The drive plan the client animates by, as feed_poller.js ships it: seg = the
 *  street path from the stop the vehicle is at or left last to the stop after
 *  next ([[lat, lng] in microdegrees]), st = the stops on it ({ d: metres along
 *  seg, a / p: arrival / departure as a HAFAS clock, live when known }), sp =
 *  where the vehicle is now, metres along seg. null without a path to the next stop. */
function drivePlan(j, w, paths) {
  const c = j.calls, seg = [], st = [];
  let d = 0, first = 0;
  for (let k = w.i; k < c.length && k <= w.i + 2; k++) {
    if (k > w.i) {
      const p = paths.get(c[k - 1].ref + '>' + c[k].ref);
      if (!p) break;
      for (let n = seg.length ? 1 : 0; n < p.pts.length; n++) seg.push([Math.round(p.pts[n][0] * 1e6), Math.round(p.pts[n][1] * 1e6)]);
      d += p.cum[p.cum.length - 1];
      if (k === w.i + 1) first = d;
    }
    st.push({ d: Math.round(d), a: hafasClock(arrOf(c[k]), j.day), p: hafasClock(depOf(c[k]), j.day) });
  }
  return st.length < 2 ? null : { seg, st, sp: Math.round((w.state === 'at stop' ? 0 : w.frac) * first) };
}
/** A journey's name in the feed ('trias|' + this) and of its file in /api/run/ */
function runId(key) { return String(key).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, ''); }
/** A Google polyline (5 decimals): how HAFAS ships a route and the client decodes it */
function encodePoly(pts) {
  const enc = v => {
    v = v < 0 ? ~(v << 1) : v << 1;
    let s = '';
    while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; }
    return s + String.fromCharCode(v + 63);
  };
  let out = '', pa = 0, pb = 0;
  for (const p of pts) {
    const a = Math.round(p[0] * 1e5), b = Math.round(p[1] * 1e5);
    out += enc(a - pa) + enc(b - pb); pa = a; pb = b;
  }
  return out;
}
/** What the card of a tapped vehicle needs and the feed does not carry: every
 *  stop of the run with its timetable times, and the route line (street paths
 *  where known, straight between two stops where not), shaped like a HAFAS
 *  JourneyDetails answer. Live times are left out on purpose: the feed has
 *  them ("up"), and the file then only changes when the run itself does. */
function runDetails(j, stops, paths) {
  const c = j.calls, locL = [], stopL = [], pts = [];
  const add = p => { const q = pts[pts.length - 1]; if (!q || q[0] !== p[0] || q[1] !== p[1]) pts.push(p); };
  c.forEach((k, n) => {
    locL.push({ name: k.name });
    stopL.push({ locX: n, aTimeS: hafasClock(k.at, j.day), dTimeS: hafasClock(k.dt, j.day) });
    if (!n) return;
    const p = paths.get(c[n - 1].ref + '>' + k.ref);
    if (p) for (const q of p.pts) add(q);
    else for (const s of [stops.get(stopKey(c[n - 1].ref)), stops.get(stopKey(k.ref))]) if (s) add([s.lat, s.lng]);
  });
  return { common: { locL, polyL: pts.length >= 2 ? [{ crdEncYX: encodePoly(pts) }] : [] }, journey: { stopL } };
}
function toFeed(journeys, stops, now, paths) {
  const locL = [], locIx = new Map(), prodL = [], prodIx = new Map(), jnyL = [];
  const loc = name => { if (!locIx.has(name)) { locIx.set(name, locL.length); locL.push({ name }); } return locIx.get(name); };
  for (const { j, w, p } of onRoad(journeys, stops, now, paths)) {
    const pk = j.line + '|' + j.mode, c = j.calls, last = c.length - 1;
    if (!prodIx.has(pk)) {
      prodIx.set(pk, prodL.length);
      prodL.push({ name: (j.mode + ' ' + j.line).trim(), nameS: j.line, prodCtx: { line: j.line, catOutL: j.mode } });
    }
    const stop = k => ({ locX: loc(c[k].name), aTimeS: hafasClock(c[k].at, j.day), aTimeR: hafasClock(c[k].ae, j.day),
      dTimeS: hafasClock(c[k].dt, j.day), dTimeR: hafasClock(c[k].de, j.day) });
    // stopL as the radar has it: [origin, previous, next, destination]
    const o = { jid: 'trias|' + runId(j.key), prodX: prodIx.get(pk), dirTxt: j.dest || c[last].name,
      pos: { x: Math.round(p.lng * 1e6), y: Math.round(p.lat * 1e6) },
      stopL: [stop(0), stop(w.i), stop(Math.min(last, w.i + 1)), stop(last)], rt: w.live };
    // HAFAS's heading: 32 sectors, counterclockwise from east
    if (p.head != null) o.dirGeo = Math.round(((90 - p.head + 360) % 360) / 11.25) % 32;
    const plan = paths ? drivePlan(j, w, paths) : null;
    if (plan) Object.assign(o, plan);
    // live times from the stop it is at or left last on, for the card: [index of that stop, clock | null, …]
    o.up = [w.i];
    for (let k = w.i; k <= last && k < w.i + 7; k++) o.up.push(hafasClock(c[k].ae != null ? c[k].ae : c[k].de, j.day) || null);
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
function compareFeeds(feed, journeys, stops, now, paths) {
  const res = feed.res || {}, prodL = (res.common || {}).prodL || [], locL = (res.common || {}).locL || [];
  const mine = onRoad(journeys, stops, now, paths), dist = [], miss = {};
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
  return { feed: n, trias: mine.length, live: mine.filter(o => o.w.live).length, road: mine.filter(o => o.p.road).length, paired: dist.length, same,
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
  console.log('hour       samples   feed  trias  paired  same seg  live  on path   d50 m  d90 m  max m');
  for (const [k, rs] of rows) {
    // same section: over the whole hour, not a median — it swings within every minute (see main)
    const sum = k => rs.reduce((a, r) => a + (r[k] || 0), 0);
    const paired = med(rs.map(r => r.paired)), sameP = sum('paired') ? Math.round(100 * sum('same') / sum('paired')) : null;
    const liveP = med(rs.map(r => r.trias ? Math.round(100 * r.live / r.trias) : null));
    const roadP = med(rs.map(r => r.trias && r.road != null ? Math.round(100 * r.road / r.trias) : null));
    console.log(k.padEnd(10), pad(rs.length, 7), pad(med(rs.map(r => r.feed)), 6), pad(med(rs.map(r => r.trias)), 6), pad(paired, 7),
      pad(sameP == null ? null : sameP + '%', 9), pad(liveP == null ? null : liveP + '%', 5), pad(roadP == null ? null : roadP + '%', 8),
      pad(med(rs.map(r => r.d50)), 7), pad(med(rs.map(r => r.d90)), 6), pad(med(rs.map(r => r.max)), 6));
  }
  const miss = {};
  for (const rs of rows.values()) for (const r of rs) for (const k in r.miss || {}) miss[k] = (miss[k] || 0) + r.miss[k];
  const top = Object.entries(miss).sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => k + ':' + v).join(' ');
  console.log('\n(medians per hour; d = distance between the two feeds for the same vehicle; on path = placed along a\n' +
    'street path instead of a straight line between two stops; "same seg" depends on the\n' +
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
 *  full from the departures (see learn()). That halves those answers.
 *  short: the asked stop alone, none of the run's other stops (see refresh()). */
function stopEventRequest(ref, fromMs, n, type = 'departure', short = false) {
  return '<StopEventRequest><Location><LocationRef><StopPointRef>' + ref + '</StopPointRef></LocationRef><DepArrTime>' + new Date(fromMs).toISOString() +
    '</DepArrTime></Location><Params><NumberOfResults>' + n + '</NumberOfResults><StopEventType>' + type + '</StopEventType>' +
    '<IncludePreviousCalls>' + !short + '</IncludePreviousCalls><IncludeOnwardCalls>' + (!short && type !== 'arrival') + '</IncludeOnwardCalls>' +
    // the default is false: timetable only
    '<IncludeRealtimeData>true</IncludeRealtimeData></Params></StopEventRequest>';
}
// ---- departure boards, asked for by the app (see serveApi in main) ----
/** The stop a board is asked for, from the request path "/api/dep/at:46:3047.json";
 *  null for anything that is not exactly a stop id (it goes into a request). */
function boardRef(url) {
  let p; try { p = decodeURIComponent(String(url).split('?')[0]); } catch (e) { return null; }
  const m = /^\/api\/dep\/(at:\d{1,3}:\d{1,7})\.json$/.exec(p);
  return m ? m[1] : null;
}
/** What the reminder service asks, from the path "/watch/at:46:3047.json?t=<epoch ms>":
 *  the stop and the minute a run is due there; null for anything else. nginx
 *  does not hand this path on, so it can only be asked from this machine. */
function watchAsk(url, now) {
  const m = /^\/watch\/(at:\d{1,3}:\d{1,7})\.json\?t=(\d{12,14})$/.exec(String(url)), t = m ? +m[2] : NaN;
  return m && Math.abs(t - now) < 24 * 3600000 ? { ref: m[1], t: Math.floor(t / 60000) * 60000 } : null;
}
/** Departures only, without the runs' other stops: a board needs none of them, and the answer stays small. */
function boardRequest(ref, fromMs, n) {
  return '<StopEventRequest><Location><LocationRef><StopPointRef>' + ref + '</StopPointRef></LocationRef><DepArrTime>' + new Date(fromMs).toISOString() +
    '</DepArrTime></Location><Params><NumberOfResults>' + n + '</NumberOfResults><StopEventType>departure</StopEventType>' +
    '<IncludePreviousCalls>false</IncludePreviousCalls><IncludeOnwardCalls>false</IncludeOnwardCalls>' +
    '<IncludeRealtimeData>true</IncludeRealtimeData></Params></StopEventRequest>';
}
/** StopEventResponse -> one row per departure: { key, day, line, mode, dest, dt, de, cancelled } */
function parseBoard(xml) {
  const out = [];
  for (const e of xmlAll(xmlPlain(xml), 'StopEventResult')) {
    const svc = xmlTag(e, 'Service') || '', jref = xmlTag(svc, 'JourneyRef'), tc = xmlTag(e, 'ThisCall');
    if (!jref || !tc) continue;
    const c = parseCall(tc);
    if (c.dt == null && c.de == null) continue;
    const day = own(xmlTag(svc, 'OperatingDayRef') || '');
    out.push({ key: own(jref + '|' + day), day, line: own(xmlText(xmlTag(svc, 'PublishedLineName')) || '?'),
      mode: own(xmlText(xmlTag(xmlTag(svc, 'Mode') || '', 'Name')) || ''), dest: own(xmlText(xmlTag(svc, 'DestinationText')) || ''),
      dt: c.dt, de: c.de, cancelled: xmlTag(svc, 'Cancelled') === 'true' });
  }
  return out;
}
/** Does the answer say that no line serves the stop? That is another matter than
 *  a served stop with nothing to report, which must stay in the list. */
function saysUnserved(xml) {
  return xmlAll(xmlPlain(xml), 'ErrorMessage').some(e => e.indexOf('STOPEVENT_LOCATIONUNSERVED') >= 0);
}
/** Keeps the memory of unserved stops (stop id -> when it was last said) after a
 *  board: a stop joins it when the answer says so and leaves it as soon as it
 *  has departures. Only stops in the list count, as anybody may ask for any id.
 *  True when the memory changed. */
function noteUnserved(unserved, stops, ref, xml, rows, now) {
  if (rows.length) return unserved.delete(ref);
  if (!stops.has(ref) || !saysUnserved(xml)) return false;
  unserved.set(ref, now);
  return true;
}
/** Rows -> what the app's departure list reads, shaped like a HAFAS StationBoard
 *  answer: the next `max` departures in the order they leave. A run that has
 *  left is dropped (30 s of grace), and so is a cancelled one: the list has no
 *  way to show it as cancelled, and shown as running it would be wrong. The
 *  journey id is the feed's, so a row finds its vehicle on the map. */
function toBoard(rows, now, max) {
  const prodL = [], prodIx = new Map(), jnyL = [];
  const when = r => r.de != null ? r.de : r.dt;
  for (const r of rows.filter(r => !r.cancelled && when(r) >= now - 30000).sort((a, b) => when(a) - when(b)).slice(0, max)) {
    const pk = r.line + '|' + r.mode;
    if (!prodIx.has(pk)) {
      prodIx.set(pk, prodL.length);
      prodL.push({ name: (r.mode + ' ' + r.line).trim(), nameS: r.line, prodCtx: { line: r.line, catOutL: r.mode } });
    }
    const st = { dTimeS: hafasClock(r.dt != null ? r.dt : r.de, r.day) };
    if (r.de != null) st.dTimeR = hafasClock(r.de, r.day);
    jnyL.push({ jid: 'trias|' + runId(r.key), prodX: prodIx.get(pk), dirTxt: r.dest, stbStop: st });
  }
  return { common: { prodL }, jnyL };
}
/** The trip from one stop of a run to another, with the track it takes. The
 *  line filter matters: without it the planner answers with whatever line gets
 *  there first, which need not take the same streets. */
function tripRequest(from, to, whenMs, lineRef, dirRef) {
  return '<TripRequest><Origin><LocationRef><StopPointRef>' + from + '</StopPointRef></LocationRef><DepArrTime>' + new Date(whenMs).toISOString() +
    '</DepArrTime></Origin><Destination><LocationRef><StopPointRef>' + to + '</StopPointRef></LocationRef></Destination><Params>' +
    (lineRef ? '<LineFilter><Line><LineRef>' + lineRef + '</LineRef>' + (dirRef ? '<DirectionRef>' + dirRef + '</DirectionRef>' : '') + '</Line><Exclude>false</Exclude></LineFilter>' : '') +
    '<NumberOfResults>1</NumberOfResults><InterchangeLimit>0</InterchangeLimit><IncludeTrackSections>true</IncludeTrackSections>' +
    '<IncludeLegProjection>true</IncludeLegProjection><IncludeIntermediateStops>true</IncludeIntermediateStops></Params></TripRequest>';
}
/** TripResponse -> the legs ridden: [{ refs: every stop's platform in order, pts: the track [[lat, lng], …] }] */
function parseTripLegs(xml) {
  const out = [];
  for (const t of xmlAll(xmlPlain(xml), 'TimedLeg')) {
    const ref = s => own(xmlTag(s || '', 'StopPointRef'));
    const refs = [ref(xmlTag(t, 'LegBoard')), ...xmlAll(t, 'LegIntermediates').map(ref), ref(xmlTag(t, 'LegAlight'))];
    const pts = [];
    for (const sec of xmlAll(t, 'TrackSection')) for (const p of xmlAll(xmlTag(sec, 'Projection') || '', 'Position')) {
      const lat = +xmlTag(p, 'Latitude'), lng = +xmlTag(p, 'Longitude');
      if (lat && lng) pts.push([lat, lng]);
    }
    if (refs.every(Boolean) && pts.length >= 2) out.push({ refs, pts });
  }
  return out;
}
// ---- trip planning, asked for by the app (see serveApi in main) ----
/** One end of a trip as the app sends it: a stop id ("at:46:3047") or [lat, lng].
 *  null for anything else: it goes into a request. */
function tripEnd(v) {
  if (typeof v === 'string') return /^at:\d{1,3}:\d{1,7}$/.test(v) ? { ref: v } : null;
  if (!Array.isArray(v) || v.length !== 2 || typeof v[0] !== 'number' || typeof v[1] !== 'number') return null;
  const lat = Math.round(v[0] * 1e5) / 1e5, lng = Math.round(v[1] * 1e5) / 1e5;
  return lat > 45 && lat < 50 && lng > 9 && lng < 18 ? { lat, lng } : null;
}
/** The app's question, checked: { from, to, t: epoch ms to the minute, arr: t is
 *  when to arrive }. The body is JSON: {"from": …, "to": …, "t": …, "arr": true},
 *  t and arr optional (leave now). No text of the app's reaches the interface. */
function tripQuery(text, now) {
  let q; try { q = JSON.parse(text); } catch (e) { return null; }
  if (!q || typeof q !== 'object') return null;
  const from = tripEnd(q.from), to = tripEnd(q.to), t = q.t == null ? now : q.t;
  if (!from || !to || typeof t !== 'number' || !(Math.abs(t - now) < 370 * 86400000)) return null;
  return { from, to, t: Math.floor(t / 60000) * 60000, arr: q.arr === true };
}
function planRequest(q) {
  const end = (e, name) => '<LocationRef>' + (e.ref ? '<StopPointRef>' + e.ref + '</StopPointRef>'
    : '<GeoPosition><Longitude>' + e.lng + '</Longitude><Latitude>' + e.lat + '</Latitude></GeoPosition><LocationName><Text>' + name + '</Text></LocationName>') + '</LocationRef>';
  const when = '<DepArrTime>' + new Date(q.t).toISOString() + '</DepArrTime>';
  return '<TripRequest><Origin>' + end(q.from, 'Start') + (q.arr ? '' : when) + '</Origin><Destination>' + end(q.to, 'Ziel') + (q.arr ? when : '') + '</Destination><Params>' +
    '<NumberOfResults>' + TRIP_N + '</NumberOfResults><InterchangeLimit>' + TRIP_CHANGES + '</InterchangeLimit><IncludeTrackSections>true</IncludeTrackSections>' +
    '<IncludeLegProjection>true</IncludeLegProjection><IncludeIntermediateStops>false</IncludeIntermediateStops><IncludeRealtimeData>true</IncludeRealtimeData></Params></TripRequest>';
}
/** TripResponse -> trips: { legs: [ride or walk] }. A ride: { ride: true, from, to
 *  ({ ref, name }), dt/de (leaves: timetable/live), at/ae (arrives), key, day,
 *  line, mode, dest, cancelled, pts (its track) }. A walk, also the one between
 *  two platforms: { ride: false, from, to ({ ref, name, lat, lng }), dt, at, secs,
 *  stay: no walk at all, the vehicle runs on }. */
function parseTrips(xml) {
  const ms = s => { const v = s ? Date.parse(s) : NaN; return isNaN(v) ? null : v; };
  const span = s => { const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(s || ''); return m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : null; };
  const place = s => {
    const g = xmlTag(s, 'GeoPosition');
    return { ref: own(xmlTag(s, 'StopPointRef') || ''), name: own(xmlText(xmlTag(s, 'StopPointName') || xmlTag(s, 'LocationName')) || ''),
      lat: g ? +xmlTag(g, 'Latitude') : null, lng: g ? +xmlTag(g, 'Longitude') : null };
  };
  const out = [];
  for (const t of xmlAll(xmlPlain(xml), 'TripResult')) {
    const legs = [];
    for (const l of xmlAll(t, 'TripLeg')) {
      const tl = xmlTag(l, 'TimedLeg');
      if (tl) {
        const b = parseCall(xmlTag(tl, 'LegBoard') || ''), a = parseCall(xmlTag(tl, 'LegAlight') || ''), svc = xmlTag(tl, 'Service') || '';
        const day = own(xmlTag(svc, 'OperatingDayRef') || ''), pts = [];
        for (const p of xmlAll(tl, 'Position')) { const lat = +xmlTag(p, 'Latitude'), lng = +xmlTag(p, 'Longitude'); if (lat && lng) pts.push([lat, lng]); }
        legs.push({ ride: true, from: { ref: b.ref, name: b.name }, to: { ref: a.ref, name: a.name }, dt: b.dt, de: b.de, at: a.at, ae: a.ae,
          key: own((xmlTag(svc, 'JourneyRef') || '') + '|' + day), day, line: own(xmlText(xmlTag(svc, 'PublishedLineName')) || '?'),
          mode: own(xmlText(xmlTag(xmlTag(svc, 'Mode') || '', 'Name')) || ''), dest: own(xmlText(xmlTag(svc, 'DestinationText')) || ''),
          cancelled: xmlTag(svc, 'Cancelled') === 'true', pts });
        continue;
      }
      const wl = xmlTag(l, 'ContinuousLeg') || xmlTag(l, 'InterchangeLeg');
      if (wl) legs.push({ ride: false, from: place(xmlTag(wl, 'LegStart') || ''), to: place(xmlTag(wl, 'LegEnd') || ''),
        dt: ms(xmlTag(wl, 'TimeWindowStart')), at: ms(xmlTag(wl, 'TimeWindowEnd')), secs: span(xmlTag(wl, 'Duration')),
        stay: xmlTag(wl, 'InterchangeMode') === 'remainInVehicle' });
    }
    if (legs.some(l => l.ride)) out.push({ legs });      // a trip all on foot is the app's own "just walk" card
  }
  return out;
}
/** A stop's name as the app shows it: the place in front, once ("Graz Jakominiplatz") */
function stopName(s) {
  const t = (s.town || '').replace(/\s*\(.*$/, '');
  return !t || s.name === t || s.name.indexOf(t + ' ') === 0 ? s.name : t + ' ' + s.name;
}
/** Trips -> what the app's trip planner reads, shaped like a HAFAS TripSearch
 *  answer: the next TRIP_MAX connections in the order they leave. Left out: a
 *  connection that has already left (or, asked by arrival, comes too late), one
 *  with a cancelled ride, and the "walk" from one platform of a stop to another
 *  (so a change at one stop is a change, no more).
 *  An end that is a point, not a stop, has no name here ("end" says which end
 *  it is; the app knows what the user called it), a stop its id ("ref": a
 *  reminder is set for a run at a stop). The journey ids are the
 *  feed's, so the app finds the vehicle to board on its map. */
function toTrips(trips, q, stops) {
  const two = n => (n < 10 ? '0' : '') + n, hms = s => two(Math.floor(s / 3600)) + two(Math.floor(s / 60) % 60) + two(Math.floor(s % 60));
  const dep = l => l.de != null ? l.de : l.dt, arr = l => l.ae != null ? l.ae : l.at;
  const picked = [];
  for (const t of trips) {
    if (t.legs.some(l => l.ride && l.cancelled)) continue;
    const L = [];
    let stay = false;
    for (const l of t.legs) {
      // A vehicle that runs on under its line number comes as two rides with
      // "remain in the vehicle" between them: that is one ride.
      const p = L[L.length - 1], seated = stay && l.ride && p && p.ride && p.line === l.line && p.mode === l.mode;
      stay = !l.ride && l.stay;
      if (!l.ride && (l.stay || (l.from.ref && l.to.ref && stopKey(l.from.ref) === stopKey(l.to.ref)))) continue;
      if (seated) L[L.length - 1] = { ...p, to: l.to, at: l.at, ae: l.ae, dest: l.dest, pts: p.pts.concat(l.pts) };
      else L.push({ ...l });
    }
    // a walk without its own times takes them from the rides around it
    L.forEach((l, i) => {
      if (l.ride) return;
      if (l.dt == null) l.dt = i ? arr(L[i - 1]) : l.at != null && l.secs != null ? l.at - l.secs * 1000 : null;
      if (l.at == null) l.at = l.dt != null && l.secs != null ? l.dt + l.secs * 1000 : i < L.length - 1 ? dep(L[i + 1]) : null;
      if (l.secs == null && l.dt != null && l.at != null) l.secs = Math.round((l.at - l.dt) / 1000);
    });
    if (!L.length || L.some(l => l.dt == null || l.at == null)) continue;
    const start = dep(L[0]), end = arr(L[L.length - 1]);
    if (q.arr ? end > q.t + 59000 : start < q.t) continue;
    picked.push({ L, start, end });
  }
  const locL = [], locIx = new Map(), prodL = [], prodIx = new Map(), polyL = [];
  // end: 'from' / 'to' for the two ends of the trip; pt: where the ride's track
  // starts or stops, for a stop the list does not have
  const loc = (p, end, pt) => {
    const e = end && !p.ref ? q[end] : null, ref = p.ref || (e && e.ref) || '', s = ref ? stops.get(stopKey(ref)) : null;
    const point = !ref && e ? end : null, k = ref ? stopKey(ref) : point || p.lat + ',' + p.lng;
    if (locIx.has(k)) return locIx.get(k);
    const at = s || (point ? e : p.lat ? p : pt ? { lat: pt[0], lng: pt[1] } : { lat: 0, lng: 0 });
    const l = { name: s ? stopName(s) : point ? '' : p.name, crd: { x: Math.round(at.lng * 1e6), y: Math.round(at.lat * 1e6) } };
    if (point) l.end = point;
    else if (ref) l.ref = stopKey(ref);
    locIx.set(k, locL.length); locL.push(l);
    return locL.length - 1;
  };
  const outConL = picked.sort((a, b) => a.start - b.start).slice(0, TRIP_MAX).map(({ L, start, end }) => {
    const day = new Date(L[0].dt + viennaOffset(L[0].dt)).toISOString().slice(0, 10);
    const secL = L.map((l, i) => {
      const sec = { type: l.ride ? 'JNY' : 'WALK',
        dep: { locX: loc(l.from, i === 0 ? 'from' : null, l.pts && l.pts[0]), dTimeS: hafasClock(l.dt, day) },
        arr: { locX: loc(l.to, i === L.length - 1 ? 'to' : null, l.pts && l.pts[l.pts.length - 1]), aTimeS: hafasClock(l.at, day) } };
      if (!l.ride) { sec.gis = { dur: hms(l.secs || 0) }; return sec; }
      if (l.de != null) sec.dep.dTimeR = hafasClock(l.de, day);
      if (l.ae != null) sec.arr.aTimeR = hafasClock(l.ae, day);
      const pk = l.line + '|' + l.mode;
      if (!prodIx.has(pk)) {
        prodIx.set(pk, prodL.length);
        prodL.push({ name: (l.mode + ' ' + l.line).trim(), nameS: l.line, prodCtx: { line: l.line, catOutL: l.mode } });
      }
      sec.jny = { jid: 'trias|' + runId(l.key), prodX: prodIx.get(pk), dirTxt: l.dest };
      if (l.pts.length >= 2) { sec.jny.polyG = { polyXL: [polyL.length] }; polyL.push({ crdEncYX: encodePoly(simplify(l.pts, 2)) }); }
      return sec;
    });
    return { date: day.replace(/-/g, ''), dur: hms(Math.max(0, (end - start) / 1000)), chg: L.filter(l => l.ride).length - 1,
      dep: { ...secL[0].dep }, arr: { ...secL[secL.length - 1].arr }, secL };
  });
  return { common: { locL, prodL, polyL }, outConL };
}
/** Take a journey from an answer into the table. An arrivals answer has the
 *  run only up to its hub: it must not shorten a run already known further,
 *  but its times for the stops it does have are the newer ones. And no answer
 *  has every time of every stop: the hub's own stop comes without its arrival
 *  in a departures answer, without its departure in an arrivals one. A time an
 *  answer lacks is kept from before, whichever of the two is the longer. */
function learn(journeys, j, now) {
  const old = journeys.get(j.key);
  j.seen = j.asOf = now;
  if (!old) { journeys.set(j.key, j); return; }
  const keep = j.calls.length >= old.calls.length ? j : old, n = Math.min(j.calls.length, old.calls.length);
  for (let k = 0; k < n && stopKey(old.calls[k].ref) === stopKey(j.calls[k].ref); k++) {
    const o = old.calls[k], c = j.calls[k];
    keep.calls[k] = { ref: c.ref, name: c.name, at: c.at != null ? c.at : o.at, ae: c.ae != null ? c.ae : o.ae,
      dt: c.dt != null ? c.dt : o.dt, de: c.de != null ? c.de : o.de };
  }
  if (keep === j) journeys.set(j.key, j);
  else { old.seen = old.asOf = now; old.cancelled = j.cancelled; }
}
/** A short answer has one stop of each run, the asked one, with the time expected there now.
 *  The run's stops and the time expected at each are known from a long answer; what the short
 *  one adds is by how much the asked stop's time has moved since. Every stop the vehicle has
 *  not passed yet moves by as much, so what the long answer knew about each stop (a run makes
 *  up time at some and loses it at others) stays. A stop behind the vehicle tells how it left
 *  there, which moves nothing when something newer is known (asOf: the moment the run's times
 *  are from). false: the run, or this stop of it, is not known. */
function refresh(journeys, e, now) {
  const j = journeys.get(e.key), c = e.calls[0];
  const k = j ? j.calls.findIndex(o => stopKey(o.ref) === stopKey(c.ref) && (c.dt != null ? o.dt === c.dt : o.at === c.at)) : -1;
  if (k < 0) return false;
  const o = j.calls[k], dep = c.de != null && c.dt != null;
  j.seen = now; j.cancelled = e.cancelled;
  if (!dep && (c.ae == null || c.at == null)) return true;        // no live time for this run
  const there = dep ? c.de : c.ae, by = there - (dep ? (o.de != null ? o.de : o.dt) : (o.ae != null ? o.ae : o.at));
  const fresh = !(j.asOf != null && Math.min(now, there) < j.asOf);
  if (fresh) {
    j.asOf = Math.min(now, there);
    j.calls.forEach((x, i) => {
      if (i === k || (i < k && there <= now)) return;              // the asked stop: below; before it: left behind
      // before the asked stop only what the vehicle still has ahead, by the times so far or by the new ones
      const a = x.at != null ? (x.ae != null ? x.ae : x.at) : null, d = x.dt != null ? (x.de != null ? x.de : x.dt) : null;
      if (a != null && (i > k || a > now || a + by > now)) x.ae = a + by;
      if (d != null && (i > k || d > now || d + by > now)) x.de = d + by;
    });
  }
  // the asked stop itself: what the answer says, and its other time moved along
  if (c.ae != null) o.ae = c.ae; else if (fresh && o.at != null) o.ae = (o.ae != null ? o.ae : o.at) + by;
  if (c.de != null) o.de = c.de; else if (fresh && o.dt != null) o.de = (o.de != null ? o.de : o.dt) + by;
  return true;
}
async function loadStops() {
  const lon = (RECT.minLon + RECT.maxLon) / 2, lat = (RECT.minLat + RECT.maxLat) / 2;
  // the interface measures the radius on the web map's scale, where a metre is shorter the further north: 40000 reached 27 km here
  const radius = Math.round(STOPS_RADIUS_M / Math.cos(lat * Math.PI / 180));
  return parseStops(await trias('<LocationInformationRequest><InitialInput><GeoRestriction><Circle><Center><Longitude>' + lon + '</Longitude><Latitude>' + lat +
    '</Latitude></Center><Radius>' + radius + '</Radius></Circle></GeoRestriction></InitialInput>' +
    '<Restrictions><Type>stop</Type><NumberOfResults>8000</NumberOfResults><IncludePtModes>true</IncludePtModes></Restrictions></LocationInformationRequest>', 40000));
}
/** The stop a run on its way is at or heads for that is not in the stop list —
 *  an express bus or a train whose next stop is far away cannot be placed
 *  without it. A stop id, or null; far: the stops looked up this way before
 *  (they are in stops too, but do not count as near: one would lead to the
 *  next, all the way to Vienna); tried: stop id -> when it was last asked for. */
function farStop(journeys, stops, far, tried, now) {
  for (const j of journeys) {
    if (j.cancelled) continue;
    const w = whereAt(j, now);
    if (w.state !== 'moving' && w.state !== 'at stop') continue;
    const near = [w.i, w.i + 1].map(k => j.calls[k] && stopKey(j.calls[k].ref)).filter(Boolean);
    if (!near.some(k => stops.has(k) && !far.has(k))) continue;
    const k = near.find(k => !stops.has(k) && !(now - tried.get(k) < PATH_RETRY_H * 3600000));
    if (k) return k;
  }
  return null;
}
/** Whether a journey can be forgotten: it has ended, or no hub has reported it
 *  for EVICT_MIN. A run that has left the last hub behind is not reported any
 *  more although it still drives, for an hour and longer on a regional line:
 *  it stays, with the delay last known. */
function isOver(j, now) {
  const end = j.calls[j.calls.length - 1], endT = arrOf(end);
  if (endT != null && now > endT + 120000) return true;
  return now - j.seen > EVICT_MIN * 60000 && !(endT != null && now >= depOf(j.calls[0]));
}
/** Where a run comes onto the map: the index of its first stop inside RECT, or -1. */
function entryStop(j, stops) {
  for (let k = 0; k < j.calls.length; k++) { const s = stops.get(stopKey(j.calls[k].ref)); if (s && inRect(s)) return k; }
  return -1;
}
/** For a run seen for the first time at now: the stop it came onto the map at,
 *  if that was more than LATE_MIN ago and the run is still on its way; else null. */
function lateFrom(j, stops, now) {
  if (j.cancelled) return null;
  const c = j.calls, k = entryStop(j, stops);
  if (k < 0 || k === c.length - 1) return null;
  const t = depOf(c[k]), end = arrOf(c[c.length - 1]);
  return t != null && now - t > LATE_MIN * 60000 && end != null && now < end ? stopKey(c[k].ref) : null;
}
/** Counts a late run at its stop; lates: stop id -> [[when, line], …] of the
 *  last 24 hours. True once the stop has AUTO_RUNS of them. */
function noteLate(lates, key, line, now) {
  const a = (lates.get(key) || []).filter(([t]) => now - t < 86400000);
  a.push([now, line]);
  lates.set(key, a);
  return a.length >= AUTO_RUNS;
}
/** Adds a stop to those the poller asks by itself (auto: stop id -> when
 *  added). With AUTO_MAX of them the oldest makes room: if it is still needed,
 *  its runs are late again and it comes back. False when it was there already. */
function addAuto(auto, key, now) {
  if (auto.has(key)) return false;
  if (auto.size >= AUTO_MAX) auto.delete([...auto].sort((a, b) => a[1] - b[1])[0][0]);
  auto.set(key, now);
  return true;
}
/** Those stops as entries of the round, for the ones the stop list still has
 *  and that HUBS does not ask for departures anyway. */
function autoHubs(auto, stops, hubs) {
  const out = [];
  for (const key of auto.keys()) {
    const s = stops.get(key);
    if (s && !hubs.some(h => h.ref === key && h.type === 'departure'))
      out.push({ name: (s.town === 'Graz' ? '' : s.town + ' ') + s.name, ref: key, type: 'departure', n: 30, rare: true, auto: true });
  }
  return out;
}
/** The journeys known, as text for the file that carries them over a restart. */
function packJourneys(journeys, now) { return JSON.stringify({ v: 1, t: now, journeys: [...journeys.values()] }); }
/** …and back: key -> journey, without those that are over by now. Empty when
 *  the file is older than EVICT_MIN: its delays say nothing about now. */
function unpackJourneys(text, now) {
  const d = JSON.parse(text), out = new Map();
  if (!d || d.v !== 1 || !(now - d.t < EVICT_MIN * 60000)) return out;
  for (const j of d.journeys) if (!isOver(j, now)) out.set(j.key, j);
  return out;
}
/** The stop list as the app reads it (/api/stops.json): one row per stop,
 *  [id, name, town, lat, lng, kinds] with kinds 1 = trams stop here, 2 = trains.
 *  The app looks stops up in it (map, nearby, search) while its test switch is
 *  on, so none of that costs the interface a request. Sorted, so the file only
 *  changes when the stops do. Without the stops known to be unserved. */
function stopsFile(stops, unserved, now) {
  const r5 = x => Math.round(x * 1e5) / 1e5;
  const gone = ref => unserved.has(ref) && now - unserved.get(ref) < UNSERVED_DAYS * 86400000;
  return [...stops].filter(([ref]) => !gone(ref)).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
    .map(([ref, s]) => [ref, s.name, s.town, r5(s.lat), r5(s.lng), (s.tram ? 1 : 0) | (s.rail ? 2 : 0)]);
}
/** HUBS -> the round of requests: one entry per stop and kind of question. */
function resolveHubs(stops) {
  const hubs = [];
  for (const [name, ask, town = 'Graz'] of HUBS) {
    const hit = [...stops].find(([, s]) => s.town === town && s.name.replace(/^Graz /, '') === name);
    const full = town === 'Graz' ? name : town + ' ' + name, rare = ask.includes('r');
    if (!hit) { console.error('hubs: no stop named ' + full); continue; }
    const n = town === 'Graz' && !rare ? 110 : 30;
    if (ask.includes('d')) hubs.push({ name: full, ref: hit[0], type: 'departure', n, rare });
    if (ask.includes('a')) hubs.push({ name: full, ref: hit[0], type: 'arrival', n, rare });
  }
  return hubs;
}
/** The place in the endless round of requests to go on from, at i or after it:
 *  in the first round every hub, later a rare one only in every RARE_EVERY-th
 *  round, not all of them in the same one. */
function nextHub(hubs, i) {
  for (; i >= hubs.length && hubs[i % hubs.length].rare && (Math.floor(i / hubs.length) + i % hubs.length) % RARE_EVERY; i++);
  return i;
}
/** How many results to ask a hub for next time: the answer should reach
 *  between ahead[0] and ahead[1] minutes ahead — further only costs megabytes. */
function nextCount(n, lastHereMs, now, ahead = AHEAD_DEP) {
  if (lastHereMs == null) return n;
  if (lastHereMs < now + ahead[0] * 60000) return Math.min(260, n + 25);
  if (lastHereMs > now + ahead[1] * 60000) return Math.max(10, n - 15);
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
  let journeys = new Map();      // key -> journey (+ seen: epoch ms of the last report)
  if (!once) try { journeys = unpackJourneys(fs.readFileSync(KEPT, 'utf8'), Date.now()); console.log('journeys kept from before: ' + journeys.size); }
  catch (e) { if (e.code !== 'ENOENT') console.error('cannot read ' + KEPT + ': ' + e.message); }
  const saveJourneys = () => {
    if (!journeys.size) return;
    try { writeAtomic(KEPT, packJourneys(journeys, Date.now())); }
    catch (e) { console.error('cannot write ' + KEPT + ': ' + e.message); }
  };
  let stops = new Map(), hubs = [], stopsAt = 0, lastOk = 0, fails = 0, reqs = 0, tookMs = 0, chars = 0, logWarned = false;
  // street paths: 'refA>refB' -> { pts, cum }, kept in a file; tried: run -> when its path was last asked for
  const paths = new Map(), tried = new Map();
  const farStops = new Map(), triedStops = new Map();   // see farStop
  // stops asked because runs were first seen late there (see lateFrom): stop id -> when added, kept in a file
  const auto = new Map(), lates = new Map();
  let calmSince = Date.now(), lateRuns = 0;
  if (!once) try { for (const [k, t] of Object.entries(JSON.parse(fs.readFileSync(AUTO, 'utf8')).stops || {})) auto.set(k, t); }
  catch (e) { if (e.code !== 'ENOENT') console.error('cannot read ' + AUTO + ': ' + e.message); }
  // the round with the stops of `auto` at its end; one that was in it before keeps its request size
  const withAuto = list => {
    const fixed = list.filter(h => !h.auto), was = new Map(list.filter(h => h.auto).map(h => [h.ref, h]));
    return fixed.concat(autoHubs(auto, stops, fixed).map(h => was.get(h.ref) || h));
  };
  let pathsNew = 0, pathReqs = 0, shortReqs = 0;
  try { for (const [k, pts] of Object.entries(JSON.parse(fs.readFileSync(PATHS, 'utf8')).pairs || {})) if (pts.length >= 2) paths.set(k, mkPath(pts)); }
  catch (e) { if (e.code !== 'ENOENT') console.error('cannot read ' + PATHS + ': ' + e.message); }
  // stops no line serves: stop id -> when the interface last said so, kept in a file as well
  let unserved = new Map();
  try { unserved = new Map(Object.entries(JSON.parse(fs.readFileSync(UNSERVED, 'utf8')))); }
  catch (e) { if (e.code !== 'ENOENT') console.error('cannot read ' + UNSERVED + ': ' + e.message); }
  const saveUnserved = () => {
    try { writeAtomic(UNSERVED, JSON.stringify(Object.fromEntries(unserved))); }
    catch (e) { console.error('cannot write ' + UNSERVED + ': ' + e.message); }
  };
  const savePaths = () => {
    if (!pathsNew) return;
    const pairs = {};
    for (const [k, p] of paths) pairs[k] = p.pts;
    try { writeAtomic(PATHS, JSON.stringify({ v: 1, pairs })); pathsNew = 0; }
    catch (e) { console.error('cannot write ' + PATHS + ': ' + e.message); }
  };

  const write = () => {
    const now = Date.now();
    if (now - lastOk > STALE_S * 1000) return;       // keep the old "t": the file shows it has gone stale
    try { writeAtomic(OUT, JSON.stringify({ t: now, src: 'trias', rect: RECT, res: toFeed([...journeys.values()], stops, now, paths) })); }
    catch (e) { console.error('write failed: ' + e.message); }
  };
  // the per-vehicle files (see runDetails): written when new or changed, removed once the journey is forgotten
  const written = new Map();     // run id -> the text last written
  let runsWarned = false;
  const writeRuns = () => {
    const now = Date.now();
    if (now - lastOk > STALE_S * 1000) return;
    try {
      fs.mkdirSync(RUNS, { recursive: true });
      for (const { j } of onRoad([...journeys.values()], stops, now, paths)) {
        const id = runId(j.key), text = JSON.stringify({ res: runDetails(j, stops, paths) });
        if (written.get(id) === text) continue;
        writeAtomic(path.join(RUNS, id + '.json'), text);
        written.set(id, text);
      }
    } catch (e) { if (!runsWarned) { runsWarned = true; console.error('cannot write to ' + RUNS + ': ' + e.message); } }
  };
  const sweepRuns = () => {
    if (Date.now() - lastOk > STALE_S * 1000) return;   // an outage is no reason to throw the files away
    const keep = new Set([...journeys.keys()].map(runId));
    for (const id of [...written.keys()]) if (!keep.has(id)) written.delete(id);
    try { for (const f of fs.readdirSync(RUNS)) if (!keep.has(f.replace(/\.json$/, ''))) fs.unlinkSync(path.join(RUNS, f)); }
    catch (e) { /* no directory yet */ }
  };
  const compare = async () => {
    try {
      const feed = await readFeed(), now = Date.now();
      if (!feed || !feed.res || now - feed.t > 30000 || now - lastOk > STALE_S * 1000) return null;
      const row = { t: now, ...compareFeeds(feed, [...journeys.values()], stops, now, paths) };
      try { fs.mkdirSync(path.dirname(LOG), { recursive: true }); fs.appendFileSync(LOG, JSON.stringify(row) + '\n'); }
      catch (e) { if (!logWarned) { logWarned = true; console.error('cannot write ' + LOG + ': ' + e.message); } }
      return row;
    } catch (e) { return null; }
  };
  // Departure boards for the app, on request: GET /api/dep/<stop id>.json (nginx
  // hands that path on to this port). The answer for a stop is kept for
  // BOARD_TTL_S, a second caller waits for the request already under way, and
  // past BOARD_PER_MIN a minute an older answer (up to 90 s) is given or none.
  const boards = new Map();      // stop id -> { t, body, wait }
  let boardTimes = [], boardReqs = 0;
  const board = ref => {
    const now = Date.now(), b = boards.get(ref) || {};
    if (b.body && now - b.t < BOARD_TTL_S * 1000) return Promise.resolve(b.body);
    if (b.wait) return b.wait;
    boardTimes = boardTimes.filter(t => now - t < 60000);
    if (boardTimes.length >= BOARD_PER_MIN) return b.body && now - b.t < 90000 ? Promise.resolve(b.body) : Promise.reject(new Error('busy'));
    boardTimes.push(now);
    b.wait = (async () => {
      try {
        const xml = await trias(boardRequest(ref, now - BOARD_BACK_MIN * 60000, BOARD_N), 8000);
        reqs++; boardReqs++; tookMs += Date.now() - now; chars += xml.length;
        b.t = Date.now();
        const rows = parseBoard(xml);
        b.body = JSON.stringify({ t: b.t, src: 'trias', res: toBoard(rows, b.t, BOARD_MAX) });
        if (noteUnserved(unserved, stops, ref, xml, rows, b.t)) saveUnserved();
        return b.body;
      } finally { b.wait = null; }
    })();
    boards.set(ref, b);
    return b.wait;
  };
  // Trip searches for the app: POST /api/trip with the question as JSON (see
  // tripQuery; a POST, so nobody's start and destination end up in a log).
  // One request to the interface each, and a large answer, so they are
  // counted too: TRIP_PER_MIN a minute for everybody together, and the same
  // question within TRIP_TTL_S is answered from memory.
  const plans = new Map();       // the question -> { t, body, wait }
  let planTimes = [], planReqs = 0;
  const plan = q => {
    const now = Date.now(), key = JSON.stringify(q), p = plans.get(key) || {};
    if (p.body && now - p.t < TRIP_TTL_S * 1000) return Promise.resolve(p.body);
    if (p.wait) return p.wait;
    planTimes = planTimes.filter(t => now - t < 60000);
    if (planTimes.length >= TRIP_PER_MIN) return Promise.reject(new Error('busy'));
    planTimes.push(now);
    if (plans.size > 20) for (const [k, o] of plans) if (!o.wait && !(now - o.t < TRIP_TTL_S * 1000)) plans.delete(k);
    p.wait = (async () => {
      try {
        const xml = await trias(planRequest(q), 20000);
        reqs++; planReqs++; tookMs += Date.now() - now; chars += xml.length;
        p.t = Date.now();
        p.body = JSON.stringify({ t: p.t, src: 'trias', res: toTrips(parseTrips(xml), q, stops) });
        return p.body;
      } finally { p.wait = null; }
    })();
    plans.set(key, p);
    return p.wait;
  };
  // Departures around a given time for the reminder service: GET
  // /watch/<stop id>.json?t=<epoch ms>, the same shape as a board but with
  // every run of those minutes, also the ones that have left. Counted on its
  // own (WATCH_PER_MIN), so reminders cannot use up the boards' share.
  const arounds = new Map();     // 'stop id|minute' -> { t, body, wait }
  let aroundTimes = [], aroundReqs = 0;
  const around = a => {
    const now = Date.now(), key = a.ref + '|' + a.t, o = arounds.get(key) || {};
    if (o.body && now - o.t < BOARD_TTL_S * 1000) return Promise.resolve(o.body);
    if (o.wait) return o.wait;
    aroundTimes = aroundTimes.filter(t => now - t < 60000);
    if (aroundTimes.length >= WATCH_PER_MIN) return Promise.reject(new Error('busy'));
    aroundTimes.push(now);
    if (arounds.size > 50) for (const [k, x] of arounds) if (!x.wait && !(now - x.t < BOARD_TTL_S * 1000)) arounds.delete(k);
    o.wait = (async () => {
      try {
        const xml = await trias(boardRequest(a.ref, a.t - WATCH_BACK_MIN * 60000, WATCH_N), 8000);
        reqs++; aroundReqs++; tookMs += Date.now() - now; chars += xml.length;
        o.t = Date.now();
        o.body = JSON.stringify({ t: o.t, src: 'trias', res: toBoard(parseBoard(xml), 0, WATCH_N) });
        return o.body;
      } finally { o.wait = null; }
    })();
    arounds.set(key, o);
    return o.wait;
  };
  const serveApi = () => http.createServer((req, res) => {
    const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(body); };
    const fail = e => send(e.message === 'busy' ? 503 : 502, '{}');
    if (req.method === 'POST' && req.url.split('?')[0] === '/api/trip') {
      let text = '', over = false;
      req.setEncoding('utf8');
      req.on('data', d => { if (text.length + d.length > 600) over = true; else text += d; });
      req.on('error', () => {});
      req.on('end', () => {
        const q = over ? null : tripQuery(text, Date.now());
        if (!q) return send(400, '{}');
        plan(q).then(body => send(200, body), fail);
      });
      return;
    }
    const ask = req.method === 'GET' ? watchAsk(req.url, Date.now()) : null;
    if (ask) return void around(ask).then(body => send(200, body), fail);
    const ref = req.method === 'GET' ? boardRef(req.url) : null;
    if (!ref) return send(404, '{}');
    board(ref).then(body => send(200, body), fail);
  }).on('error', e => console.error('api: ' + e.message)).listen(API_PORT, '127.0.0.1', () => console.log('boards and trips on 127.0.0.1:' + API_PORT));
  if (!once) {
    if (API_PORT) serveApi();
    setInterval(write, WRITE_S * 1000);
    setInterval(writeRuns, RUN_S * 1000);
    // 61 s, not 60: the current feed moves its vehicles on to the next stop in
    // one-minute steps, so "same section" swings between 40 and 85 % with the
    // second of the minute. A drifting second gives every hour all of them.
    setInterval(compare, 61000);
    setInterval(savePaths, 120000);
    setInterval(saveJourneys, 60000);
    for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { saveJourneys(); savePaths(); process.exit(0); });
    setInterval(() => {
      const road = onRoad([...journeys.values()], stops, Date.now(), paths);
      const worst = [...lates].map(([k, a]) => [k, a.filter(([t]) => Date.now() - t < 600000).length]).sort((a, b) => b[1] - a[1])[0];
      console.log('journeys ' + journeys.size + ', on the road ' + road.length + ' (' + road.filter(o => o.p.road).length + ' on a street path)' +
        ', requests ' + reqs + ' (' + shortReqs + ' short, avg ' + (reqs ? Math.round(tookMs / reqs) : 0) + ' ms, ' + (chars / 1e6).toFixed(1) + ' MB), failed ' + fails +
        ', paths ' + paths.size + ' (' + pathReqs + ' asked for), boards ' + boardReqs + ', trips ' + planReqs + ', reminders ' + aroundReqs +
        ', first seen late ' + lateRuns + (worst && worst[1] ? ' (most at ' + ((stops.get(worst[0]) || {}).name || worst[0]) + ': ' + worst[1] + ')' : ''));
      lateRuns = 0;
      for (const [k, a] of lates) if (!a.some(([t]) => Date.now() - t < 86400000)) lates.delete(k);
      reqs = 0; tookMs = 0; chars = 0; fails = 0; pathReqs = 0; shortReqs = 0; boardReqs = 0; planReqs = 0; aroundReqs = 0;
      sweepRuns();
      for (const [k, b] of boards) if (!b.wait && !(Date.now() - b.t < 300000)) boards.delete(k);   // also those that never got an answer
      for (const [k, p] of plans) if (!p.wait && !(Date.now() - p.t < 60000)) plans.delete(k);
      for (const [k, o] of arounds) if (!o.wait && !(Date.now() - o.t < 60000)) arounds.delete(k);
      for (const [k, t] of tried) if (t && Date.now() - t > PATH_RETRY_H * 3600000) tried.delete(k);
    }, 600000);
  }

  // n counts requests, i the hub requests among them
  for (let n = 0, i = 0, streak = 0; ; n++) {
    const t0 = Date.now();
    if (!stops.size || t0 - stopsAt > STOPS_REFRESH_H * 3600000) {
      try {
        const s = await loadStops(), h = resolveHubs(s);
        if (s.size && h.length) {
          stops = s; hubs = withAuto(h); stopsAt = Date.now();
          console.log('stops ' + s.size + ', hubs ' + hubs.length + ' (' + (hubs.length - h.length) + ' added by itself), paths ' + paths.size);
          try { writeAtomic(STOPS_OUT, JSON.stringify({ t: stopsAt, stops: stopsFile(s, unserved, stopsAt) })); } catch (e) { console.error('cannot write ' + STOPS_OUT + ': ' + e.message); }
          for (const [k, s] of farStops) if (!stops.has(k)) stops.set(k, s);   // after the app's file: these are for placing only
        }
      } catch (e) { console.error('stops failed: ' + e.message); }
      if (!stops.size) { if (once) process.exit(1); await sleep(30000); continue; }
    }
    const turn = !once && n % PATH_EVERY === PATH_EVERY - 1, far = turn ? farStop(journeys.values(), stops, farStops, triedStops, t0) : null;
    const job = turn && !far ? pathJob(journeys.values(), stops, paths, tried, t0) : null;
    let hub = null;
    if (!far && !job) { i = nextHub(hubs, i); hub = hubs[i++ % hubs.length]; }
    if (far) try {
      triedStops.set(far, t0);
      const xml = await trias('<LocationInformationRequest><LocationRef><StopPointRef>' + far + '</StopPointRef></LocationRef></LocationInformationRequest>');
      reqs++; tookMs += Date.now() - t0; chars += xml.length; streak = 0;
      const s = parseStops(xml).get(far);
      if (s) { farStops.set(far, s); stops.set(far, s); }
    } catch (e) {
      fails++; streak++; calmSince = Date.now();
      triedStops.set(far, retrySoon(t0));
      if (streak === 1 || streak % 20 === 0) console.error('request failed (stop ' + far + '): ' + e.message);
    }
    else if (job) try {
      const c = job.j.calls, from = c[job.a];
      tried.set(job.key, t0);            // whatever comes back: not again for hours
      const xml = await trias(tripRequest(from.ref, c[job.b].ref, from.dt != null ? from.dt : from.at != null ? from.at : t0, job.j.lineRef, job.j.dirRef));
      reqs++; pathReqs++; tookMs += Date.now() - t0; chars += xml.length; streak = 0;
      const legs = parseTripLegs(xml);
      // every leg in the answer is kept, whichever run it is: a track is a track
      for (const leg of legs) for (const [k, pts] of splitLeg(leg, stops)) if (!paths.has(k)) { paths.set(k, mkPath(pts)); pathsNew++; }
      // no trip between two stops inside the run: next time the whole run (see pathJob)
      if (!legs.length && job.b - job.a < c.length - 1) tried.set(job.key + '|whole', 0);
    } catch (e) {
      fails++; streak++; calmSince = Date.now();
      tried.set(job.key, retrySoon(t0));   // no answer at all is not "this run has no path"
      if (streak === 1 || streak % 20 === 0) console.error('request failed (path, line ' + job.j.line + '): ' + e.message);
    }
    else try {
      const arr = hub.type === 'arrival', short = SHORT_EVERY > 1 && !hub.rare && (hub.turns || 0) % SHORT_EVERY > 0;
      const xml = await trias(stopEventRequest(hub.ref, t0 - (arr ? ARR_BACK_MIN : BACK_MIN) * 60000, hub.n, hub.type, short));
      const now = Date.now(), js = parseStopEvents(xml, short);
      reqs++; tookMs += now - t0; chars += xml.length;
      if (short) shortReqs++;
      // the first answer of a stop is a long one; after it the stops take their long turns in different rounds
      hub.turns = hub.turns ? hub.turns + 1 : 1 + (i - 1) % hubs.length % SHORT_EVERY;
      let lastHere = null;
      for (const j of js) {
        const h = j.calls[j.here], th = h && (h.dt != null ? h.dt : h.at);
        if (th != null && (lastHere == null || th > lastHere)) lastHere = th;
        if (short) { refresh(journeys, j, now); continue; }
        if (depOf(j.calls[0]) > now + START_MAX_MIN * 60000) continue;
        const late = !once && !journeys.has(j.key) && now - calmSince > CALM_MIN * 60000 ? lateFrom(j, stops, now) : null;
        learn(journeys, j, now);
        if (!late) continue;
        lateRuns++;
        if (noteLate(lates, late, j.line, now) && !hubs.some(h => h.ref === late && h.type === 'departure') && addAuto(auto, late, now)) {
          hubs = withAuto(hubs);
          try { writeAtomic(AUTO, JSON.stringify({ v: 1, stops: Object.fromEntries(auto) })); } catch (e) { console.error('cannot write ' + AUTO + ': ' + e.message); }
          const s = stops.get(late);
          console.log('hubs: also asking ' + (s.town === 'Graz' ? '' : s.town + ' ') + s.name + ' from now on (first seen on their way: ' +
            [...new Set(lates.get(late).map(x => x[1]))].join(', ') + '), ' + hubs.length + ' in the round');
        }
      }
      hub.n = nextCount(hub.n, js.length >= hub.n ? lastHere : null, now, hub.rare ? AHEAD_RARE :
        (arr ? AHEAD_ARR : AHEAD_DEP).map(m => m + (SHORT_EVERY > 1 ? SHORT_AHEAD_MIN : 0)));
      if (js.length) { lastOk = now; streak = 0; }
    } catch (e) {
      fails++; streak++; calmSince = Date.now();
      if (streak === 1 || streak % 20 === 0) console.error('request failed (' + hub.name + ', ' + hub.type + '): ' + e.message);
    }
    const now = Date.now();
    for (const [k, j] of journeys) if (isOver(j, now)) journeys.delete(k);
    if (once && i === hubs.length) {
      write();
      const row = await compare();
      console.log('journeys ' + journeys.size + ', paths ' + paths.size + ', written ' + OUT + '\n' + JSON.stringify(row));
      return;
    }
    const busy = onRoad([...journeys.values()], stops, now).length > 0 || i <= hubs.length;
    // back off while the interface is failing: 4, 8, 16 … 60 s
    if (!busy) calmSince = now;
    const gap = streak ? Math.min(60, REQ_GAP_S * 2 ** Math.min(streak, 5)) : once ? 1 : busy ? REQ_GAP_S : IDLE_GAP_S;
    await sleep(Math.max(500, gap * 1000 - (Date.now() - t0)));
  }
}

if (require.main === module) {
  const a = process.argv.slice(2);
  if (a[0] === '--report') report(a[1] || LOG);
  else main(a[0] === '--once').catch(e => { console.error(e && e.stack ? e.stack : e); process.exit(1); });
}
