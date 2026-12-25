#!/usr/bin/env node
/* BimRadar: which of CARTO's 3D houses to hide under our 3D landmarks.
                                                   node tools/carto_hide.js

WHY THIS EXISTS. The hand-built landmarks (three.js) sit where CARTO's basemap
has the same buildings; CARTO's grey copies must go, their neighbours must stay.
Since November 2026 CARTO's tiles come from Protomaps: at zoom 15 every building
is a feature of its own, and its id is the OSM id (2 * 2^44 + way, 3 * 2^44 +
relation). At zoom 14 buildings are still merged into groups, so the app draws
the 3D houses from zoom 15 on only.

INPUT  index.html: every landmark part polygon registered in LMK_OCC (local
       metres around each landmark's lng/lat), plus SEED ways below.
OUTPUT data/carto_hide.json: { ids: [...] }.
Re-run after adding or moving a landmark. Zero dependencies (Node >= 18). */
'use strict';
const fs = require('node:fs'), path = require('node:path'), zlib = require('node:zlib'), vm = require('node:vm');
const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'data', 'carto_hide.json');
const Z = 15;
// Hand-picked OSM ways that do not sit inside a registered polygon (Murinsel
// pavilions, parts of the Burg, towers, ...). They only count within SEED_REACH m
// of a landmark part.
const SEED = [122074496,23786584,1445223691,1445223692,1445223693,82754770,189669884,189671729,189671731,189671732,189671733,189671734,
  189671735,189671736,189671737,189671738,189671739,189671740,189671741,189671742,189673812,189673813,189673814,189673815,189674865,
  189674866,189674867,190442413,190442414,86174340,385927810,1445223695,38163212,588711028,588711029,588711030,98928218,86174338,
  84579393,84579409,29714926,29714804,29714669,163983629,29715115,30168156,984935018,84579396,85081251,82226336,29983017,29983018,
  4399927,8143951,75042781,1039587147,171711442,1039587145,81631019,444511608,27561430,121500989,85220561,85220602,85220632,217654998,
  180107499,179416834,180107500,193651723,192602324,192602325,192602326,192602327,354342549,354636665,354354006,2395973,
  585330090, 588660663, 588660660, 588660662];   // Franziskaner + Stadtpfarr towers, Opera roof pyramids (2026-10)
const SEED_REACH = 40;
const COVERED = 0.4;              // share of a building inside our model from which on it is the landmark's copy

// ---------------- landmark polygons from index.html ----------------
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').replace(/\r\n/g, '\n');
const script = html.slice(html.lastIndexOf('<script>') + 8, html.lastIndexOf('</script>'));
// evaluate the LMK_OCC.push(...) block; any constant it names is looked up in
// the script and evaluated on demand (literals only - arrays of numbers/objects)
const declOf = name => {
  const m = script.match(new RegExp('const ' + name + ' = ([\\[{])'));
  if (!m) throw new Error('no literal const ' + name);
  const open = m[1], close = open === '[' ? ']' : '}', st = m.index + m[0].length - 1; let d = 0;
  for (let k = st; k < script.length; k++) { if (script[k] === open) d++; else if (script[k] === close && --d === 0) return script.slice(st, k + 1); }
};
const ctx = vm.createContext({});
const regStart = script.indexOf('LMK_OCC.push(');
const regEnd = script.indexOf('\n            );', regStart);
const reg = 'LMK_OCC.push(' + script.slice(regStart + 'LMK_OCC.push('.length, regEnd) + ');';
let LMK;
for (let tries = 0; ; tries++) {
  try { LMK = vm.runInContext('(() => { const LMK_OCC = []; ' + reg + ' return LMK_OCC; })()', ctx); break; }
  catch (e) {
    const m = /^(\w+) is not defined/.exec(e.message);
    if (!m || tries > 400) throw e;
    vm.runInContext('var ' + m[1] + ' = ' + declOf(m[1]).replace(/\/\/[^\n]*/g, '') + ';', ctx);
  }
}
const parts = [];                                   // world-coordinate rings
for (const L of LMK) {
  const kx = 111320 * Math.cos(L.lat * Math.PI / 180);
  for (const p of L.polys) parts.push({ name: L.name, h: +p.h || 0, ring: p.p.map(([E, N]) => [L.lng + E / kx, L.lat + N / 110540]) });
}
const inRing = (x, y, R) => { let c = false; for (let i = 0, j = R.length - 1; i < R.length; j = i++) { const [xi, yi] = R[i], [xj, yj] = R[j]; if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) c = !c; } return c; };
const distM = (lng, lat, R) => {                    // metres from a point to a ring's edges
  const kx = 111320 * Math.cos(lat * Math.PI / 180); let b = Infinity;
  for (let i = 0, j = R.length - 1; i < R.length; j = i++) {
    const ax = (R[j][0] - lng) * kx, ay = (R[j][1] - lat) * 110540, bx = (R[i][0] - lng) * kx - ax, by = (R[i][1] - lat) * 110540 - ay;
    const L2 = bx * bx + by * by || 1, t = Math.max(0, Math.min(1, (-ax * bx - ay * by) / L2));
    b = Math.min(b, Math.hypot(ax + bx * t, ay + by * t));
  }
  return b;
};
const partAt = (lng, lat) => parts.find(p => inRing(lng, lat, p.ring));
const nearPart = (lng, lat, m) => parts.some(p => inRing(lng, lat, p.ring) || distM(lng, lat, p.ring) < m);

// ---------------- minimal MVT reader ----------------
function pbf(buf) {
  let p = 0;
  const varint = () => { let r = 0, s = 0, b; do { b = buf[p++]; r += (b & 0x7f) * 2 ** s; s += 7; } while (b & 0x80); return r; };
  return { get pos() { return p; }, set pos(v) { p = v; }, end: buf.length, varint,
    field() { const k = varint(); return [k >> 3, k & 7]; },
    bytes() { const l = varint(); const s = buf.subarray(p, p + l); p += l; return s; },
    skip(t) { if (t === 0) varint(); else if (t === 1) p += 8; else if (t === 2) p += varint(); else if (t === 5) p += 4; } };
}
function layers(buf) {
  const r = pbf(buf), out = [];
  while (r.pos < r.end) {
    const [f, t] = r.field();
    if (f !== 3) { r.skip(t); continue; }
    const lb = r.bytes(), q = pbf(lb), L = { name: '', keys: [], vals: [], feats: [], extent: 4096 };
    while (q.pos < q.end) {
      const [g, u] = q.field();
      if (g === 1) L.name = q.bytes().toString(); else if (g === 3) L.keys.push(q.bytes().toString());
      else if (g === 4) L.vals.push(value(q.bytes())); else if (g === 5) L.extent = q.varint();
      else if (g === 2) L.feats.push(q.bytes()); else q.skip(u);
    }
    out.push(L);
  }
  return out;
}
function value(buf) {
  const r = pbf(buf); let v = null;
  while (r.pos < r.end) {
    const [f, t] = r.field();
    if (f === 1) v = r.bytes().toString(); else if (f === 2) { v = buf.readFloatLE(r.pos); r.pos += 4; }
    else if (f === 3) { v = buf.readDoubleLE(r.pos); r.pos += 8; } else if (f === 4 || f === 5) v = r.varint();
    else if (f === 6) { const z = r.varint(); v = (z >> 1) ^ -(z & 1); } else if (f === 7) v = !!r.varint(); else r.skip(t);
  }
  return v;
}
function feature(L, buf) {
  const r = pbf(buf), F = { id: null, props: {}, rings: [] };
  while (r.pos < r.end) {
    const [f, t] = r.field();
    if (f === 1) F.id = r.varint();
    else if (f === 2) { const len = r.varint(), e = r.pos + len; while (r.pos < e) { const k = r.varint(), v = r.varint(); F.props[L.keys[k]] = L.vals[v]; } }
    else if (f === 4) {
      const len = r.varint(), e = r.pos + len; let x = 0, y = 0, ring = null;
      while (r.pos < e) {
        const c = r.varint(), cmd = c & 7, n = c >> 3;
        for (let i = 0; i < n && (cmd === 1 || cmd === 2); i++) {
          const dx = r.varint(), dy = r.varint(); x += (dx >> 1) ^ -(dx & 1); y += (dy >> 1) ^ -(dy & 1);
          if (cmd === 1) { ring = [[x, y]]; F.rings.push(ring); } else ring.push([x, y]);
        }
      }
    } else r.skip(t);
  }
  return F;
}
// ---------------- scan ----------------
(async () => {
  const get = async url => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try { const r = await fetch(url, { signal: AbortSignal.timeout(30000) }); if (r.ok) return Buffer.from(await r.arrayBuffer()); } catch (e) {}
    }
    throw new Error(url.split('?')[0] + ' failed');
  };
  // the address of the tiles comes from the style the app itself loads
  const key = /CARTO_KEY = '([^']+)'/.exec(script)[1];
  const style = JSON.parse(await get('https://basemaps.cartocdn.com/gl/positron-gl-style/style.json?key=' + key));
  const flat = style.layers.find(l => l.id === 'building');
  const tiles = style.sources[flat.source].tiles[0];

  const tx = lng => Math.floor((lng + 180) / 360 * 2 ** Z);
  const ty = lat => { const s = Math.sin(lat * Math.PI / 180); return Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 2 ** Z); };
  const want = new Set(), M = 0.0006;                // the tiles around every landmark part
  for (const p of parts) for (const [lng, lat] of p.ring) for (const dx of [-M, M]) for (const dy of [-M, M]) want.add(tx(lng + dx) + '/' + ty(lat + dy));

  const seen = new Map();                            // id -> { in, all, h, names, near }
  await Promise.all([...want].map(async t => {
    const [x, y] = t.split('/').map(Number);
    let buf = await get(tiles.replace('{z}', Z).replace('{x}', x).replace('{y}', y));
    if (buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf);
    const L = layers(buf).find(l => l.name === flat['source-layer']);
    if (L) for (const fb of L.feats) {
      const F = feature(L, fb);
      if (F.props.kind === 'address') continue;
      const geo = F.rings.map(ring => ring.map(([a, b]) => { const n = Math.PI - 2 * Math.PI * (y + b / L.extent) / 2 ** Z;
        return [(x + a / L.extent) / 2 ** Z * 360 - 180, 180 / Math.PI * Math.atan(Math.sinh(n))]; }));
      const S = seen.get(F.id) || seen.set(F.id, { in: 0, all: 0, h: F.props.height, names: new Set(), near: false }).get(F.id);
      const xs = geo.flat().map(p => p[0]), ys = geo.flat().map(p => p[1]);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), N = 24;
      if (!parts.some(p => p.ring.some(([a, b]) => a > x0 - M && a < x1 + M && b > y0 - M && b < y1 + M))) continue;
      for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
        const px = x0 + (i + 0.5) / N * (x1 - x0), py = y0 + (j + 0.5) / N * (y1 - y0);
        if (geo.reduce((c, R) => c !== inRing(px, py, R), false) === false) continue;
        S.all++; const p = partAt(px, py); if (p) { S.in++; S.names.add(p.name); }
      }
      S.near = S.near || nearPart((x0 + x1) / 2, (y0 + y1) / 2, SEED_REACH);
    }
  }));

  const osm = id => id >= 2 ** 44 * 2 ? id % 2 ** 44 : id, seed = new Set(SEED);
  const hide = [], left = [];
  for (const [id, S] of seen) {
    const share = S.all ? S.in / S.all : 0;
    if (share >= COVERED || (seed.has(osm(id)) && S.near)) hide.push(id);
    else if (share > 0.1) left.push(osm(id) + ' (' + Math.round(share * 100) + ' % in ' + [...S.names].join(', ') + ', ' + (S.h == null ? 'no height' : S.h + ' m') + ')');
  }
  fs.writeFileSync(OUT, JSON.stringify({ generated: new Date().toISOString().slice(0, 10), source: 'CARTO ' + flat['source-layer'] + ' z' + Z,
    note: 'written by tools/carto_hide.js - do not edit', ids: hide.sort((a, b) => a - b) }));
  console.log('tiles', want.size, '| buildings', seen.size, '| landmark parts', parts.length, '| hidden', hide.length, '|', fs.statSync(OUT).size, 'bytes');
  const bare = [...new Set(parts.map(p => p.name))].filter(n => !hide.some(id => seen.get(id).names.has(n)));
  if (bare.length) console.log('landmarks without a hidden copy:', bare.join(', '));
  if (left.length) console.log('kept, partly under a landmark:\n  ' + left.join('\n  '));
})().catch(e => { console.error(e); process.exit(1); });
