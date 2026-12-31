#!/usr/bin/env node
/* Google Play graphics: the phone's screens (shots.js) with a headline above,
   the icon and the wide picture on top of the store page.
   node android/store/frame.js <folder with the screens> <out folder>
   Needs Chrome or Edge, zero npm dependencies. What Google asks for: 9:16 without
   transparency, no phone around the screen, the headline on a fifth of the picture at most. */
'use strict';
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { spawnSync } = require('node:child_process');
const [src, out] = process.argv.slice(2).map(p => path.resolve(p));
const BROWSER = [process.env.BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome'].find(p => p && fs.existsSync(p));
const texts = require('./texts.json'), esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const uri = f => 'data:image/png;base64,' + fs.readFileSync(f).toString('base64');
const ART = uri(path.join(__dirname, '../../ios/BimRadar/Assets.xcassets/AppIcon.appiconset/AppIcon.png'));      // 1024 x 1024, to the edges
const base = (w, h) => `<!doctype html><meta charset="utf-8"><style>* { box-sizing: border-box; margin: 0; }
  html, body { width: ${w}px; height: ${h}px; overflow: hidden; position: relative; font-family: "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif; }`;

const picture = (pic, [head, sub], dark) => base(1080, 1920) + `
  body { text-align: center; padding: 78px 50px 0; color: ${dark ? '#f2f4f7' : '#fff'}; background: ${dark ? 'linear-gradient(170deg,#1b2333,#0b0d11)' : 'linear-gradient(170deg,#3d8bff,#1256d6)'}; }
  h1 { font-size: 80px; line-height: 1.1; font-weight: 700; letter-spacing: -1.5px; white-space: nowrap; }
  p { font-size: 39px; line-height: 1.3; margin-top: 18px; opacity: .94; white-space: nowrap; }
  img { position: absolute; left: 60px; top: 330px; width: 960px; height: 1520px; border-radius: 48px; box-shadow: 0 30px 80px rgba(0,0,0,.35); }
</style><h1>${esc(head)}</h1><p>${esc(sub)}</p><img src="${pic}">`;

// Google wants an icon that has transparency: a pixel in the corner, which its rounding cuts off anyway
const icon = base(512, 512) + `img { display: block; width: 512px; height: 512px; clip-path: polygon(1px 0, 100% 0, 100% 100%, 0 100%, 0 1px); }</style><img src="${ART}">`;

// the icon's picture on the right; its left edge drawn out to the left, with bushes and the rails going on
const K = 500 / 1024, X = 1024 - 500, y = v => v * K;
const bushes = (list, v) => list.map(([x, r]) => `<circle cx="${x}" cy="${y(v)}" r="${r}"/>`).join('');
const wide = t => base(1024, 500) + `
  .edge { position: absolute; left: 0; top: 0; width: ${X + 1}px; height: 500px; background: url(${ART}) 0 0 / ${500 * 600}px 500px; }
  .art { position: absolute; left: ${X}px; top: 0; width: 500px; height: 500px; }
  svg { position: absolute; inset: 0; } h1, p { position: absolute; left: 56px; color: #17304f; }
  h1 { top: 92px; font-size: 96px; font-weight: 750; letter-spacing: -2.5px; line-height: 1; } p { top: 206px; font-size: 36px; font-weight: 600; line-height: 1.25; }
</style><div class="edge"></div><img class="art" src="${ART}">
<svg width="1024" height="500" viewBox="0 0 1024 500">
  <g fill="#5b8f4d">${bushes([[30, 46], [118, 38], [205, 50], [300, 40], [388, 48], [462, 34], [500, 24]], 800)}</g>
  <g fill="#336b4b">${bushes([[-6, 44], [72, 36], [150, 46], [246, 38], [334, 44], [424, 40], [494, 30]], 862)}</g>
  <rect y="${y(875)}" width="${X}" height="80" fill="#d6cbbb"/>
  <path d="M${X - 95} ${y(875)} L${X + 1} ${y(894)} V${y(901)} Z" fill="#1c2c41"/>
</svg><h1>BimRadar</h1><p>${esc(t.graphic).replace('\n', '<br>')}</p>`;

function render(html, w, h, png, clear) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'play-')), f = path.join(tmp, 'p.html'); fs.writeFileSync(f, html);
  spawnSync(BROWSER, ['--headless=new', '--no-first-run', '--hide-scrollbars', '--force-device-scale-factor=1', '--user-data-dir=' + path.join(tmp, 'p'), `--window-size=${w},${h}`,
    '--default-background-color=' + (clear ? '00000000' : '000000ff'), '--screenshot=' + png, 'file:///' + f.replace(/\\/g, '/')], { stdio: 'ignore', timeout: 60000 });
  const b = fs.readFileSync(png);
  if (b.readUInt32BE(16) !== w || b.readUInt32BE(20) !== h) throw new Error(png + ': wrong size');
  if (b[25] !== (clear ? 6 : 2)) throw new Error(png + ': transparency is not as Google wants it');
  console.log(png, Math.round(b.length / 1024) + ' KB');
}
if (require.main === module) {
  fs.mkdirSync(out, { recursive: true });
  render(icon, 512, 512, path.join(out, 'icon-512.png'), true);
  for (const lang of ['de', 'en']) {
    render(wide(texts[lang]), 1024, 500, path.join(out, lang + '-0-top.png'));
    for (const s of require('../../ios/store/scenes.js').filter(s => !s.only)) {
      const f = path.join(src, lang + '-' + s.id + '.png');
      if (fs.existsSync(f)) render(picture(uri(f), s[lang], s.look === 'dark'), 1080, 1920, path.join(out, lang + '-' + s.id + '.png')); else console.log('missing: ' + f);
    }
  }
}
