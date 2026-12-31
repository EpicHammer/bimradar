// The Google Play pictures from a simulated Android phone: node android/store/shots.js <app.apk> <out folder>
// Same scenes as for the App Store (ios/store/scenes.js); frame.js puts the headlines above.
// The language is the phone's (PART=de or en); ONLY='3-stop 4-trip' takes just those.
'use strict';
const fs = require('fs'), scenes = require('../../ios/store/scenes.js'), phone = require('../phone.js');
const { adb, tryAdb, sleep, ask, page, tap, open, prepare } = phone, [apk, out] = process.argv.slice(2);
const only = (process.env.ONLY || '').split(/\s+/).filter(Boolean), lang = process.env.PART || 'de';
const demo = (...a) => tryAdb('shell', 'am', 'broadcast', '-a', 'com.android.systemui.demo', '-e', 'command', ...a);
// a tidy status bar with the real time, which is the one the departures go by
function statusBar() {
  adb('shell', 'settings', 'put', 'global', 'sysui_demo_allowed', '1');
  demo('enter'); demo('notifications', '-e', 'visible', 'false');
  demo('battery', '-e', 'level', '100', '-e', 'plugged', 'false');
  demo('network', '-e', 'wifi', 'show', '-e', 'level', '4', '-e', 'fully', 'true');
  demo('clock', '-e', 'hhmm', adb('shell', 'date', '+%H%M').trim());
}
// the page itself asks for a rough position, which this phone has only once somebody has asked for an exact one
const locate = `return await new Promise(ok => navigator.geolocation.getCurrentPosition(() => ok('there'), e => ok(e.message), { timeout: 20000, enableHighAccuracy: true }))`;
const start = async query => {
  adb('shell', 'am', 'force-stop', 'com.android.chrome');      // else the page of the scene before is still there
  open('https://bimradar.at/?' + query);
  const p = await page(query); if (!p) throw new Error('the page did not open'); return p;
};
// every picture knows where the phone is. Chrome writes the yes down only some seconds
// later, or when it goes to the background: closed before that, it asks again
async function startAllowed(query) {
  for (let i = 0; ; i++) {
    const p = await start(query);
    if (await ask(p, `return (await navigator.permissions.query({ name: 'geolocation' })).state`, 20) === 'granted') {
      // the page asks once, at its start, and only roughly: have a position ready, then start it anew
      const got = await ask(p, locate, 30); if (got !== 'there') console.log('location: ' + got);
      await ask(p, 'setTimeout(() => location.reload(), 100)', 10); await sleep(3000);
      return await page(query) || p;
    }
    if (i === 3) throw new Error('the location is not allowed');
    tap(/^(Allow while visiting the site|Beim Besuch der Website zulassen)$/i, 40).catch(() => {});
    console.log('location: ' + await ask(p, locate, 60));
    adb('shell', 'input', 'keyevent', 'KEYCODE_HOME'); await sleep(12000);
  }
}

(async () => {
  fs.mkdirSync(out, { recursive: true });
  // Hauptplatz, like the iPhone's; the size is the one the picture has room for
  prepare({ apk, out, size: '960x1520', density: 310, lat: 47.0710, lon: 15.4384 });
  let bad = 0;
  for (const s of scenes) {
    const name = lang + '-' + s.id; if (only.length && !only.includes(s.id)) continue;
    let answer = 'no answer';
    for (let i = 0; i < 2 && answer !== '{}'; i++) try {        // a second try: the phone is slow, and now and then too slow
      adb('shell', 'cmd', 'uimode', 'night', s.look === 'dark' ? 'yes' : 'no');
      const p = await startAllowed(s.query);
      const done = ask(p, s.go, 200);
      if (s.id === '3-stop') tap(/^(Allow|Zulassen)$/i, 60).catch(() => {});      // may BimRadar send notifications
      answer = await done;
      const is = await ask(p, 'return document.documentElement.lang', 20); if (is !== lang) answer = 'the page is in ' + is;
    } catch (e) { answer = e.message; }
    statusBar(); await sleep(1500); phone.shot(out, name);
    console.log(name, answer); if (answer !== '{}') bad = 1;
  }
  phone.keepLog(out); process.exit(bad);
})().catch(e => { console.error(e); try { phone.shot(out, '0-error'); phone.keepLog(out); } catch (x) {} process.exit(1); });
