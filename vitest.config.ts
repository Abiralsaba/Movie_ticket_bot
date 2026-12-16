import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          TELEGRAM_BOT_TOKEN: "test-bot-token",
          TELEGRAM_CHAT_ID: "999999999",
          ADMIN_API_TOKEN: "test-admin-secret",
          TELEGRAM_WEBHOOK_SECRET: "test-webhook-secret",
          URGENT_ALERT_BURST_COUNT: "4",
          URGENT_ALERT_BURST_DELAY_MS: "0",
        },
      },
    }),
  ],
});
