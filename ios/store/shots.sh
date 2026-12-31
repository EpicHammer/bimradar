#!/bin/bash
# The App Store pictures from a simulated iPhone: ios/store/shots.sh <BimRadar.app> <out folder>
# SIM is the id of the simulator; ONLY=5-dark takes just that scene, ONLY='3-stop 4-trip' those two. frame.js puts the headlines around them.
set -euo pipefail
app="$1"; out="$2"; id=at.bimradar.app; here="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$out"
xcrun simctl bootstatus "$SIM" -b >/dev/null
xcrun simctl install "$SIM" "$app"
xcrun simctl privacy "$SIM" grant location $id
xcrun simctl location "$SIM" set 47.0710,15.4384      # Hauptplatz: at Jakominiplatz all that is shown can leave too soon for a reminder
xcrun simctl status_bar "$SIM" override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 || true
data="$(xcrun simctl get_app_container "$SIM" $id data)"; bad=0
for lang in de en; do
  [ $lang = de ] && region=de_AT || region=en_GB
  for i in $(seq 0 $(($(node "$here/scenes.js") - 1))); do
    name="$lang-$(node "$here/scenes.js" "$i" id)"
    [ -z "${ONLY:-}" ] || case " $ONLY " in *" ${name#*-} "*) ;; *) continue ;; esac
    xcrun simctl ui "$SIM" appearance "$(node "$here/scenes.js" "$i" look)"
    rm -f "$data/Documents/check.json"
    xcrun simctl status_bar "$SIM" override --time "$(date +%H:%M)" || true      # the time the departures go by
    SIMCTL_CHILD_BIM_QUERY="$(node "$here/scenes.js" "$i" query)" SIMCTL_CHILD_BIM_CHECK="$(node "$here/scenes.js" "$i" go)" \
      xcrun simctl launch --terminate-running-process "$SIM" $id -AppleLanguages "($lang)" -AppleLocale $region >/dev/null
    for _ in $(seq 1 180); do [ -f "$data/Documents/check.json" ] && break; sleep 1; done
    xcrun simctl io "$SIM" screenshot "$out/$name.png" 2>/dev/null
    answer="$(cat "$data/Documents/check.json" 2>/dev/null || echo 'no answer')"
    echo "$name $answer"; [ "$answer" = '{}' ] || bad=1
  done
done
exit $bad
