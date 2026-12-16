# Architecture

Runs on Cloudflare Workers with a single SQLite-backed Durable Object (`SentinelMonitor`) using Alarms. No runtime npm dependencies and no headless browser.

## Modules

- `src/index.ts`: Worker HTTP router (`/`, `/health`, `/banner.svg`, `/api/*`, `/telegram/webhook`) and auth checks.
- `src/monitor.ts`: `SentinelMonitor` Durable Object handling the 30s alarm loop, backoff, outbox retries, subscribers, and Telegram commands.
- `src/starcineplex.ts`: Kichole API client, schema checks, active show filtering, and block/CAPTCHA detection.
- `src/state-machine.ts`: Independent release status + booking status derivation and SHA-256 event fingerprints.
- `src/telegram.ts`: Telegram Bot API client, HTML templates, inline URL buttons, and chat auth.
- `src/storage.ts`: SQLite schema (`monitored_movies`, `movie_state`, `source_health`, `detected_events`, `notification_outbox`, `monitor_config`, `health_metrics`, `venue_cache`, `subscribers`).
- `src/config.ts`: Endpoints, orgId, venue IDs, defaults, and interval bounds.
- `src/banner.ts`: Pixel-art SVG banner generator.
- `src/utils.ts`: Dhaka time formatting, constant-time string comparison, backoff math, and redacted logs.

## Polling & reliability

- Tier 1 (every 30s): `listing-movie-ids`, `movies/avengers-doomsday`, and `shows?movieId=...` (~10 KB/cycle).
- Tier 2 (every 120s or on change): full `on-sale` and `coming-soon` catalogue cross-check.
- `movie_state` is only rewritten when fields materially change, keeping daily SQLite writes low (~10-14% of the 100k/day free-tier cap).
- Scan errors preserve the previous verified `movie_state`. HTTP 429 respects `Retry-After`; HTTP 401/403 or CAPTCHA suspends polling and sends a Telegram warning.
- Events are fingerprinted in `detected_events` and delivered via `notification_outbox` with retry backoff. Urgent release/ticket drops send 4 back-to-back pings spaced 2s apart.
