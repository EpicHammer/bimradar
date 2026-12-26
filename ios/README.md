# BimRadar for iPhone

A thin Swift app around the web app of this repo. No libraries, no package
manager. GitHub builds it, so no Mac is needed to work on it: for TestFlight with
Xcode 27, for the simulated iPhone still with Xcode 26 (why: `ios.yml`).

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

## App Store

`store/` holds what the listing needs: `texts.json` (texts in both languages and
the note for Apple's reviewer; the tests check the lengths), and the pictures.
Those are taken by Actions > store-shots (`scenes.js` says what is on them), then
`node ios/store/frame.js <downloaded folder> <out folder>` adds the headlines.

## To the phone (TestFlight)

Actions > testflight > Run workflow sends the app from `main` to TestFlight. The
build number is the number of the run. It never starts by itself.

Set up once, all in the owner's hands:

1. developer.apple.com > Identifiers: the app id `at.bimradar.app`.
2. App Store Connect > Apps: a new iOS app with that id.
3. App Store Connect > Users and Access > Integrations: a team key with the role
   Admin (a lower role cannot sign for the store). It can be downloaded once.
4. GitHub > Settings > Environments > `app-store`, usable from `main` only:
   the secrets `ASC_KEY` (the text of the .p8 file), `ASC_KEY_ID` and
   `ASC_ISSUER_ID`, and the variable `APPLE_TEAM_ID`.

The key can do anything in the developer account. Never put it in the repo; if it
gets out, revoke it in App Store Connect.
