#!/usr/bin/env node
/* BimRadar push service: one-shot "your Bim leaves in N minutes" reminders.

Listens on 127.0.0.1:9092 behind nginx (location /push/). A client subscribes
with the browser's PushManager and POSTs {sub, watch:{lid, jid, line, dir,
stop, lead}}; this service then watches that stop's departure board and, when
the journey's REALTIME departure is <= lead minutes away, sends ONE push and
forgets the watch. Watches also expire on their own (departure passed / 6 h).

A watch set while the app runs on the new source (its test switch) names a
journey of that source. Its departures are asked of the trial poller on this
machine (tools/trias_poller.js), not of HAFAS, and only now and then: see
nextLook.

Pushes carry NO payload — that skips the whole aes128gcm encryption dance.
The message text is written to <api>/pushmsg/<sha256(endpoint)>.json and the
service worker fetches it when the empty push arrives. Auth is plain VAPID
(ES256 JWT, node:crypto). Keys are generated on first start.

Subscription endpoints are only accepted on known push-service hosts, so this
can never be used to make the server call arbitrary URLs.

Zero npm dependencies (Node >= 18). */
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = 9092;
const STATE_DIR = process.env.BM_PUSH_DIR || '/var/apps/_push';
const API_DIR = process.env.BM_API_DIR || '/var/apps/eliashammer/bimradar/api';
const MSG_DIR = path.join(API_DIR, 'pushmsg');
const HAFAS_URL = 'https://verkehrsauskunft.verbundlinie.at/hamm/gate';
const PUSH_HOSTS = [/(^|\.)googleapis\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)mozilla\.com$/,
                    /(^|\.)notify\.windows\.com$/, /(^|\.)push\.services\.mozilla\.com$/];
const MAX_WATCHES = 500, MAX_PER_SUB = 5, CHECK_S = 20, MAX_STOPS = 60, NEW_PER_MIN = 20;
// the trial poller's local port (tools/trias_poller.js): departures for watches set from the new source
const TRIAS_API = 'http://127.0.0.1:' + (process.env.BM_TRIAS_PORT || 9093);

const log = m => console.log(new Date().toISOString(), m);
const b64u = buf => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
fs.mkdirSync(STATE_DIR, { recursive: true });
fs.mkdirSync(MSG_DIR, { recursive: true });

// ---- VAPID ----
const keyFile = path.join(STATE_DIR, 'vapid.json');
if (!fs.existsSync(keyFile)) {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  fs.writeFileSync(keyFile, JSON.stringify(privateKey.export({ format: 'jwk' })), { mode: 0o600 });
  log('generated a new VAPID key pair');
}
const jwk = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
const privKey = crypto.createPrivateKey({ key: jwk, format: 'jwk' });
const PUB = b64u(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]));
function vapidAuth(endpoint) {
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64u(JSON.stringify({ aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'https://bimradar.at' }));
  const sig = crypto.sign('sha256', Buffer.from(head + '.' + body), { key: privKey, dsaEncoding: 'ieee-p1363' });
  return 'vapid t=' + head + '.' + body + '.' + b64u(sig) + ', k=' + PUB;
}
async function sendPush(endpoint) {
  const r = await fetch(endpoint, { method: 'POST', signal: AbortSignal.timeout(15000),
    headers: { TTL: '600', Urgency: 'high', Authorization: vapidAuth(endpoint), 'Content-Length': '0' } });
  return r.status;
}

// ---- watches ----
const watchFile = path.join(STATE_DIR, 'watches.json');
let watches = [];
try { watches = JSON.parse(fs.readFileSync(watchFile, 'utf8')); } catch (e) {}
const save = () => { try { fs.writeFileSync(watchFile + '.tmp', JSON.stringify(watches)); fs.renameSync(watchFile + '.tmp', watchFile); } catch (e) {} };
const epHash = ep => crypto.createHash('sha256').update(ep).digest('hex');

async function gate(meth, req) {
  const resp = await fetch(HAFAS_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(15000),
    body: JSON.stringify({ ver: '1.59', lang: 'deu', ext: 'VAO.22', auth: { type: 'AID', aid: 'wf7mcf9bv3nv8g5f' },
      client: { id: 'VAO', l: 'vs_stv', type: 'AND' }, svcReqL: [{ meth, req }] }) });
  const d = await resp.json(), L = d.svcResL || [];
  if (!L.length || (L[0].err != null && L[0].err !== 'OK')) throw new Error('HAFAS ' + (L.length ? L[0].err : 'empty'));
  return L[0].res || {};
}
async function board(lid, jids) {
  const m = /L=(\d+)/.exec(lid);
  if (m) try {                                   // the feed poller's cached board, if fresh
    const d = JSON.parse(fs.readFileSync(path.join(API_DIR, 'board', m[1] + '.json'), 'utf8'));
    // it holds only the next 12 departures (~5 min at a hub): a watched journey
    // not on it yet needs the full board, or its reminder fires late or never
    if (Date.now() - d.t < 60000 && jids.every(jid => (d.res.jnyL || []).some(x => x.jid === jid))) return d.res;
  } catch (e) {}
  return gate('StationBoard', { type: 'DEP', stbLoc: { lid }, maxJny: 40 });
}
// A watch set while the app runs on the new source: its journey id is that
// source's ('trias|…'), and so is the stop id inside the app's stop id
// ("…@L=460304700@i=A×at:46:3047@", or worked out from the number).
const isNew = w => String(w.jid).indexOf('trias|') === 0;
function refOf(lid) {
  const m = /@i=A.(at:\d{1,3}:\d{1,7})/.exec(lid);
  if (m) return m[1];
  const n = /(?:^|@)L=(\d{2})(\d{5})\d{2}@/.exec(lid);
  return n ? 'at:' + n[1] + ':' + (+n[2]) : null;
}
async function newBoard(ref, when) {
  const r = await fetch(TRIAS_API + '/watch/' + ref + '.json?t=' + when, { signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw new Error('poller ' + r.status);
  return (await r.json()).res || {};
}
// HAFAS times are Vienna local [dd]HHMMSS; this box runs UTC
function viennaSecNow() {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Vienna', hour12: false,
    hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date()).split(':').map(Number);
  return (p[0] % 24) * 3600 + p[1] * 60 + p[2];
}
function secsUntil(t) {
  const s = String(t), b = s.length === 8 ? s.slice(2) : s;
  let d = (+b.slice(0, 2)) * 3600 + (+b.slice(2, 4)) * 60 + (+b.slice(4, 6)) - viennaSecNow();
  if (d < -6 * 3600) d += 86400;
  return d;
}
const hhmm = t => { const s = String(t), b = s.length === 8 ? s.slice(2) : s; return b.slice(0, 2) + ':' + b.slice(2, 4); };

// A watch and the journey's row on its stop's board (or none) -> what to do:
// 'done' (rung, or the run has left), 'missing' (the run is not on the board),
// or the seconds still to go until it is time to ring.
async function settle(w, j) {
  const st = j && j.stbStop;
  const t = st && (st.dTimeR || st.dTimeS);
  if (!t) return 'missing';
  w.seen = true;
  const left = secsUntil(t);
  if (left < -120) return 'done';
  if (left > w.lead * 60 + 15) return left - w.lead * 60;
  const mins = Math.max(0, Math.round(left / 60));
  const de = w.lang === 'de';
  const msg = {
    title: (de ? 'Linie ' : 'Line ') + w.line + (w.dir ? ' → ' + w.dir : ''),
    body: de ? (mins ? 'Fährt in ' + mins + ' min ab ' + w.stop + ' (' + hhmm(t) + ')' : 'Fährt jetzt ab ' + w.stop)
             : (mins ? 'Leaves ' + w.stop + ' in ' + mins + ' min (' + hhmm(t) + ')' : 'Leaving ' + w.stop + ' now'),
    t: Date.now()
  };
  try {
    fs.writeFileSync(path.join(MSG_DIR, epHash(w.sub.endpoint) + '.json'), JSON.stringify(msg));
    const code = await sendPush(w.sub.endpoint);
    log('push ' + code + ' line ' + w.line + ' @ ' + w.stop);
  } catch (e) { log('push failed: ' + e.message); }
  return 'done';
}
// When to look at a new-source watch again: half the time still to go, so a
// reminder costs a handful of requests however far ahead it was set, and the
// last look comes within half a minute of the moment to ring.
const nextLook = (now, secsToGo) => now + Math.max(30000, Math.min(20 * 60000, secsToGo * 500));

async function check() {
  if (!watches.length) return;
  const now = Date.now(), done = new Set();
  const byLid = new Map();
  for (const w of watches) if (!isNew(w)) { if (!byLid.has(w.lid)) byLid.set(w.lid, []); byLid.get(w.lid).push(w); }
  for (const [lid, all] of byLid) {
    // expire before fetching: a stop whose board HAFAS rejects would otherwise
    // keep its watches (and a HAFAS request every CHECK_S) forever
    const list = [];
    for (const w of all) { if (Date.now() - w.at > 6 * 3600e3) done.add(w); else list.push(w); }
    if (!list.length) continue;
    let res = null;
    try { res = await board(lid, list.map(w => w.jid)); }
    catch (e) {
      // HAFAS doesn't know this stop at all: drop its watches now, not after 6 h
      if (/^HAFAS LOCATION/.test(e.message)) for (const w of list) done.add(w);
      continue;
    }
    for (const w of list) {
      const r = await settle(w, (res.jnyL || []).find(x => x.jid === w.jid));
      if (r === 'done' || (r === 'missing' && Date.now() - w.at > 45 * 60e3 && !w.seen)) done.add(w);
    }
  }
  // Watches from the new source: each is looked at when its turn comes (see
  // nextLook), not every CHECK_S. The departures come from the trial poller,
  // asked for around the minute the run is due at the stop, so the run is in
  // the answer whether it is five minutes or five hours away.
  let changed = false;
  for (const w of watches) {
    if (!isNew(w)) continue;
    if (now - w.at > 6 * 3600e3) { done.add(w); continue; }
    if (now < (w.next || 0)) continue;
    changed = true;
    let res = null;
    try { res = await newBoard(w.ref, w.when); }
    catch (e) { w.next = now + 30000; continue; }             // busy, or the poller is restarting
    const r = await settle(w, (res.jnyL || []).find(x => x.jid === w.jid));
    if (r === 'done') done.add(w);
    else if (r === 'missing') { w.miss = (w.miss || 0) + 1; if (w.miss >= 3) done.add(w); else w.next = now + 60000; }
    else { w.miss = 0; w.next = nextLook(now, r); }
  }
  if (done.size) watches = watches.filter(w => !done.has(w));
  if (done.size || changed) save();
}
// The texts of sent reminders: the phone fetches its own right away, so after a day they go.
function clearTexts(dir, now) {
  for (const f of fs.readdirSync(dir)) {
    if (!/^[0-9a-f]{64}\.json$/.test(f)) continue;
    try { if (now - fs.statSync(path.join(dir, f)).mtimeMs > 24 * 3600e3) fs.unlinkSync(path.join(dir, f)); } catch (e) {}
  }
}
const tidy = () => { try { clearTexts(MSG_DIR, Date.now()); } catch (e) { log('cannot clear old texts: ' + e.message); } };
tidy(); setInterval(tidy, 3600e3);
// A slow check (HAFAS or a push service timing out) must not overlap the next
// one: both would hold the same due watch and push it twice.
let checking = false;
setInterval(async () => {
  if (checking) return;
  checking = true;
  try { await check(); } catch (e) { log('check failed: ' + e.message); } finally { checking = false; }
}, CHECK_S * 1000);

// No accounts, and the endpoint is client-chosen, so no per-user limit can be
// trusted. A global budget for NEW watches plus a cap on distinct stops bounds
// how much HAFAS traffic anyone can make this service generate.
let tokens = NEW_PER_MIN, tokensAt = Date.now();
function takeToken() {
  const now = Date.now();
  tokens = Math.min(NEW_PER_MIN, tokens + (now - tokensAt) * NEW_PER_MIN / 60000);
  tokensAt = now;
  if (tokens < 1) return false;
  tokens--;
  return true;
}
// taken back in the app: only who knows the subscription's address can do that
const without = (list, endpoint, id) => list.filter(w => !(w.sub.endpoint === endpoint && w.lid + '|' + w.jid === id));
const stopOf = lid => (/(^|@)L=(\d{1,12})@/.exec(lid) || [])[2];

// ---- HTTP ----
const send = (res, code, body, type) => { res.writeHead(code, { 'Content-Type': type || 'text/plain', 'Cache-Control': 'no-store' }); res.end(body); };
http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/push/key') return send(res, 200, PUB);
  if (req.method !== 'POST' || (req.url !== '/push/watch' && req.url !== '/push/forget')) return send(res, 404, '');
  const chunks = []; let size = 0;
  req.on('data', c => { size += c.length; if (size > 8192) req.destroy(); else chunks.push(c); });
  req.on('end', () => {
    let b; try { b = JSON.parse(Buffer.concat(chunks).toString()); } catch (e) { return send(res, 400, 'bad json'); }
    const sub = b && b.sub, w = b && b.watch;
    if (req.url === '/push/forget') {
      if (!sub || typeof sub.endpoint !== 'string' || typeof b.id !== 'string') return send(res, 400, 'bad request');
      const left = without(watches, sub.endpoint, b.id);
      if (left.length < watches.length) { watches = left; save(); log('watch - (' + watches.length + ' active)'); }
      return send(res, 200, 'ok');
    }
    let host = ''; try { const u = new URL(sub.endpoint); if (u.protocol === 'https:') host = u.hostname; } catch (e) {}
    if (!host || !PUSH_HOSTS.some(re => re.test(host))) return send(res, 400, 'unsupported push service');
    if (!w || typeof w.lid !== 'string' || typeof w.jid !== 'string' || w.lid.length > 300 || w.jid.length > 200 ||
        !stopOf(w.lid))
      return send(res, 400, 'bad watch');
    // from the new source: the stop's id there, and when the run is due (its
    // timetable time as the app shows it), to ask for the right minutes
    const fresh = isNew(w), ref = fresh ? refOf(w.lid) : null;
    if (fresh && (!ref || !/^trias\|[A-Za-z0-9-]{1,150}$/.test(w.jid) || !/^\d{6}(\d\d)?$/.test(String(w.sched || ''))))
      return send(res, 400, 'bad watch');
    const mine = watches.filter(x => x.sub.endpoint === sub.endpoint);
    if (mine.some(x => x.jid === w.jid && x.lid === w.lid)) return send(res, 200, 'already watching');
    if (mine.length >= MAX_PER_SUB || watches.length >= MAX_WATCHES) return send(res, 429, 'too many reminders');
    if (!watches.some(x => stopOf(x.lid) === stopOf(w.lid)) && new Set(watches.map(x => stopOf(x.lid))).size >= MAX_STOPS)
      return send(res, 429, 'too many reminders');
    if (!takeToken()) return send(res, 429, 'busy, try again in a minute');
    const nw = { sub: { endpoint: sub.endpoint }, lid: w.lid, jid: w.jid,
      line: String(w.line || '').slice(0, 12), dir: String(w.dir || '').slice(0, 60), stop: String(w.stop || '').slice(0, 60),
      lead: Math.max(1, Math.min(30, +w.lead || 3)), lang: b.lang === 'de' ? 'de' : 'en', at: Date.now() };
    if (fresh) { nw.ref = ref; nw.when = Date.now() + secsUntil(w.sched) * 1000; }
    watches.push(nw);
    save();
    log('watch + line ' + w.line + ' @ ' + w.stop + ' (' + watches.length + ' active)');
    send(res, 201, 'ok');
  });
}).listen(PORT, '127.0.0.1', () => log('push service on 127.0.0.1:' + PORT + ', ' + watches.length + ' watches restored'));
