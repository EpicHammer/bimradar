# Contributing to BimRadar

PRs welcome! A few things that make this repo unusual — and easy:

## Running it locally

No build step, no keys, no dependencies:

```bash
npx serve .        # or any static file server, then open the printed URL
```

Switch *New data source* off in the settings: the default source needs our
server. You're then running the real app against live Graz data (the client falls
back to querying HAFAS directly when the `/api/vehicles.json` feed isn't there).

## The shape of the code

- **The whole app is one file, `index.html`** (~4.5k lines, inline JS/CSS).
  Keep PRs small and focused — two large PRs against one file will conflict.
- `tools/feed_poller.js` — the feed proxy of the old source (zero npm deps).
- `tools/trias_poller.js` — the app's default feed, from the official TRIAS
  interface ("New data source" in the settings switches back to the old one). It
  runs beside the feed proxy and logs a comparison. It also answers the app's departure boards and trip searches:
  it listens on `127.0.0.1:9093`, and the web server has to hand `/api/dep/`
  and `/api/trip` to that port (nginx: `location /api/dep/ { proxy_pass
  http://127.0.0.1:9093; }` and the same for `location = /api/trip`, placed
  before the static `location /api/`). It also writes the stop list the app
  looks stops up in and searches (`/api/stops.json`). Its access URL is not in the repo and
  must never be committed (`TRIAS_URL` in the environment).
- `tools/make_icons.js` — renders every icon + iOS launch screen from `tools/icon-art.webp` (needs Chrome/Edge, zero npm deps).
- `ios/` — the iPhone app: a thin Swift shell around the web app, built and tried
  on GitHub's Macs (`ios/README.md`).
- Everything else is JavaScript. Please keep it that way, and keep tools free of
  npm dependencies.

## Deploys are automatic

**A merge to `main` goes live on [bimradar.at](https://bimradar.at) within
seconds** (a webhook on the server pulls, deploys, health-checks). Notes:

- **Don't bump the service-worker cache version** in `sw.js` — the deploy
  stamps it with the commit sha automatically.
- If your change touches `tools/feed_poller.js`, the feed service is
  restarted automatically as part of the deploy.

## Before you open a PR

- Test in the browser (light + dark, and the 3D toggle if you touched it).
- `node --check` any JS file you edited.
- One topic per PR.

## Found a bug instead?

[Open an issue](https://github.com/EpicHammer/bimradar/issues) — a screenshot
and the line name (e.g. "tram 4 near Hauptplatz") is usually enough.
