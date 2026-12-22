# BimRadar for iPhone

A thin Swift app around the web app of this repo. No libraries, no package
manager; needs Xcode 16 or newer (it is built on GitHub, so no Mac is needed
to work on it).

- `copy-web.sh` copies `index.html`, `vendor/`, `data/` and the icons into the
  app at build time. The app opens without waiting for the website.
- `WebFiles.swift` answers the page's requests to its own address
  (`bimradar://app/…`): files from the app, `/api/` from bimradar.at.
  **Apps already on phones keep asking the server the way they do today**, so
  the answers under `/api/` must stay readable for old versions.
- `Bridge.swift` and `bridge.js` put the iPhone behind the names the web app
  already uses: `navigator.geolocation`, `navigator.vibrate`, light/dark. New is
  only `window.BIM_NATIVE` (`NATIVE` in `index.html`) for reminders.
- What only makes sense on the website has the class `webonly` and is hidden.

Reminders are notifications the phone itself rings at the departure time known
when the bell was tapped. They work without a connection, but do not learn of a
delay that comes up later; for that the server needs Apple's push service, which
needs the paid developer account.

## Checks

`.github/workflows/ios.yml` runs on changes under `ios/` (or by hand: Actions >
iphone > Run workflow, after changing the web app). It builds the app, starts it
on a simulated iPhone, runs `selfcheck.js` inside it (vehicles, map, location,
departures, trip, reminder) and keeps the screenshots as the artifact `iphone`.
