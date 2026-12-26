// The Google Play pictures from a simulated Android phone: node android/store/shots.js <app.apk> <out folder>
// Same scenes as for the App Store (ios/store/scenes.js); frame.js puts the headlines above.
// ONLY='3-stop 4-trip' takes just those, PART=de just one language.
'use strict';
const fs = require('fs'), scenes = require('../../ios/store/scenes.js'), phone = require('../phone.js');
const { adb, tryAdb, sleep, ask, page, tap, open, prepare } = phone, [apk, out] = process.argv.slice(2);
const only = (process.env.ONLY || '').split(/\s+/).filter(Boolean);
const demo = (...a) => tryAdb('shell', 'am', 'broadcast', '-a', 'com.android.systemui.demo', '-e', 'command', ...a);
// a tidy status bar with the real time, which is the one the departures go by
function statusBar() {
  adb('shell', 'settings', 'put', 'global', 'sysui_demo_allowed', '1');
  demo('enter'); demo('notifications', '-e', 'visible', 'false');
  demo('battery', '-e', 'level', '100', '-e', 'plugged', 'false');
  demo('network', '-e', 'wifi', 'show', '-e', 'level', '4', '-e', 'fully', 'true');
  demo('clock', '-e', 'hhmm', adb('shell', 'date', '+%H%M').trim());
}
const start = async query => {
  adb('shell', 'am', 'force-stop', 'com.android.chrome');      // else the page of the scene before is still there
  open('https://bimradar.at/?' + query);
  const p = await page(query); if (!p) throw new Error('the page did not open'); return p;
};

(async () => {
  fs.mkdirSync(out, { recursive: true });
  // Hauptplatz, like the iPhone's; the size is the one the picture has room for
  prepare({ apk, out, size: '960x1520', density: 350, lat: 47.0710, lon: 15.4384 });
  open('https://bimradar.at/?nearby=1'); await tap(/^(Allow while visiting the site|Allow this time|Allow|Beim Besuch der Website zulassen|Zulassen)$/i, 60);
  let bad = 0;
  for (const lang of process.env.PART ? [process.env.PART] : ['de', 'en']) for (const s of scenes) {
    const name = lang + '-' + s.id; if (only.length && !only.includes(s.id)) continue;
    let answer = 'no answer';
    for (let i = 0; i < 2 && answer !== '{}'; i++) try {        // a second try: the phone is slow, and now and then too slow
      adb('shell', 'cmd', 'uimode', 'night', s.look === 'dark' ? 'yes' : 'no');
      let p = await start(s.query);
      if (await ask(p, `const was = document.documentElement.lang; localStorage.setItem('bm_lang', '${lang}'); return was`, 60) !== lang) { await sleep(3000); p = await start(s.query); }
      const done = ask(p, s.go, 280);
      if (s.id === '3-stop') tap(/^(Allow|Zulassen)$/i, 60).catch(() => {});      // may BimRadar send notifications
      answer = await done;
    } catch (e) { answer = e.message; }
    statusBar(); await sleep(1500); phone.shot(out, name);
    console.log(name, answer); if (answer !== '{}') bad = 1;
  }
  phone.keepLog(out); process.exit(bad);
})().catch(e => { console.error(e); try { phone.shot(out, '0-error'); phone.keepLog(out); } catch (x) {} process.exit(1); });
