// The simulated Android phone, for check.js and store/shots.js: talks to it through
// adb and to the page through Chrome's debugging port.
'use strict';
const { execFile, execFileSync } = require('child_process'), fs = require('fs'), path = require('path');
const ID = 'at.bimradar.app', LAUNCHER = ID + '/com.google.androidbrowserhelper.trusted.LauncherActivity';
const adb = (...a) => execFileSync('adb', a, { encoding: 'utf8', timeout: 120000, maxBuffer: 1 << 26 });
const tryAdb = (...a) => { try { return adb(...a); } catch (e) { return ''; } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (f, s) => { for (const end = Date.now() + s * 1000; Date.now() < end; await sleep(500)) { const v = await f(); if (v) return v; } return null; };
const shot = (out, name) => fs.writeFileSync(path.join(out, name + '.png'), execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 1 << 26 }));

// one question to a page: what the async function body `js` returns
function ask(target, js, s) {
  return new Promise((ok, bad) => {
    const ws = new WebSocket(target.webSocketDebuggerUrl), t = setTimeout(() => { ws.close(); bad(new Error('no answer after ' + s + ' s')); }, s * 1000);
    ws.onerror = () => { clearTimeout(t); bad(new Error('no connection to the page')); };
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate',
      params: { expression: '(async () => {' + js + '\n})()', awaitPromise: true, returnByValue: true, userGesture: true } }));
    ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id !== 1) return; clearTimeout(t); ws.close();
      const r = d.result || {}; r.exceptionDetails || d.error ? bad(new Error(JSON.stringify(r.exceptionDetails || d.error))) : ok(r.result.value); };
  });
}
const keepLog = out => fs.writeFileSync(path.join(out, 'logcat.txt'), tryAdb('logcat', '-d').split('\n').filter(l => /bimradar|chrom|TWA|TrustedWeb|AndroidRuntime| cr_/i.test(l)).join('\n'));
const page = query => until(async () => {
  try { return (await (await fetch('http://127.0.0.1:9222/json/list')).json()).find(t => t.type === 'page' && t.url.startsWith('https://bimradar.at/') && t.url.includes(query)); } catch (e) { return null; }
}, 60);
// taps what a person would tap in a dialog of the phone or of Chrome
async function tap(what, s) {
  return !!await until(async () => {
    tryAdb('shell', 'uiautomator', 'dump', '/sdcard/ui.xml');
    const node = [...tryAdb('shell', 'cat', '/sdcard/ui.xml').matchAll(/<node [^>]*>/g)].map(m => m[0]).find(n => what.test((/ text="([^"]*)"/.exec(n) || [])[1] || ''));
    const b = node && /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node);
    if (b) adb('shell', 'input', 'tap', String((+b[1] + +b[3]) / 2 | 0), String((+b[2] + +b[4]) / 2 | 0));
    return !!b;
  }, s);
}
// a crash of the app itself, in the words of Android's log
const crash = () => { const l = tryAdb('logcat', '-d', '-s', 'AndroidRuntime:E').split('\n'), i = l.findIndex(x => x.includes('Process: ' + ID)); return i < 0 ? null : l.slice(i, i + 40).filter(x => /Process:|Exception/.test(x)).join('\n'); };
const open = url => adb('shell', 'am', 'start', '-W', '-n', LAUNCHER, ...(url ? ['-a', 'android.intent.action.VIEW', '-d', "'" + url + "'"] : []));

// a phone ready to be tapped, standing at lat, lon, with the app on it
function prepare({ apk, out, size, density, lat, lon }) {
  // Chrome without its welcome screens. The site vouches for the signed app from
  // Google Play only, so the test build needs that one check switched off.
  const flags = path.join(out, 'chrome-command-line');
  fs.writeFileSync(flags, '_ --disable-fre --no-first-run --no-default-browser-check --disable-digital-asset-link-verification-for-url="https://bimradar.at"\n');
  adb('push', flags, '/data/local/tmp/chrome-command-line'); adb('shell', 'chmod', '644', '/data/local/tmp/chrome-command-line'); fs.unlinkSync(flags);
  adb('shell', 'am', 'set-debug-app', '--persistent', 'com.android.chrome');
  for (const p of ['ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION', 'POST_NOTIFICATIONS']) tryAdb('shell', 'pm', 'grant', 'com.android.chrome', 'android.permission.' + p);
  tryAdb('shell', 'settings', 'put', 'secure', 'location_mode', '3');
  // the phone draws without a graphics card: fewer pixels, no animations, and no
  // "Pixel Launcher is not responding" on top of what is to be tapped
  adb('shell', 'wm', 'size', size); adb('shell', 'wm', 'density', String(density));
  adb('shell', 'settings', 'put', 'global', 'hide_error_dialogs', '1');
  for (const a of ['window_animation_scale', 'transition_animation_scale', 'animator_duration_scale']) adb('shell', 'settings', 'put', 'global', a, '0');
  tryAdb('shell', 'cmd', 'location', 'set-location-enabled', 'true');
  // A real phone keeps measuring; one single position is gone before Chrome asks for it
  const fix = ['emu', 'geo', 'fix', String(lon), String(lat), '360', '8'], geo = tryAdb(...fix).trim();
  setInterval(() => execFile('adb', fix, () => {}), 3000).unref();
  adb('install', '-r', apk);
  // Android, too, asks the site whether the app belongs to it, and names the app to
  // Chrome only then. For this test build it is said by hand, like the flag above.
  tryAdb('shell', 'pm', 'set-app-links', '--package', ID, '1', 'bimradar.at');
  tryAdb('shell', 'pm', 'set-app-links-user-selection', '--user', '0', '--package', ID, 'true', 'bimradar.at');
  adb('forward', 'tcp:9222', 'localabstract:chrome_devtools_remote');
  return geo;
}
module.exports = { ID, adb, tryAdb, sleep, until, shot, ask, keepLog, page, tap, crash, open, prepare };
