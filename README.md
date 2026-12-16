# Cineplex Sentinel

A simple, production-ready, 24/7 cloud-hosted monitoring bot on **Cloudflare Workers + SQLite Durable Objects** that watches **Star Cineplex Bangladesh** (`https://starcineplex.com/`) every 30 seconds for **Avengers: Doomsday** release status, Bangladesh release date announcements, advance ticket booking, and new showtimes — sending instant Telegram alerts with zero duplicate spam.

---

## Why It's Simple & Reliable

- **Zero runtime npm dependencies** — clean TypeScript compiled directly to Cloudflare Workers.
- **No headless browser needed** — live investigation verified Star Cineplex's Next.js SPA fetches clean public JSON from its Kichole API (`https://api.kichole.com`), returning live status and showtimes in ~40–125 ms (~10 KB per check).
- **24/7 Serverless Scheduling** — driven by a single persistent Durable Object (`SentinelMonitor`) with Alarms. Works completely independently after your laptop is turned off.
- **SQLite Persistence & Deduplication** — SHA-256 event fingerprints + a persistent notification outbox prevent duplicate alerts across checks, restarts, and redeployments.
- **Free-Tier Friendly** — designed to stay comfortably within Cloudflare's Workers Free Plan (\$0/month).

---

## Verified Project Structure

```text
├── src/
│   ├── index.ts           # Worker HTTP router & authentication
│   ├── monitor.ts         # SentinelMonitor Durable Object (alarms, backoff, commands)
│   ├── starcineplex.ts    # Verified Star Cineplex / Kichole API client & parser
│   ├── state-machine.ts   # Independent release/booking state machine & event fingerprints
│   ├── telegram.ts        # Telegram Bot API client, templates & command renderers
│   ├── storage.ts         # SQLite-backed Durable Object schema & persistence
│   ├── config.ts          # Verified URLs, defaults & interval bounds
│   ├── types.ts           # TypeScript domain models
│   └── utils.ts           # Asia/Dhaka formatting, constant-time auth, backoff & safe logs
├── tests/
│   ├── fixtures/          # Real sanitized Star Cineplex API snapshots + synthetic fixtures
│   ├── parser.test.ts
│   ├── state-machine.test.ts
│   ├── telegram.test.ts
│   └── monitor.test.ts    # Full Cloudflare Workers + SQLite Durable Object tests
├── scripts/
│   ├── investigate-site.ts
│   ├── test-connectivity.ts
│   └── setup-webhook.ts
├── ANALYSIS.md            # Live website investigation & Cloudflare connectivity results
├── ARCHITECTURE.md        # System design, SQLite schema & free-tier usage budget
├── DEPLOYMENT.md          # Step-by-step macOS Cloudflare & Telegram setup guide
└── wrangler.jsonc         # Cloudflare Worker + SQLite Durable Object configuration
```

---

## Quick Start

```bash
npm install
npm run typecheck
npm test
```

See [DEPLOYMENT.md](./DEPLOYMENT.md) for step-by-step Telegram BotFather setup and Cloudflare Workers deployment on macOS.

---

## HTTP Endpoints

| Method & Path | Auth | Purpose |
| :--- | :--- | :--- |
| `GET /` | Public | Minimal service info |
| `GET /health` | Public | Minimal health check (no secrets or private data) |
| `GET /api/status` | `Bearer ADMIN_API_TOKEN` | Detailed movie status, metrics, source health, outbox count |
| `POST /api/start` | `Bearer ADMIN_API_TOKEN` | Start 24/7 alarm monitoring & run initial scan |
| `POST /api/pause` | `Bearer ADMIN_API_TOKEN` | Pause automatic monitoring |
| `POST /api/resume` | `Bearer ADMIN_API_TOKEN` | Resume automatic monitoring (or recover alarm chain) |
| `POST /api/check` | `Bearer ADMIN_API_TOKEN` | Trigger an immediate manual scan (10s cooldown) |
| `POST /api/test-notification` | `Bearer ADMIN_API_TOKEN` | Send a `TEST`-marked Telegram message |
| `POST /api/connectivity-test` | `Bearer ADMIN_API_TOKEN` | Probe live Star Cineplex & API endpoints from the Worker |
| `POST /api/simulate` | `Bearer ADMIN_API_TOKEN` | Simulate `Coming Soon -> Now Showing` (`TEST` alert) |
| `POST /telegram/webhook` | `X-Telegram-Bot-Api-Secret-Token` | Authorized Telegram bot command webhook |

---

## Telegram Commands (Authorized Chat Only)

- `/start` — Overview & current intervals
- `/status` — Current release status, booking status, last/next scan
- `/check` — Trigger immediate scan (rate-limited)
- `/pause` / `/resume` — Pause or resume 24/7 monitoring
- `/health` — Source health, errors, and outbox status
- `/test` — Send a `TEST` notification
- `/interval [15-300]` — View or adjust primary scan interval
- `/movies` — List monitored movies
- `/help` — Show command help

---

## Environment Variables & Secrets

Non-sensitive configuration lives in `wrangler.jsonc` (`TARGET_MOVIE_SLUG`, `STARCINEPLEX_ORG_ID`, `PRIMARY_INTERVAL_SECONDS`, `CATALOGUE_INTERVAL_SECONDS`, `FAILURE_ALERT_THRESHOLD`).

Sensitive credentials are stored **only** as Cloudflare secrets (`wrangler secret put`) or local git-ignored `.dev.vars` (see `.dev.vars.example`):

- `TELEGRAM_BOT_TOKEN`
- `TELEGRAM_CHAT_ID`
- `ADMIN_API_TOKEN`
- `TELEGRAM_WEBHOOK_SECRET`

---

## Verified Test Results (Dec 16, 2026)

- `npm run typecheck` → **0 errors**
- `npm test` → **4 test files, 31/31 tests passed** inside Cloudflare's `workerd` runtime (covering real sanitized live snapshots, synthetic HTML/CAPTCHA/403/429/timeout/schema-change cases, SQLite deduplication, outbox retry, alarm resilience, unauthorized Telegram rejection, and simulation mode).
- Live Cloudflare Worker connectivity test (`POST /api/connectivity-test` via `wrangler dev`) → **HTTP 200 across all 5 endpoints** (40–149 ms, zero CAPTCHA/blocks).

---

## Known Limitations

- Cloudflare Durable Object Alarms are best-effort (typical detection latency ~0–30s plus verification & Telegram delivery, not hard real-time).
- If Star Cineplex adds authentication/CAPTCHA to `api.kichole.com` or changes its API schema, the bot automatically detects the block/error, stops polling without bypassing restrictions, and alerts you via Telegram.
- Rarely, a network timeout after Telegram receives a message but before the Worker reads the response could trigger one duplicate delivery on outbox retry.
