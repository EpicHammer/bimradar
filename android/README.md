# BimRadar for Android

A Trusted Web Activity: the app opens https://bimradar.at in Chrome's engine,
full screen and without an address bar. No code of its own, one library
(Google's `androidbrowserhelper`). Changes to the website reach the app at once;
a new upload is only needed when something in this folder changes.

- `src/main/AndroidManifest.xml`: start address, colours, start picture, links to
  bimradar.at open in the app, reminders appear as BimRadar's notifications.
- `src/main/res/xml/shortcuts.xml`: what a long press on the icon offers.
- The icon and the start picture are made from the iPhone app's icon.

Chrome hides the address bar only if the website vouches for the app:
`/.well-known/assetlinks.json` with the fingerprint of the certificate Google
Play signs with. It can only be added once the app exists in the Play Console
(Test and release > App integrity).

## Checks

`.github/workflows/android.yml` runs on changes in this folder (or by hand). It
builds the app and starts it on a simulated phone; `check.js` taps through it,
`selfcheck.js` runs inside the page. Pictures and the app bundle are kept as the
artifact `android`. The bundle there is not signed.
