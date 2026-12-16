import { renderDoomsdayBannerSvg } from "./banner.ts";
import { getRuntimeSettings } from "./config.ts";
import { SentinelMonitor } from "./monitor.ts";
import { verifyWebhookSecret } from "./telegram.ts";
import type { Env } from "./types.ts";
import { timingSafeEqual } from "./utils.ts";

export { SentinelMonitor };

const SINGLETON_NAME = "cineplex-sentinel-primary";

function getMonitorStub(env: Env): DurableObjectStub {
  const id = env.SENTINEL_MONITOR.idFromName(SINGLETON_NAME);
  return env.SENTINEL_MONITOR.get(id);
}

function isAuthorizedAdmin(request: Request, env: Env): boolean {
  const expected = env.ADMIN_API_TOKEN;
  if (!expected) return false;
  const authHeader = request.headers.get("authorization") ?? "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) return false;
  const provided = authHeader.slice(7).trim();
  return timingSafeEqual(provided, expected);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();
    const settings = getRuntimeSettings(env);

    // Public minimal service info
    if (method === "GET" && path === "/") {
      return Response.json({
        service: "Cineplex Sentinel",
        version: settings.appVersion,
        status: "running",
      });
    }

    // Public animated pixel-art SVG banner with live release countdown (zero DO/SQLite cost)
    if (method === "GET" && path === "/banner.svg") {
      return new Response(renderDoomsdayBannerSvg(), {
        headers: {
          "Content-Type": "image/svg+xml; charset=utf-8",
          "Cache-Control": "no-cache, no-store, must-revalidate, max-age=0",
          Pragma: "no-cache",
          Expires: "0",
        },
      });
    }

    // Public minimal health endpoint (no secrets, no chat IDs, no raw website content)
    if (method === "GET" && path === "/health") {
      const stub = getMonitorStub(env);
      return stub.fetch("https://sentinel.internal/internal/health");
    }

    // Telegram webhook (authenticated via secret header)
    if (method === "POST" && path === "/telegram/webhook") {
      const secretHeader = request.headers.get("x-telegram-bot-api-secret-token");
      if (!verifyWebhookSecret(secretHeader, env.TELEGRAM_WEBHOOK_SECRET)) {
        return Response.json({ error: "Unauthorized webhook request" }, { status: 401 });
      }
      const stub = getMonitorStub(env);
      return stub.fetch("https://sentinel.internal/internal/telegram-update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: request.body,
      });
    }

    // Authenticated administrative endpoints
    const adminRoutes: Record<string, { method: string; internalPath: string }> = {
      "/api/status": { method: "GET", internalPath: "/internal/status" },
      "/api/start": { method: "POST", internalPath: "/internal/start" },
      "/api/pause": { method: "POST", internalPath: "/internal/pause" },
      "/api/resume": { method: "POST", internalPath: "/internal/resume" },
      "/api/check": { method: "POST", internalPath: "/internal/check" },
      "/api/test-notification": { method: "POST", internalPath: "/internal/test-notification" },
      "/api/connectivity-test": { method: "POST", internalPath: "/internal/connectivity-test" },
      "/api/simulate": { method: "POST", internalPath: "/internal/simulate" },
    };

    const route = adminRoutes[path];
    if (route && route.method === method) {
      if (!isAuthorizedAdmin(request, env)) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }
      const stub = getMonitorStub(env);
      const forwardUrl = new URL(`https://sentinel.internal${route.internalPath}`);
      forwardUrl.search = url.search;
      return stub.fetch(forwardUrl.toString(), { method });
    }

    return Response.json({ error: "Not found" }, { status: 404 });
  },
} satisfies ExportedHandler<Env>;
