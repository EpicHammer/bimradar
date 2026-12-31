#!/bin/bash
# Runs the built app on a simulated iPhone: ios/check.sh <BimRadar.app> <out folder>
set -euo pipefail
app="$1"; out="$2"; id=at.bimradar.app; here="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$out"
sim=booted
xcrun simctl bootstatus "$SIM" -b >/dev/null
xcrun simctl location $sim set 47.0676,15.4418
xcrun simctl status_bar $sim override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 || true
start() { xcrun simctl launch --terminate-running-process $sim $id -AppleLanguages "($1)" -AppleLocale "$2"; }
answer() { for _ in $(seq 1 "$1"); do [ -f "$data/Documents/check.json" ] && return 0; sleep 1; done; return 1; }

judge() {
  [ -f "$out/check.json" ] || return 1
  cat "$out/check.json"; echo
  node -e '
    const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")), bad = [];
    const need = (ok, what) => { console.log((ok ? "ok   " : "FAIL ") + what); if (!ok) bad.push(what); };
    need(r.vehicles > 0, "vehicles on the map");
    need(r.map === true, "the map has drawn");
    need(r.landmarks === true, "3D code loads");
    need(r.notFound === 404, "a missing answer from the server stays a 404");
    need(r.trip > 0, "a trip is found");
    need(r.locationState === "granted" && String(r.location) === "47.068,15.442", "location");
    need(r.departures > 0, "departures nearby");
    need(r.bell && r.bell[0] === true && r.waiting >= 1, "the bell sets a reminder");
    need(r.removed === true, "a reminder can be removed");
    need(r.rings === true, "a reminder rings when it is due");
    need(r.look === "light,dark,light,auto", "light and dark: pressed twice, the app follows the iPhone again");
    need(r.collection && r.collection[0] >= 7 && r.collection[1] === 9 && r.collection[2] > 0, "the collection and the avatars");
    need(r.friends === "400,key,true,function", "friends");
    need(r.language && r.language[1] === "de", "German on a German iPhone");
    need(r.headerHidden === true && r.installOffer === false, "no website parts");
    need(r.size && r.size[2] <= r.size[0], "nothing sticks out sideways");
    process.exit(bad.length ? 1 : 0);
  ' "$out/check.json"
}

# The build machine is at times so slow that the app's own time limits run out.
# So a failed check gets one more try, freshly installed; a real fault fails twice.
bad=1
for try in 1 2; do
  xcrun simctl uninstall $sim $id || true
  xcrun simctl install $sim "$app"
  xcrun simctl privacy $sim grant location $id
  data="$(xcrun simctl get_app_container $sim $id data)"
  rm -f "$out/check.json"
  SIMCTL_CHILD_BIM_QUERY='nearby=1' SIMCTL_CHILD_BIM_CHECK="$(cat "$here/selfcheck.js")" start de de_AT
  answer 300 || echo "no answer from the app"
  xcrun simctl io $sim screenshot "$out/1-nearby.png"
  cp "$data/Documents/check.json" "$out/check.json" 2>/dev/null || true
  if judge; then bad=0; break; fi
  echo "::warning::the check failed on try $try"
  for f in 1-nearby.png check.json; do cp "$out/$f" "$out/failed-$try-$f" 2>/dev/null || true; done
done

SIMCTL_CHILD_BIM_QUERY='lat=47.0690&lon=15.4405&z=15.6' start de de_AT; sleep 22
xcrun simctl io $sim screenshot "$out/2-map.png"
xcrun simctl ui $sim appearance dark; sleep 8
xcrun simctl io $sim screenshot "$out/3-dark.png"
rm -f "$data/Documents/check.json"
SIMCTL_CHILD_BIM_CHECK="document.getElementById('setbtn').click(); await new Promise(r => setTimeout(r, 1500)); return '{}'" start en en_GB
answer 40 || true; sleep 1
xcrun simctl io $sim screenshot "$out/4-settings-en.png"
exit $bad
