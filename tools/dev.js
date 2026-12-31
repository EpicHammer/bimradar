#!/usr/bin/env node
/* Runs the app on this computer with live data:

    node tools/dev.js          then open http://localhost:8080

The files come from this folder. Vehicles, departures, stops and trips are
fetched from bimradar.at, because the timetable interface needs an access of
its own. Reminders are not passed on. Zero npm dependencies (Node >= 18). */
'use strict';
const http = require('node:http'), fs = require('node:fs'), path = require('node:path');
const ROOT = path.join(__dirname, '..'), PORT = +process.argv[2] || 8080, LIVE = 'https://bimradar.at';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css',
  '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.txt': 'text/plain', '.pdf': 'application/pdf' };

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, LIVE);
    if (url.pathname.startsWith('/api/')) {
      const trip = req.method === 'POST' && url.pathname === '/api/trip';
      if (req.method !== 'GET' && !trip) { res.writeHead(405); return res.end(); }
      const body = [];
      if (trip) for await (const c of req) body.push(c);
      const r = await fetch(LIVE + url.pathname + url.search, { signal: AbortSignal.timeout(25000),
        ...(trip ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: Buffer.concat(body) } : {}) });
      res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'application/json', 'Cache-Control': 'no-store' });
      return res.end(Buffer.from(await r.arrayBuffer()));
    }
    const file = path.join(ROOT, decodeURIComponent(url.pathname), url.pathname.endsWith('/') ? 'index.html' : '');
    if (!file.startsWith(ROOT + path.sep) || path.relative(ROOT, file).startsWith('.')) { res.writeHead(404); return res.end(); }
    const data = fs.readFileSync(file);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  } catch (e) { res.writeHead(e.code === 'ENOENT' || e.code === 'EISDIR' ? 404 : 502); res.end(); }
}).listen(PORT, '127.0.0.1', () => console.log('BimRadar on http://localhost:' + PORT));
