# Contributing to BimRadar

PRs welcome! A few things that make this repo unusual — and easy:

## Running it locally

No build step, no keys, no dependencies:

```bash
node tools/dev.js            # then open http://localhost:8080
```

The files come from your folder, the live Graz data from bimradar.at (the timetable
interface behind it needs an access of its own). Reminders don't work locally.

## The shape of the code

- **The whole app is one file, `index.html`** (~4.5k lines, inline JS/CSS).
  Keep PRs small and focused — two large PRs against one file will conflict.
- `tools/trias_poller.js` — runs on the server: works out where every vehicle is from
  the official TRIAS timetable interface and writes the one file all apps read
  (`/api/trias.json`). It also answers the departure boards and trip searches:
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
- If your change touches `tools/trias_poller.js` or `tools/push_server.js`, that
  service is restarted automatically as part of the deploy.

## Before you open a PR

- Test in the browser (light + dark, and the 3D toggle if you touched it).
- `node --check` any JS file you edited.
- One topic per PR.

## Found a bug instead?

[Open an issue](https://github.com/EpicHammer/bimradar/issues) — a screenshot
and the line name (e.g. "tram 4 near Hauptplatz") is usually enough.
