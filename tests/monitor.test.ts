import {
  env,
  runDurableObjectAlarm,
  runInDurableObject,
  SELF,
} from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SentinelMonitor } from "../src/monitor.ts";
import liveBlockbusterSched18 from "./fixtures/live-blockbuster-sched18.html?raw";
import liveComingSoon from "./fixtures/live-coming-soon.json";
import liveDoomsdayDetails from "./fixtures/live-doomsday-details.json";
import liveDoomsdayCancelledShows from "./fixtures/live-doomsday-shows-cancelled.json";
import liveHalls from "./fixtures/live-halls.json";
import liveNowShowing from "./fixtures/live-now-showing.json";
import liveVenues from "./fixtures/live-venues.json";

const ADMIN_AUTH = { Authorization: "Bearer test-admin-secret" };
const DOOMSDAY_ID = liveDoomsdayDetails.id;

interface MockControl {
  nowShowing: boolean;
  activeShow: boolean;
  blockbusterLive: boolean;
  telegramFail: boolean;
  apiStatus: number | null;
  retryAfter: string | null;
  sentTelegramPayloads: Array<{ chat_id: string; text: string }>;
}

function installFetchMock(initial: Partial<MockControl> = {}): MockControl {
  const state: MockControl = {
    nowShowing: false,
    activeShow: false,
    blockbusterLive: false,
    telegramFail: false,
    apiStatus: null,
    retryAfter: null,
    sentTelegramPayloads: [],
    ...initial,
  };

  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

    if (url.startsWith("https://api.telegram.org/")) {
      if (state.telegramFail) {
        return new Response(
          JSON.stringify({ ok: false, description: "Bad Gateway" }),
          { status: 502, headers: { "Content-Type": "application/json" } }
        );
      }
      if (init?.body && typeof init.body === "string") {
        try {
          state.sentTelegramPayloads.push(JSON.parse(init.body));
        } catch {

        }
      }
      return new Response(
        JSON.stringify({ ok: true, result: { message_id: state.sentTelegramPayloads.length } }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (url.startsWith("https://api.kichole.com/")) {
      if (state.apiStatus && state.apiStatus >= 400) {
        const headers: Record<string, string> = { "Content-Type": "text/plain" };
        if (state.retryAfter) headers["Retry-After"] = state.retryAfter;
        return new Response("Upstream Error", { status: state.apiStatus, headers });
      }

      const detailsPayload = state.nowShowing
        ? { ...liveDoomsdayDetails, isNowShowing: true, isUpcoming: false, bdReleaseMode: "date" }
        : liveDoomsdayDetails;

      if (url.includes("/inventory/api/shows/listing-movie-ids")) {
        const payload = state.nowShowing
          ? { onSaleMovieIds: [DOOMSDAY_ID], comingSoonMovieIds: [] }
          : { onSaleMovieIds: [liveNowShowing[0]!.id], comingSoonMovieIds: [DOOMSDAY_ID] };
        return Response.json(payload);
      }
      if (url.includes("/catalog/api/movies/avengers-doomsday")) {
        return Response.json(detailsPayload);
      }
      if (url.includes("listing=on-sale")) {
        return Response.json(state.nowShowing ? [...liveNowShowing, detailsPayload] : liveNowShowing);
      }
      if (url.includes("listing=coming-soon")) {
        return Response.json(state.nowShowing ? [] : liveComingSoon);
      }
      if (url.includes("/inventory/api/shows?")) {
        const shows = state.activeShow
          ? [
              {
                id: "active-show-1",
                movieId: DOOMSDAY_ID,
                venueId: liveVenues[0]!.id,
                hallId: liveHalls[0]!.id,
                date: "2026-12-18",
                time: "19:30",
                language: "en",
                format: "3D",
                status: "Selling",
                totalSeats: 200,
                availableSeats: 150,
                effectiveSalesChannel: "Both",
              },
            ]
          : liveDoomsdayCancelledShows;
        return Response.json(shows);
      }
      if (url.includes("/catalog/api/venues")) {
        return Response.json(liveVenues);
      }
      if (url.includes("/catalog/api/halls")) {
        return Response.json(liveHalls);
      }
    }

    if (url.startsWith("https://blockbusterbd.com/")) {
      if (state.blockbusterLive) {
        const bbHtml = `<!DOCTYPE html><html><body><div class="show show-media"><div class="show-info"><a class="show-title" href="/Movies/Details/00999">Avengers: Doomsday</a><div class="sch-meta">3D · Action</div><div class="th-row"><div class="th">CLUB ROYALE</div><div class="times"><a class="time" href="/Booking/Classic/00999">7:00 pm</a></div></div></div></div></body></html>`;
        return new Response(bbHtml, { headers: { "Content-Type": "text/html; charset=utf-8" } });
      }
      return new Response(liveBlockbusterSched18, {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    return new Response("Unexpected fetch URL: " + url, { status: 404 });
  });

  return state;
}

describe("SentinelMonitor Durable Object integration & resilience tests", () => {
  beforeEach(async () => {
    const id = env.SENTINEL_MONITOR.idFromName("cineplex-sentinel-primary");
    const stub = env.SENTINEL_MONITOR.get(id) as DurableObjectStub<SentinelMonitor>;
    await runInDurableObject(stub, async (_instance, state) => {
      await state.storage.deleteAlarm();
      state.storage.sql.exec(`
        DELETE FROM movie_state;
        DELETE FROM source_health;
        DELETE FROM detected_events;
        DELETE FROM notification_outbox;
        DELETE FROM venue_cache;
        DELETE FROM subscribers;
        UPDATE monitor_config
          SET enabled = 0, initialized = 0, primary_interval_sec = 30,
              catalogue_interval_sec = 120, failure_alert_threshold = 3,
              last_catalogue_check_at = 0, last_manual_check_at = 0, last_venue_refresh_at = 0
          WHERE id = 1;
        UPDATE health_metrics
          SET total_checks = 0, successful_checks = 0, failed_checks = 0,
              consecutive_failures = 0, avg_response_time_ms = 0,
              last_check_at = NULL, last_success_at = NULL, next_check_at = NULL,
              last_notification_status = NULL
          WHERE id = 1;
      `);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("exposes public / and /health and protects /api/status with Bearer auth", async () => {
    const rootRes = await SELF.fetch("https://sentinel.test/");
    expect(rootRes.status).toBe(200);
    const root = (await rootRes.json()) as { service: string };
    expect(root.service).toBe("Cineplex Sentinel");

    const healthRes = await SELF.fetch("https://sentinel.test/health");
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as Record<string, unknown>;
    expect(health.status).toBe("ok");
    expect(JSON.stringify(health)).not.toContain("test-bot-token");
    expect(JSON.stringify(health)).not.toContain("999999999");

    const unauth = await SELF.fetch("https://sentinel.test/api/status");
    expect(unauth.status).toBe(401);
  });

  it("12, 19, 21. starts monitoring, survives DO eviction/restart without duplicate alerts, pauses & resumes", async () => {
    const mock = installFetchMock({ nowShowing: false });

    const startRes = await SELF.fetch("https://sentinel.test/api/start", {
      method: "POST",
      headers: ADMIN_AUTH,
    });
    expect(startRes.status).toBe(200);
    const startBody = (await startRes.json()) as {
      ok: boolean;
      enabled: boolean;
      initialScan: { releaseStatus: string; bookingStatus: string; eventsEnqueued: number };
    };
    expect(startBody.ok).toBe(true);
    expect(startBody.enabled).toBe(true);
    expect(startBody.initialScan.releaseStatus).toBe("COMING_SOON");
    expect(startBody.initialScan.bookingStatus).toBe("UNAVAILABLE");
    expect(startBody.initialScan.eventsEnqueued).toBe(1);
    expect(mock.sentTelegramPayloads).toHaveLength(1);

    mock.nowShowing = true;
    const id = env.SENTINEL_MONITOR.idFromName("cineplex-sentinel-primary");
    const stub = env.SENTINEL_MONITOR.get(id);
    const ran1 = await runDurableObjectAlarm(stub);
    expect(ran1).toBe(true);
    const nowShowingMsgs = mock.sentTelegramPayloads.filter((p) =>
      p.text.includes("DOOMSDAY IS NOW SHOWING!")
    );
    expect(nowShowingMsgs).toHaveLength(4);
    expect(nowShowingMsgs[0]?.text).toContain("ALERT 1/4");
    expect(nowShowingMsgs[3]?.text).toContain("ALERT 4/4");
    const countAfterRelease = mock.sentTelegramPayloads.length;

    const ran2 = await runDurableObjectAlarm(stub);
    expect(ran2).toBe(true);
    expect(mock.sentTelegramPayloads).toHaveLength(countAfterRelease);

    const pauseRes = await SELF.fetch("https://sentinel.test/api/pause", {
      method: "POST",
      headers: ADMIN_AUTH,
    });
    expect(pauseRes.status).toBe(200);

    const resumeRes = await SELF.fetch("https://sentinel.test/api/resume", {
      method: "POST",
      headers: ADMIN_AUTH,
    });
    expect(resumeRes.status).toBe(200);
  });

  it("13 & 14. keeps notification PENDING in outbox when Telegram fails, then retries and delivers on recovery", async () => {
    const mock = installFetchMock({ nowShowing: false, telegramFail: true });

    await SELF.fetch("https://sentinel.test/api/start", {
      method: "POST",
      headers: ADMIN_AUTH,
    });

    const statusBefore = (await (
      await SELF.fetch("https://sentinel.test/api/status", { headers: ADMIN_AUTH })
    ).json()) as {
      pendingOutboxCount: number;
      metrics: { lastNotificationStatus: string };
    };
    expect(statusBefore.pendingOutboxCount).toBe(1);
    expect(statusBefore.metrics.lastNotificationStatus).toContain("RETRYING");
    expect(mock.sentTelegramPayloads).toHaveLength(0);

    mock.telegramFail = false;
    const id = env.SENTINEL_MONITOR.idFromName("cineplex-sentinel-primary");
    const stub = env.SENTINEL_MONITOR.get(id) as DurableObjectStub<SentinelMonitor>;
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec(`UPDATE notification_outbox SET next_attempt_at = 0 WHERE status = 'PENDING'`);
    });
    await runDurableObjectAlarm(stub);

    const statusAfter = (await (
      await SELF.fetch("https://sentinel.test/api/status", { headers: ADMIN_AUTH })
    ).json()) as {
      pendingOutboxCount: number;
      metrics: { lastNotificationStatus: string };
    };
    expect(statusAfter.pendingOutboxCount).toBe(0);
    expect(statusAfter.metrics.lastNotificationStatus).toContain("SENT (STARTUP)");
    expect(mock.sentTelegramPayloads).toHaveLength(1);
  });

  it("17. alarm scheduler recovers and reschedules after an unexpected runtime exception", async () => {
    installFetchMock({ nowShowing: false });
    await SELF.fetch("https://sentinel.test/api/start", {
      method: "POST",
      headers: ADMIN_AUTH,
    });

    const id = env.SENTINEL_MONITOR.idFromName("cineplex-sentinel-primary");
    const stub = env.SENTINEL_MONITOR.get(id) as DurableObjectStub<SentinelMonitor>;

    await runInDurableObject(stub, async (instance) => {
      const spy = vi
        .spyOn(instance, "executeScan")
        .mockRejectedValueOnce(new Error("Simulated unexpected crash"));
      await instance.alarm();
      spy.mockRestore();
    });

    const status = (await (
      await SELF.fetch("https://sentinel.test/api/status", { headers: ADMIN_AUTH })
    ).json()) as {
      scheduledAlarmAt: string | null;
      metrics: { nextCheckAt: string | null };
    };

    expect(status.scheduledAlarmAt).not.toBeNull();
    expect(status.metrics.nextCheckAt).not.toBeNull();
  });

  it("22 & 24. preserves last verified movie_state after transient scan failure and keeps alarm scheduled", async () => {
    const mock = installFetchMock({ nowShowing: false });
    await SELF.fetch("https://sentinel.test/api/start", {
      method: "POST",
      headers: ADMIN_AUTH,
    });

    mock.apiStatus = 503;
    const id = env.SENTINEL_MONITOR.idFromName("cineplex-sentinel-primary");
    const stub = env.SENTINEL_MONITOR.get(id);
    await runDurableObjectAlarm(stub);

    const statusRes = await SELF.fetch("https://sentinel.test/api/status", { headers: ADMIN_AUTH });
    const status = (await statusRes.json()) as {
      movie: { releaseStatus: string; slug: string };
      metrics: { failedChecks: number; nextCheckAt: string | null };
    };

    expect(status.movie.slug).toBe("avengers-doomsday");
    expect(status.movie.releaseStatus).toBe("COMING_SOON");
    expect(status.metrics.failedChecks).toBe(1);
    expect(status.metrics.nextCheckAt).not.toBeNull();
  });

  it("14 & 15. handles HTTP 429 backoff and suspends polling without bypass on HTTP 403", async () => {
    const mock = installFetchMock({ apiStatus: 429, retryAfter: "60" });
    await SELF.fetch("https://sentinel.test/api/start", {
      method: "POST",
      headers: ADMIN_AUTH,
    });
    const rlStatus = (await (
      await SELF.fetch("https://sentinel.test/api/status", { headers: ADMIN_AUTH })
    ).json()) as { sources: Array<{ sourceName: string; status: string; suspended: boolean }> };
    const scRl = rlStatus.sources.find((s) => s.sourceName === "starcineplex-api");
    expect(scRl?.status).toBe("RATE_LIMITED");
    expect(scRl?.suspended).toBe(false);

    mock.apiStatus = 403;
    const id = env.SENTINEL_MONITOR.idFromName("cineplex-sentinel-primary");
    const stub = env.SENTINEL_MONITOR.get(id);
    await runDurableObjectAlarm(stub);

    const blkStatus = (await (
      await SELF.fetch("https://sentinel.test/api/status", { headers: ADMIN_AUTH })
    ).json()) as {
      sources: Array<{ sourceName: string; status: string; suspended: boolean; alertSent: boolean }>;
    };
    const scBlk = blkStatus.sources.find((s) => s.sourceName === "starcineplex-api");
    expect(scBlk?.status).toBe("BLOCKED");
    expect(scBlk?.suspended).toBe(true);
    expect(scBlk?.alertSent).toBe(true);
  });

  it("20. rejects unauthorized Telegram webhooks and chat IDs, accepts authorized commands", async () => {
    const mock = installFetchMock({ nowShowing: false });

    const badSecret = await SELF.fetch("https://sentinel.test/telegram/webhook", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "wrong" },
      body: JSON.stringify({ message: { chat: { id: 999999999 }, text: "/status" } }),
    });
    expect(badSecret.status).toBe(401);

    const badUser = await SELF.fetch("https://sentinel.test/telegram/webhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Telegram-Bot-Api-Secret-Token": "test-webhook-secret",
      },
      body: JSON.stringify({ message: { chat: { id: 123456 }, text: "/pause" } }),
    });
    const badUserJson = (await badUser.json()) as { ok: boolean; ignored: boolean };
    expect(badUserJson.ok).toBe(false);
    expect(badUserJson.ignored).toBe(true);

    const goodCmd = await SELF.fetch("https://sentinel.test/telegram/webhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Telegram-Bot-Api-Secret-Token": "test-webhook-secret",
      },
      body: JSON.stringify({ message: { chat: { id: 999999999 }, text: "/interval 45" } }),
    });
    expect(goodCmd.status).toBe(200);
    const status = (await (
      await SELF.fetch("https://sentinel.test/api/status", { headers: ADMIN_AUTH })
    ).json()) as { primaryIntervalSec: number };
    expect(status.primaryIntervalSec).toBe(45);
    expect(mock.sentTelegramPayloads.some((p) => p.text.includes("45s"))).toBe(true);
  });

  it("runs simulation mode producing exactly one logical NOW_SHOWING event with TEST prefix", async () => {
    const mock = installFetchMock({ nowShowing: false });
    const simRes = await SELF.fetch("https://sentinel.test/api/simulate", {
      method: "POST",
      headers: ADMIN_AUTH,
    });
    expect(simRes.status).toBe(200);
    const sim = (await simRes.json()) as {
      ok: boolean;
      firstTransitionEventCount: number;
      repeatCheckEventCount: number;
      eventType: string;
      telegramSent: boolean;
    };
    expect(sim.ok).toBe(true);
    expect(sim.firstTransitionEventCount).toBe(1);
    expect(sim.repeatCheckEventCount).toBe(0);
    expect(sim.eventType).toBe("NOW_SHOWING");
    expect(sim.telegramSent).toBe(true);
    expect(mock.sentTelegramPayloads[0]?.text.startsWith("<b>TEST</b>")).toBe(true);
  });

  it("sends one failure warning at threshold (no spam) and one recovery alert when healthy again", async () => {
    const mock = installFetchMock({ nowShowing: false });
    await SELF.fetch("https://sentinel.test/api/start", {
      method: "POST",
      headers: ADMIN_AUTH,
    });

    const id = env.SENTINEL_MONITOR.idFromName("cineplex-sentinel-primary");
    const stub = env.SENTINEL_MONITOR.get(id);

    mock.apiStatus = 503;
    for (let i = 0; i < 4; i++) {
      await runDurableObjectAlarm(stub);
    }
    const failAlerts = mock.sentTelegramPayloads.filter((p) =>
      p.text.includes("CINEPLEX SENTINEL WARNING")
    );
    expect(failAlerts).toHaveLength(1);

    mock.apiStatus = null;
    await runDurableObjectAlarm(stub);
    await runDurableObjectAlarm(stub);
    const recoveryAlerts = mock.sentTelegramPayloads.filter((p) =>
      p.text.includes("CINEPLEX SENTINEL RECOVERED")
    );
    expect(recoveryAlerts).toHaveLength(1);
  });

  it("handles all authorized Telegram commands and enforces /check rate limiting", async () => {
    const mock = installFetchMock({ nowShowing: false });

    const sendCmd = (text: string) =>
      SELF.fetch("https://sentinel.test/telegram/webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Telegram-Bot-Api-Secret-Token": "test-webhook-secret",
        },
        body: JSON.stringify({ message: { chat: { id: 999999999 }, text } }),
      });

    for (const cmd of ["/start", "/help", "/status", "/health", "/movies", "/test", "/pause", "/resume"]) {
      const res = await sendCmd(cmd);
      expect(res.status).toBe(200);
    }

    await sendCmd("/check");
    await sendCmd("/check");
    expect(mock.sentTelegramPayloads.some((p) => p.text.includes("Manual Scan Complete"))).toBe(true);
    expect(mock.sentTelegramPayloads.some((p) => p.text.includes("Please wait"))).toBe(true);
  });

  it("handles friend /start approval flow, /adduser, /subscribers, multi-user 4x burst, and /removeuser", async () => {
    const mock = installFetchMock({ nowShowing: false });
    const sendAs = (chatId: number, text: string, firstName = "User") =>
      SELF.fetch("https://sentinel.test/telegram/webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Telegram-Bot-Api-Secret-Token": "test-webhook-secret",
        },
        body: JSON.stringify({
          message: {
            chat: { id: chatId, type: "private", first_name: firstName },
            from: { id: chatId, first_name: firstName, username: firstName.toLowerCase() },
            text,
          },
        }),
      });

    const friendStart = await sendAs(555666777, "/start", "Rafi");
    expect((await friendStart.json()) as { ok: boolean }).toMatchObject({ ok: false, ignored: true });
    expect(
      mock.sentTelegramPayloads.some(
        (p) => p.chat_id === "999999999" && p.text.includes("/adduser 555666777 Rafi")
      )
    ).toBe(true);

    await sendAs(999999999, "/adduser 555666777 Rafi");
    await sendAs(999999999, "/subscribers");
    expect(
      mock.sentTelegramPayloads.some(
        (p) => p.chat_id === "999999999" && p.text.includes("Rafi") && p.text.includes("555666777")
      )
    ).toBe(true);
    expect(
      mock.sentTelegramPayloads.some(
        (p) => p.chat_id === "555666777" && p.text.includes("Approved!")
      )
    ).toBe(true);

    await SELF.fetch("https://sentinel.test/api/start", { method: "POST", headers: ADMIN_AUTH });
    expect(
      mock.sentTelegramPayloads.some(
        (p) => p.chat_id === "555666777" && p.text.includes("CINEPLEX SENTINEL STARTED")
      )
    ).toBe(false);

    mock.nowShowing = true;
    const id = env.SENTINEL_MONITOR.idFromName("cineplex-sentinel-primary");
    const stub = env.SENTINEL_MONITOR.get(id);
    await runDurableObjectAlarm(stub);

    const adminAlerts = mock.sentTelegramPayloads.filter(
      (p) => p.chat_id === "999999999" && p.text.includes("DOOMSDAY IS NOW SHOWING!")
    );
    const friendAlerts = mock.sentTelegramPayloads.filter(
      (p) => p.chat_id === "555666777" && p.text.includes("DOOMSDAY IS NOW SHOWING!")
    );
    expect(adminAlerts).toHaveLength(4);
    expect(friendAlerts).toHaveLength(4);

    await sendAs(999999999, "/removeuser 555666777");
    expect(
      mock.sentTelegramPayloads.some(
        (p) => p.chat_id === "999999999" && p.text.includes("Removed subscriber")
      )
    ).toBe(true);
  });

  it("monitors Blockbuster Cinemas alongside Star Cineplex and sends 4x burst when Doomsday drops", async () => {
    const mock = installFetchMock({ nowShowing: false, blockbusterLive: false });
    await SELF.fetch("https://sentinel.test/api/start", { method: "POST", headers: ADMIN_AUTH });
    const countBefore = mock.sentTelegramPayloads.length;

    mock.blockbusterLive = true;
    const id = env.SENTINEL_MONITOR.idFromName("cineplex-sentinel-primary");
    const stub = env.SENTINEL_MONITOR.get(id) as DurableObjectStub<SentinelMonitor>;
    await runInDurableObject(stub, (instance) => {
      (instance as unknown as { lastBlockbusterCheckAt: number }).lastBlockbusterCheckAt = 0;
    });
    await runDurableObjectAlarm(stub);

    const bbAlerts = mock.sentTelegramPayloads
      .slice(countBefore)
      .filter((p) => p.text.includes("BLOCKBUSTER CINEMAS"));
    expect(bbAlerts.length).toBeGreaterThanOrEqual(4);
    const countAfterDrop = mock.sentTelegramPayloads.length;

    await runInDurableObject(stub, (instance) => {
      (instance as unknown as { lastBlockbusterCheckAt: number }).lastBlockbusterCheckAt = 0;
    });
    await runDurableObjectAlarm(stub);
    expect(mock.sentTelegramPayloads).toHaveLength(countAfterDrop);
  });

  it("sends exactly 1 alert (not 4x burst) when NEW_SHOWTIMES are added", async () => {
    const mock = installFetchMock({ nowShowing: true, activeShow: true });
    await SELF.fetch("https://sentinel.test/api/start", { method: "POST", headers: ADMIN_AUTH });
    const simRes = await SELF.fetch("https://sentinel.test/api/simulate?burst=1&scenario=new-show", {
      method: "POST",
      headers: ADMIN_AUTH,
    });
    expect(simRes.status).toBe(200);
    const sim = (await simRes.json()) as {
      ok: boolean;
      eventType: string;
      telegramSentCount: number;
    };
    expect(sim.ok).toBe(true);
    expect(sim.eventType).toBe("NEW_SHOWTIMES");
    expect(sim.telegramSentCount).toBe(1);
    const lastPayload = mock.sentTelegramPayloads[mock.sentTelegramPayloads.length - 1];
    expect(lastPayload?.text).toContain("NEW DOOMSDAY SHOWTIMES");
    expect(lastPayload?.text).not.toContain("ALERT 1/4");
  });

  it("broadcasts an admin announcement to admin and all subscribers via /api/broadcast", async () => {
    const mock = installFetchMock({ nowShowing: false });
    await SELF.fetch("https://sentinel.test/telegram/webhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Telegram-Bot-Api-Secret-Token": "test-webhook-secret",
      },
      body: JSON.stringify({
        message: { chat: { id: 999999999 }, text: "/adduser 777888999 FriendOne" },
      }),
    });

    const badRes = await SELF.fetch("https://sentinel.test/api/broadcast", {
      method: "POST",
      headers: { ...ADMIN_AUTH, "Content-Type": "application/json" },
      body: JSON.stringify({ message: "   " }),
    });
    expect(badRes.status).toBe(400);

    const res = await SELF.fetch("https://sentinel.test/api/broadcast", {
      method: "POST",
      headers: { ...ADMIN_AUTH, "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Pausing for now, see you next banger!" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      adminNotified: boolean;
      subscribersNotified: number;
      subscribersTotal: number;
    };
    expect(body).toMatchObject({
      ok: true,
      adminNotified: true,
      subscribersNotified: 1,
      subscribersTotal: 1,
    });
    expect(
      mock.sentTelegramPayloads.some(
        (p) => p.chat_id === "999999999" && p.text.includes("next banger")
      )
    ).toBe(true);
    expect(
      mock.sentTelegramPayloads.some(
        (p) => p.chat_id === "777888999" && p.text.includes("next banger")
      )
    ).toBe(true);
  });
});
