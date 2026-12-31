// Runs the built app on a simulated Android phone: node android/check.js <app.apk> <out folder>
'use strict';
const { execFile } = require('child_process'), fs = require('fs'), path = require('path'), phone = require('./phone.js');
const { ID, adb, tryAdb, sleep, until, ask, page, tap, crash, open, prepare } = phone, [apk, out] = process.argv.slice(2);
const shot = name => phone.shot(out, name), keepLog = () => phone.keepLog(out);
fs.mkdirSync(out, { recursive: true });

(async () => {
  const r = {};
  // Tegetthoffplatz: at a big stop everything on the board leaves too soon for a reminder
  r.geo = prepare({ apk, out, size: '720x1600', density: 280, lat: 47.0767, lon: 15.4579 });
  r.chrome = (/versionName=(\S+)/.exec(adb('shell', 'dumpsys', 'package', 'com.android.chrome')) || [])[1];
  r.links = tryAdb('shell', 'pm', 'get-app-links', '--user', '0', ID).replace(/\s+/g, ' ').replace(/Signatures: \S+/, '').trim();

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
  need(r.collection === 'flex,true,9,function', 'the collection is there');
  need(r.language && r.language[1] === 'de', 'German on a German phone');
  need(r.headerHidden === true && r.installOffer === false, 'no website parts');
  need(r.size && r.size[2] <= r.size[0], 'nothing sticks out sideways');
  process.exit(bad.length ? 1 : 0);
})().catch(e => { console.error(e); try { shot('0-error'); keepLog(); } catch (x) {} process.exit(1); });
