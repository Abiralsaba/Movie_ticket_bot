/// <reference types="@cloudflare/vitest-pool-workers/types" />

declare namespace Cloudflare {
  interface Env {
    SENTINEL_MONITOR: DurableObjectNamespace;
    APP_VERSION?: string;
    TARGET_MOVIE_SLUG?: string;
    TARGET_MOVIE_TITLE?: string;
    STARCINEPLEX_ORG_ID?: string;
    PRIMARY_INTERVAL_SECONDS?: string;
    CATALOGUE_INTERVAL_SECONDS?: string;
    FAILURE_ALERT_THRESHOLD?: string;
    URGENT_ALERT_BURST_COUNT?: string;
    URGENT_ALERT_BURST_DELAY_MS?: string;
    TELEGRAM_BOT_TOKEN?: string;
    TELEGRAM_CHAT_ID?: string;
    ADMIN_API_TOKEN?: string;
    TELEGRAM_WEBHOOK_SECRET?: string;
  }
}

declare module "*?raw" {
  const content: string;
  export default content;
}
