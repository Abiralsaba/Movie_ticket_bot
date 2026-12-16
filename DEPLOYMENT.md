# Deployment & Telegram Setup Guide for macOS (`DEPLOYMENT.md`)

This guide takes you from zero to 24/7 cloud monitoring on Cloudflare Workers Free Tier (with your Mac turned completely off).

> **Security rule:** Never paste bot tokens, chat IDs, or admin secrets into source files, Git commits, or public issues. Always store them with `wrangler secret put`.

---

## Part 1 — Create Your Telegram Bot & Find Your Chat ID

1. **Open Telegram** and search for `@BotFather` (verified blue checkmark).
2. Send `/newbot`, choose a display name (e.g. `Cineplex Sentinel`) and a username ending in `bot` (e.g. `my_cineplex_sentinel_bot`).
3. **Copy the Bot Token** BotFather gives you (format: `123456789:ABCdef...`). Keep it private.
4. **Start a chat with your new bot:** Click the `t.me/<your_bot>` link from BotFather and send `/start`.
5. **Find your personal numeric Chat ID** securely in macOS Terminal (replace `<YOUR_BOT_TOKEN>`):
   ```bash
   curl -s "https://api.telegram.org/bot<YOUR_BOT_TOKEN>/getUpdates" | python3 -m json.tool
   ```
   Look for `"chat": { "id": 123456789, ... }`. That number is your `TELEGRAM_CHAT_ID`.
6. **Generate two random secrets** on your Mac for the admin API and Telegram webhook:
   ```bash
   openssl rand -hex 32   # save as ADMIN_API_TOKEN
   openssl rand -hex 32   # save as TELEGRAM_WEBHOOK_SECRET
   ```

---

## Part 2 — Local Setup & Verification (macOS)

1. **Install dependencies:**
   ```bash
   cd /Users/abiralsaba/Documents/Movie_bot
   npm install
   ```
2. **Verify TypeScript & run all 31 automated tests:**
   ```bash
   npm run typecheck
   npm test
   ```
3. **Optional — Run local dev server:**
   Copy `.dev.vars.example` to `.dev.vars` (git-ignored) and fill in your values, then run:
   ```bash
   cp .dev.vars.example .dev.vars
   npm run dev
   ```
   In another terminal, test live Star Cineplex connectivity through the Worker:
   ```bash
   WORKER_URL=http://127.0.0.1:8787 ADMIN_API_TOKEN=<your_admin_token> npm run test:connectivity
   ```

---

## Part 3 — Deploy to Cloudflare Workers (Free Tier)

1. **Log in to Cloudflare via Wrangler:**
   ```bash
   npx wrangler login
   ```
   *(A browser window opens. Sign in to your free Cloudflare account and approve Wrangler. If this is your first Worker, Cloudflare may prompt you once in the dashboard to choose a free `*.workers.dev` subdomain.)*

2. **Verify `wrangler.jsonc` configuration:**
   `wrangler.jsonc` already includes:
   - `SENTINEL_MONITOR` Durable Object binding (`SentinelMonitor`)
   - SQLite Durable Object migration (`"tag": "v1", "new_sqlite_classes": ["SentinelMonitor"]`)
   - Default monitoring settings (`avengers-doomsday`, `30s` primary interval, `120s` catalogue interval)

3. **Deploy the Worker (first deploy creates the Worker & SQLite Durable Object migration):**
   ```bash
   npm run deploy
   ```
   Note your deployed URL printed by Wrangler, e.g.:
   `https://cineplex-sentinel.<your-subdomain>.workers.dev`

4. **Upload your 4 secrets to Cloudflare (encrypted at rest):**
   ```bash
   npx wrangler secret put TELEGRAM_BOT_TOKEN
   npx wrangler secret put TELEGRAM_CHAT_ID
   npx wrangler secret put ADMIN_API_TOKEN
   npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
   ```
   *(Wrangler prompts interactively so secrets never appear in your shell history.)*

5. **Register the Telegram webhook** (enables `/status`, `/check`, `/pause`, `/resume`, etc.):
   ```bash
   TELEGRAM_BOT_TOKEN="<your_token>" \
   TELEGRAM_WEBHOOK_SECRET="<your_webhook_secret>" \
   WORKER_URL="https://cineplex-sentinel.<your-subdomain>.workers.dev" \
   npm run setup:webhook
   ```

6. **Initialize and start the 24/7 monitoring alarm:**
   ```bash
   curl -sS -X POST \
     -H "Authorization: Bearer <your_admin_token>" \
     "https://cineplex-sentinel.<your-subdomain>.workers.dev/api/start"
   ```
   You will immediately receive a **CINEPLEX SENTINEL STARTED** Telegram message with the live verified status of *Avengers: Doomsday*!

7. **Send a test notification & run simulation mode:**
   ```bash
   # Test notification
   curl -sS -X POST \
     -H "Authorization: Bearer <your_admin_token>" \
     "https://cineplex-sentinel.<your-subdomain>.workers.dev/api/test-notification"

   # End-to-end Coming Soon -> Now Showing simulation (sends TEST-prefixed alert)
   curl -sS -X POST \
     -H "Authorization: Bearer <your_admin_token>" \
     "https://cineplex-sentinel.<your-subdomain>.workers.dev/api/simulate"
   ```
   Confirm the notification arrives on your phone even when the Telegram app is closed (push notifications enabled, phone online).

8. **Check detailed production status:**
   ```bash
   curl -sS \
     -H "Authorization: Bearer <your_admin_token>" \
     "https://cineplex-sentinel.<your-subdomain>.workers.dev/api/status" | python3 -m json.tool
   ```

9. **View live production logs:**
   ```bash
   npx wrangler tail
   ```

10. **Pause or resume monitoring (via API or Telegram):**
    - From Telegram: send `/pause` or `/resume` directly to your bot.
    - Or via curl:
      ```bash
      curl -sS -X POST -H "Authorization: Bearer <your_admin_token>" "https://cineplex-sentinel.<your-subdomain>.workers.dev/api/pause"
      curl -sS -X POST -H "Authorization: Bearer <your_admin_token>" "https://cineplex-sentinel.<your-subdomain>.workers.dev/api/resume"
      ```

11. **Redeploying without losing state:**
    ```bash
    npm run typecheck && npm test && npm run deploy
    ```
    Because state lives in the SQLite-backed `SentinelMonitor` Durable Object, redeployments preserve all movie snapshots, event fingerprints, notification outbox items, and scheduled alarms automatically. Never delete or rename the `SentinelMonitor` class migration tag (`v1`).

---

## Part 4 — After Deployment

Once Step 6 succeeds and you see `monitoringEnabled: true` and a future `nextCheckAt` timestamp in `/api/status` (or `/status` on Telegram), you can **close your terminal and shut down your Mac completely**. Cloudflare Durable Object Alarms continue checking Star Cineplex every 30 seconds 24/7.
