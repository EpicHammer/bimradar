/* Friends of the collection: who caught which lines, for those who gave each other
their code. Part of the push service (tools/push_server.js, POST /push/friends),
which is already reachable from the website and from the iPhone app.

No accounts: the phone makes up a key and keeps it; here only its SHA-256 is
stored. A profile holds a name, an avatar's name, the lines caught with the
number of rides, a code to hand out, the friends, and the day of the last visit.
No times, no places, no addresses. Whoever enters a code becomes friends both
ways; either side can end it. "forget" deletes the profile at once, and one not
opened for 400 days goes by itself.

Asked with JSON { do, key, ... } and answered with the caller's own view:
{ code, me, friends: [{ id, name, av, got }] }. Zero npm dependencies. */
'use strict';
const fs = require('node:fs');
const crypto = require('node:crypto');

const MAX_PROFILES = 5000, MAX_FRIENDS = 50, KEEP_DAYS = 400;
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';           // nothing that reads like something else
const PER_HOUR = { ask: 600, join: 20, miss: 30 };           // for one address: a school or an office shares one

const today = now => Math.floor(now / 86400e3);
const cleanCode = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
const cleanName = n => typeof n === 'string' ? [...n.normalize('NFC').replace(/[\p{C}\p{Z}\s]+/gu, ' ').trim()].slice(0, 20).join('').trim() : '';
const cleanAv = a => typeof a === 'string' && /^[a-z]{1,12}$/.test(a) ? a : '';
// { line: [rides, golden rides] }
function cleanGot(got) {
  const out = {}, count = x => Number.isInteger(x) && x > 0 ? Math.min(x, 99999) : 0;
  if (got && typeof got === 'object') for (const l of Object.keys(got).slice(0, 40)) {
    if (!/^(\d{1,3}|SBB)$/.test(l) || !Array.isArray(got[l])) continue;
    const n = count(got[l][0]); if (n) out[l] = [n, Math.min(n, count(got[l][1]))];
  }
  return out;
}

function open(file, log = () => {}) {
  let all = new Map(), codes = new Map(), ids = new Map(), timer = null;
  const index = () => { codes = new Map(); ids = new Map(); for (const p of all.values()) { codes.set(p.code, p); ids.set(p.id, p); } };
  if (fs.existsSync(file)) { all = new Map(Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')))); index(); }   // unreadable: better no friends service than an empty one
  function flush() {
    if (!timer) return;
    clearTimeout(timer); timer = null;
    fs.writeFileSync(file + '.new', JSON.stringify(Object.fromEntries(all)), { mode: 0o600 });
    fs.renameSync(file + '.new', file);
  }
  const save = () => { if (!timer) timer = setTimeout(() => { try { flush(); } catch (e) { log('friends: cannot save: ' + e.message); } }, 2000); };

  const fresh = (taken, make) => { for (;;) { const x = make(); if (!taken.has(x)) return x; } };
  const newCode = () => Array.from({ length: 6 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('');
  const part = (a, b) => { a.friends = a.friends.filter(i => i !== b.id); b.friends = b.friends.filter(i => i !== a.id); };
  function remove(h) {
    const p = all.get(h);
    for (const i of p.friends) { const f = ids.get(i); if (f) f.friends = f.friends.filter(x => x !== p.id); }
    all.delete(h); codes.delete(p.code); ids.delete(p.id); save();
  }
  function tidy(now) { for (const [h, p] of [...all]) if (today(now) - p.day > KEEP_DAYS) remove(h); }
  const view = p => ({ code: p.code, me: { name: p.name, av: p.av, got: p.got },
    friends: p.friends.map(i => ids.get(i)).filter(Boolean).map(f => ({ id: f.id, name: f.name, av: f.av, got: f.got })) });

  // how often one address asks: in memory only, for an hour
  let used = new Map(), usedAt = 0;
  function over(ip, what, now, count = true) {
    if (now - usedAt > 3600e3) { used = new Map(); usedAt = now; }
    const k = what + ' ' + ip, n = used.get(k) || 0;
    if (count && n < PER_HOUR[what]) used.set(k, n + 1);
    return n >= PER_HOUR[what];
  }

  // -> [HTTP status, answer]
  function ask(b, ip = '', now = Date.now()) {
    if (over(ip, 'ask', now)) return [429, { error: 'busy' }];
    if (!b || typeof b !== 'object' || !/^[0-9a-f]{32}$/.test(b.key)) return [400, { error: 'key' }];
    const h = crypto.createHash('sha256').update(b.key).digest('hex');
    let p = all.get(h);
    if (b.do === 'save') {
      const name = cleanName(b.name);
      if (!name) return [400, { error: 'name' }];
      if (!p) {
        if (all.size >= MAX_PROFILES || over(ip, 'join', now)) return [429, { error: 'busy' }];
        p = { id: fresh(ids, () => crypto.randomBytes(6).toString('hex')), code: fresh(codes, newCode), friends: [] };
        all.set(h, p); codes.set(p.code, p); ids.set(p.id, p);
        log('friends: ' + all.size + ' profiles');
      }
      Object.assign(p, { name, av: cleanAv(b.av), got: cleanGot(b.got), day: today(now) });
      save(); return [200, view(p)];
    }
    if (!p) return [404, { error: 'profile' }];
    if (b.do === 'forget') { remove(h); return [200, {}]; }
    if (b.do === 'add') {
      if (over(ip, 'miss', now, false)) return [429, { error: 'busy' }];
      const f = codes.get(cleanCode(b.code));
      if (!f) { over(ip, 'miss', now); return [404, { error: 'code' }]; }
      if (f === p) return [400, { error: 'self' }];
      if (!p.friends.includes(f.id)) {
        if (p.friends.length >= MAX_FRIENDS || f.friends.length >= MAX_FRIENDS) return [409, { error: 'full' }];
        p.friends.push(f.id); f.friends.push(p.id); save();
      }
      return [200, view(p)];
    }
    if (b.do === 'drop') { const f = ids.get(b.id); if (f) { part(p, f); save(); } return [200, view(p)]; }
    return [400, { error: 'do' }];
  }
  tidy(Date.now());
  return { ask, tidy, flush, size: () => all.size };
}
module.exports = { open, cleanName, cleanGot };
