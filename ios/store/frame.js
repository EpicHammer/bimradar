#!/usr/bin/env node
/* App Store pictures: the simulator's screens (shots.sh) with a headline above.
   node ios/store/frame.js <folder with the screens> <out folder>
   Needs Chrome or Edge, zero npm dependencies. 1320 x 2868 PNG without transparency, as Apple wants it. */
'use strict';
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { spawnSync } = require('node:child_process');
const [src, out] = process.argv.slice(2).map(p => path.resolve(p));
const BROWSER = [process.env.BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome'].find(p => p && fs.existsSync(p));
const W = 1320, H = 2868, esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const page = (pic, [head, sub], dark) => `<!doctype html><meta charset="utf-8"><style>
  * { box-sizing: border-box; margin: 0; } html { width: ${W}px; height: ${H}px; overflow: hidden; }
  body { width: ${W}px; height: ${H}px; overflow: hidden; position: relative; text-align: center; padding: 150px 80px 0;
    font-family: -apple-system, "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif;
    color: ${dark ? '#f2f4f7' : '#fff'}; background: ${dark ? 'linear-gradient(170deg,#1b2333,#0b0d11)' : 'linear-gradient(170deg,#3d8bff,#1256d6)'}; }
  h1 { font-size: 104px; line-height: 1.08; font-weight: 700; letter-spacing: -2px; text-wrap: balance; }
  p { font-size: 50px; line-height: 1.3; margin-top: 30px; opacity: .92; text-wrap: balance; }
  div { position: absolute; left: 110px; width: 1100px; top: 610px; border-radius: 128px; padding: 18px; background: #0b0d10; box-shadow: 0 50px 120px rgba(0,0,0,.38), 0 0 0 3px rgba(255,255,255,.16); }
  img { display: block; width: 100%; border-radius: 112px; }
</style><h1>${esc(head)}</h1><p>${esc(sub)}</p><div><img src="data:image/png;base64,${pic}"></div>`;
if (require.main === module) {
  fs.mkdirSync(out, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'frame-'));
  for (const lang of ['de', 'en']) for (const s of require('./scenes.js')) {
    const name = lang + '-' + s.id, html = path.join(tmp, name + '.html'), png = path.join(out, name + '.png');
    fs.writeFileSync(html, page(fs.readFileSync(path.join(src, name + '.png')).toString('base64'), s[lang], s.look === 'dark'));
    spawnSync(BROWSER, ['--headless=new', '--no-first-run', '--hide-scrollbars', '--user-data-dir=' + path.join(tmp, 'p'), `--window-size=${W},${H}`,
      '--default-background-color=000000ff', '--screenshot=' + png, 'file:///' + html.replace(/\\/g, '/')], { stdio: 'ignore', timeout: 60000 });
    const b = fs.readFileSync(png);
    if (b.readUInt32BE(16) !== W || b.readUInt32BE(20) !== H) throw new Error(name + ': wrong size');
    if (b[25] !== 2) throw new Error(name + ': has transparency');
    console.log(png);
  }
}
