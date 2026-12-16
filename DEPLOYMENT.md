# Deployment (macOS)

## 1. Create a Telegram bot

1. Message `@BotFather` on Telegram, run `/newbot`, and copy the bot token.
2. Open your new bot link and tap `Start`.
3. Get your chat ID:
   ```bash
   curl -4 -s "https://api.telegram.org/bot<TOKEN>/getUpdates"
   ```
4. Generate two random secrets:
   ```bash
   openssl rand -hex 32
   openssl rand -hex 32
   ```

## 2. Test locally

```bash
cd Movie_ticket_bot
npm install
npm run typecheck
npm test
```

## 3. Deploy to Cloudflare Workers (Free Tier)

```bash
npx wrangler login
npm run deploy

npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_CHAT_ID
npx wrangler secret put ADMIN_API_TOKEN
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
```

## 4. Register webhook and start monitoring

```bash
TELEGRAM_BOT_TOKEN="<token>" \
TELEGRAM_WEBHOOK_SECRET="<webhook_secret>" \
WORKER_URL="https://cineplex-sentinel.<subdomain>.workers.dev" \
npm run setup:webhook

curl -sS -X POST \
  -H "Authorization: Bearer <admin_token>" \
  "https://cineplex-sentinel.<subdomain>.workers.dev/api/start"
```

## 5. Useful commands

```bash
# Check status
curl -sS -H "Authorization: Bearer <admin_token>" "https://cineplex-sentinel.<subdomain>.workers.dev/api/status"

# Send test notification
curl -sS -X POST -H "Authorization: Bearer <admin_token>" "https://cineplex-sentinel.<subdomain>.workers.dev/api/test-notification"

# Live logs
npx wrangler tail

# Redeploy (keeps SQLite state and scheduled alarm)
npm run typecheck && npm test && npm run deploy
```
