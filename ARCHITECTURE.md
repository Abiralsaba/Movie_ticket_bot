# Cineplex Sentinel — Architecture (`ARCHITECTURE.md`)

## 1. Design Goals

Cineplex Sentinel is intentionally **simple, lightweight, and dependency-free at runtime** (zero production npm packages; pure TypeScript on Cloudflare Workers).

- **100% Cloud-Hosted 24/7:** Runs on Cloudflare Workers + a single SQLite-backed Durable Object (`SentinelMonitor`) with Durable Object Alarms — zero reliance on a laptop, browser, or local network.
- **No Headless Browser:** Uses Star Cineplex's verified public Kichole JSON API (`https://api.kichole.com`) directly (~10 KB per 30-second scan, ~40–125 ms latency).
- **Zero Duplicate Spam:** SHA-256 event fingerprints + a persistent SQLite notification outbox guarantee at-least-once delivery without repeating identical alerts every 30 seconds.

---

## 2. System Components

| File | Responsibility |
| :--- | :--- |
| `src/index.ts` | Cloudflare Worker HTTP entrypoint (`/`, `/health`, `/api/*`, `/telegram/webhook`), Bearer token & webhook secret verification. |
| `src/monitor.ts` | `SentinelMonitor` Durable Object: alarm loop, overlap lock, tiered polling, failure backoff, outbox flushing, simulation mode, and Telegram commands. |
| `src/starcineplex.ts` | Verified Star Cineplex / Kichole API client, strict schema validation, active-show filter, HTML/block challenge detector, and connectivity probe. |
| `src/state-machine.ts` | Independent `ReleaseStatus` + `BookingStatus` derivation, change detection, and deterministic SHA-256 event fingerprinting. |
| `src/telegram.ts` | Telegram Bot API client (with `retry_after` handling), HTML message templates, official inline URL buttons, and chat authorization. |
| `src/storage.ts` | SQLite-backed Durable Object schema initialization, parameterized queries, bounded retention, and minimal-write state persistence. |
| `src/config.ts` | Verified endpoints, defaults, and safe interval validation bounds (`15–300s`). |
| `src/utils.ts` | `Asia/Dhaka` formatting, constant-time secret comparison, exponential backoff with jitter, and redacted structured logging. |

---

## 3. Scheduling & Resilience (Durable Object Alarms)

1. `POST /api/start` enables monitoring in SQLite, executes an immediate verification scan, flushes the startup alert, and calls `ctx.storage.setAlarm(Date.now() + intervalMs)`.
2. Every alarm tick:
   - Checks `enabled` and an in-memory `isScanning` guard (prevents overlapping runs).
   - **Tier 1 (every 30s):** Fetches `listing-movie-ids` (~511 B), `movies/avengers-doomsday` (~5.9 KB), and `inventory/api/shows?movieId=...` (~3.4 KB).
   - **Tier 2 (every 120s or immediately on change):** Cross-verifies full `on-sale` (Now Showing) and `coming-soon` catalogues.
   - Compares with the previous persisted `movie_state` snapshot. Unchanged state is **not** rewritten to SQLite.
   - Enqueues newly fingerprinted events in `notification_outbox` and delivers via Telegram.
   - In a `finally` block, **always schedules the next alarm** (unless paused or suspended on HTTP 403/CAPTCHA) so transient errors never silently stop monitoring.
3. **Failure Handling:**
   - **HTTP 429:** Respects `Retry-After` header and backs off.
   - **HTTP 5xx / Timeout / Invalid JSON / Schema Change:** Preserves last verified `movie_state`, applies exponential backoff with ±15% jitter, sends one `SYSTEM_FAILURE` alert at the failure threshold (default 3), and sends one `SYSTEM_RECOVERY` alert when healthy again.
   - **HTTP 401/403 or CAPTCHA:** Immediately suspends automated polling and notifies the administrator — never attempts to bypass restrictions.
   - **Recovery:** Authenticated `POST /api/resume` or Telegram `/resume` restarts the alarm chain at any time.

> **Platform Note:** Cloudflare Durable Object Alarms are best-effort scheduling; exact 30.000-second wall-clock precision cannot be guaranteed during platform maintenance or cold restarts.

---

## 4. State Machine

Release status and booking availability are tracked independently so non-exclusive combinations work cleanly (e.g., `COMING_SOON` + `ADVANCE_BOOKING_OPEN`, or `NOW_SHOWING` + `SOLD_OUT`):

- **Release states:** `UNKNOWN`, `COMING_SOON`, `RELEASE_DATE_ANNOUNCED`, `NOW_SHOWING`, `SOURCE_UNAVAILABLE`
- **Booking states:** `UNKNOWN`, `UNAVAILABLE`, `SHOWTIMES_PUBLISHED`, `ADVANCE_BOOKING_OPEN`, `BOOKING_AVAILABLE`, `SOLD_OUT`

---

## 5. SQLite Schema (`SentinelStorage`)

- `monitored_movies` — Target slug, title, resolved movie UUID, enabled flag.
- `movie_state` — Latest verified normalized `MovieSnapshot` JSON (written only when state materially changes).
- `source_health` — Per-source status, consecutive failures, retry timestamp, alert/suspension flags.
- `detected_events` — Unique SHA-256 `fingerprint` PK + event metadata (bounded to 500 recent rows).
- `notification_outbox` — Persistent pending/sent/failed Telegram queue with retry backoff (bounded to 200 completed rows).
- `monitor_config` — Singleton enabled flag, intervals, and timestamps.
- `health_metrics` — Singleton check counters, rolling average response time, and last notification status.
- `venue_cache` — Cached Star Cineplex branch & hall names (refreshed every 6 hours).

### Delivery Guarantee Note
Notifications are marked `SENT` only after Telegram returns HTTP 200 with `{ "ok": true }`. In the rare edge case where a network timeout occurs *after* Telegram accepts a message but *before* the Worker receives the HTTP response, the outbox retry may send one duplicate message.

---

## 6. Cloudflare Free Tier Resource Budget (Verified Dec 2026)

At a **30-second interval** (2,880 cycles/day, 86,400 cycles/30-day month):

| Resource | Cloudflare Workers Free Tier Limit | Estimated Cineplex Sentinel Usage | % of Free Tier |
| :--- | :--- | :--- | :---: |
| **Durable Object Requests / Alarms** | 100,000 / day | ~2,880 / day | ~2.9% |
| **Durable Object Compute Duration** | 13,000 GB-seconds / day | ~200–350 GB-seconds / day | ~2.5% |
| **SQLite Rows Read** | 5,000,000 / day | ~25,000 / day | ~0.5% |
| **SQLite Rows Written** | 100,000 / day | ~9,000–14,000 / day | ~12% |
| **SQLite Storage** | 5 GB / account | < 1 MB | < 0.02% |
| **Estimated Monthly Cost** | **$0 / month** (Free Tier) | **$0 / month** | — |

If daily free-tier limits are ever exceeded on the Free Plan, Cloudflare returns quota errors until 00:00 UTC reset (no surprise charges occur unless you explicitly upgrade to Workers Paid at \$5/month).
