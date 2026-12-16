/**
 * Registers the Telegram Bot webhook with a secret token.
 *
 * Usage:
 *   TELEGRAM_BOT_TOKEN=... TELEGRAM_WEBHOOK_SECRET=... WORKER_URL=https://cineplex-sentinel.<subdomain>.workers.dev npm run setup:webhook
 */

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const WEBHOOK_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET;
const WORKER_URL = process.env.WORKER_URL?.replace(/\/+$/, "");

if (!BOT_TOKEN || !WEBHOOK_SECRET || !WORKER_URL) {
  console.error(
    "Missing required environment variables: TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET, WORKER_URL"
  );
  process.exit(1);
}

const webhookUrl = `${WORKER_URL}/telegram/webhook`;

async function main() {
  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/setWebhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      url: webhookUrl,
      secret_token: WEBHOOK_SECRET,
      allowed_updates: ["message"],
      drop_pending_updates: false,
    }),
  });
  const json = (await res.json()) as { ok: boolean; description?: string };
  console.log("setWebhook result:", json);
  if (!json.ok) process.exit(1);

  const infoRes = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/getWebhookInfo`);
  const info = await infoRes.json();
  console.log("getWebhookInfo:", JSON.stringify(info, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
