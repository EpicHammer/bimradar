// Runs the built app on a simulated Android phone: node android/check.js <app.apk> <out folder>
// Talks to the phone through adb and to the page through Chrome's debugging port.
'use strict';
const { execFile, execFileSync } = require('child_process'), fs = require('fs'), path = require('path');
const [apk, out] = process.argv.slice(2), ID = 'at.bimradar.app', LAUNCHER = ID + '/com.google.androidbrowserhelper.trusted.LauncherActivity';
fs.mkdirSync(out, { recursive: true });
const adb = (...a) => execFileSync('adb', a, { encoding: 'utf8', timeout: 120000, maxBuffer: 1 << 26 });
const tryAdb = (...a) => { try { return adb(...a); } catch (e) { return ''; } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (f, s) => { for (const end = Date.now() + s * 1000; Date.now() < end; await sleep(500)) { const v = await f(); if (v) return v; } return null; };
const shot = name => fs.writeFileSync(path.join(out, name + '.png'), execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 1 << 26 }));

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
const keepLog = () => fs.writeFileSync(path.join(out, 'logcat.txt'), tryAdb('logcat', '-d').split('\n').filter(l => /bimradar|chrom|TWA|TrustedWeb|AndroidRuntime| cr_/i.test(l)).join('\n'));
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

(async () => {
  const r = {};
  // Chrome without its welcome screens. The site vouches for the signed app from
  // Google Play only, so the test build needs that one check switched off.
  const flags = path.join(out, 'chrome-command-line');
  fs.writeFileSync(flags, '_ --disable-fre --no-first-run --no-default-browser-check --disable-digital-asset-link-verification-for-url="https://bimradar.at"\n');
  adb('push', flags, '/data/local/tmp/chrome-command-line'); adb('shell', 'chmod', '644', '/data/local/tmp/chrome-command-line'); fs.unlinkSync(flags);
  adb('shell', 'am', 'set-debug-app', '--persistent', 'com.android.chrome');
  r.chrome = (/versionName=(\S+)/.exec(adb('shell', 'dumpsys', 'package', 'com.android.chrome')) || [])[1];
  for (const p of ['ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION', 'POST_NOTIFICATIONS']) tryAdb('shell', 'pm', 'grant', 'com.android.chrome', 'android.permission.' + p);
  tryAdb('shell', 'settings', 'put', 'secure', 'location_mode', '3');
  // the phone draws without a graphics card: fewer pixels, no animations, and no
  // "Pixel Launcher is not responding" on top of what is to be tapped
  adb('shell', 'wm', 'size', '720x1600'); adb('shell', 'wm', 'density', '280');
  adb('shell', 'settings', 'put', 'global', 'hide_error_dialogs', '1');
  for (const a of ['window_animation_scale', 'transition_animation_scale', 'animator_duration_scale']) adb('shell', 'settings', 'put', 'global', a, '0');
  tryAdb('shell', 'cmd', 'location', 'set-location-enabled', 'true');
  // Tegetthoffplatz: at a big stop everything on the board leaves too soon for a reminder.
  // A real phone keeps measuring; one single position is gone before Chrome asks for it
  r.geo = tryAdb('emu', 'geo', 'fix', '15.4579', '47.0767', '360', '8').trim();
  setInterval(() => execFile('adb', ['emu', 'geo', 'fix', '15.4579', '47.0767', '360', '8'], () => {}), 3000).unref();
  adb('install', '-r', apk);
  // Android, too, asks the site whether the app belongs to it, and names the app to
  // Chrome only then. For this test build it is said by hand, like the flag above.
  tryAdb('shell', 'pm', 'set-app-links', '--package', ID, '1', 'bimradar.at');
  tryAdb('shell', 'pm', 'set-app-links-user-selection', '--user', '0', '--package', ID, 'true', 'bimradar.at');
  r.links = tryAdb('shell', 'pm', 'get-app-links', '--user', '0', ID).replace(/\s+/g, ' ').replace(/Signatures: \S+/, '').trim();
  adb('forward', 'tcp:9222', 'localabstract:chrome_devtools_remote');

  // its first minutes are busy ones: go on once it has calmed down
  r.calm = await until(() => +adb('shell', 'cat', '/proc/loadavg').split(' ')[0] < 8, 60);
  adb('logcat', '-c');
  open('https://bimradar.at/?nearby=1'); await sleep(3000);
  if (crash()) throw new Error('the app crashed:\n' + crash());
  r.allowed = await tap(/^(Allow while visiting the site|Allow this time|Allow|Beim Besuch der Website zulassen|Zulassen)$/i, 60);
  let home = await page('nearby=1');
  if (!home) { shot('0-nothing'); keepLog(); throw new Error('the page did not open'); }
  // does a position reach the page? If the emulator's own does not, put one in by hand
  const where = `return await new Promise(ok => navigator.geolocation.getCurrentPosition(p => ok('position'), e => ok('none: ' + e.code + ' ' + e.message), { timeout: 12000, enableHighAccuracy: true }))`;
  r.position = [await ask(home, where, 20).catch(e => e.message)];
  if (r.position[0] !== 'position') {
    fs.writeFileSync(path.join(out, 'location.txt'), tryAdb('shell', 'dumpsys', 'location'));
    tryAdb('shell', 'appops', 'set', 'com.android.shell', 'android:mock_location', 'allow');
    for (const p of ['gps', 'fused', 'network']) for (const c of [['add-test-provider', p], ['set-test-provider-enabled', p, 'true']]) r.position.push(p + ' ' + tryAdb('shell', 'cmd', 'location', 'providers', ...c).trim());
    const put = () => { for (const p of ['gps', 'fused', 'network']) execFile('adb', ['shell', 'cmd', 'location', 'providers', 'set-test-provider-location', p, '--location', '47.0767,15.4579', '--accuracy', '8'], () => {}); };
    put(); setInterval(put, 3000).unref(); await sleep(4000);
    r.position.push(await ask(home, where, 20).catch(e => e.message));
    fs.writeFileSync(path.join(out, 'location2.txt'), tryAdb('shell', 'dumpsys', 'location'));
    adb('shell', 'am', 'force-stop', 'com.android.chrome'); open('https://bimradar.at/?nearby=1'); home = await page('nearby=1');   // the page asks once, at its start
  }
  const js = fs.readFileSync(path.join(__dirname, 'selfcheck.js'), 'utf8');
  const steps = js.split(/^\/\/ ---- .*$/m);
  try { Object.assign(r, JSON.parse(await ask(home, steps[0] + steps[1], 200))); } catch (e) { r.error1 = e.message; }
  shot('1-nearby');

  // the bell: Android asks once whether BimRadar may send notifications
  const belled = ask(home, steps[0] + steps[2], 90).then(v => Object.assign(r, JSON.parse(v)), e => { r.error2 = e.message; });
  r.askedBy = await until(() => (/permission/i.test(tryAdb('shell', 'dumpsys', 'activity', 'top')) ? 'phone' : null), 15);
  shot('2-may-i');
  r.tapped = await tap(/^(Allow|Zulassen)$/i, 25);
  await belled;
  // who shows it: the notification has to belong to BimRadar, not to Chrome
  r.shownBy = await until(() => (/NotificationRecord\([^)]*pkg=(at\.bimradar\.app)/.exec(tryAdb('shell', 'dumpsys', 'notification', '--noredact')) || [])[1], 20);
  adb('shell', 'cmd', 'statusbar', 'expand-notifications'); await sleep(2500); shot('3-notification'); adb('shell', 'cmd', 'statusbar', 'collapse');

  open('https://bimradar.at/?lat=47.0690&lon=15.4405&z=15.6'); await page('z=15.6'); await sleep(25000); shot('4-map');
  adb('shell', 'cmd', 'uimode', 'night', 'yes'); await sleep(9000); shot('5-dark');
  adb('shell', 'cmd', 'uimode', 'night', 'no');
  adb('shell', 'input', 'keyevent', 'KEYCODE_HOME'); await sleep(2000); shot('6-home');

  r.crash = crash(); keepLog();
  fs.writeFileSync(path.join(out, 'check.json'), JSON.stringify(r, null, 1));
  console.log(JSON.stringify(r, null, 1));
  const bad = [], need = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) bad.push(what); };
  need(!r.crash, 'no crash');
  need(r.fullScreen === true, 'full screen, no address bar');
  need(r.vehicles > 0, 'vehicles on the map');
  need(r.map === true, 'the map has drawn');
  need(r.landmarks === true, '3D code loads');
  need(r.houses > 0, 'the houses stand in 3D');
  need(r.trip > 0, 'a trip is found');
  need(String(r.location) === '47.077,15.458', 'location');
  need(r.departures > 0, 'departures nearby');
  need(r.bell && r.bell[0] === true, 'the bell sets a reminder');
  need(r.removed === true, 'a reminder can be removed');
  need(r.shownBy === ID, 'a notification comes from BimRadar, not from Chrome');
  need(r.language && r.language[1] === 'de', 'German on a German phone');
  need(r.headerHidden === true && r.installOffer === false, 'no website parts');
  need(r.size && r.size[2] <= r.size[0], 'nothing sticks out sideways');
  process.exit(bad.length ? 1 : 0);
})().catch(e => { console.error(e); try { shot('0-error'); keepLog(); } catch (x) {} process.exit(1); });
