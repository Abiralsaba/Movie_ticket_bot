import { DurableObject } from "cloudflare:workers";
import {
  BLOCKBUSTER_BASE_URL,
  BLOCKBUSTER_MOVIE_KEY,
  BLOCKBUSTER_SOURCE_NAME,
  parseBlockbusterScheduleHtml,
  runBlockbusterConnectivityProbe,
  scanBlockbusterCinemas,
} from "./blockbuster.ts";
import {
  clampInt,
  getRuntimeSettings,
  MANUAL_CHECK_COOLDOWN_MS,
  MAX_OUTBOX_ATTEMPTS,
  MAX_PRIMARY_INTERVAL_SEC,
  MIN_PRIMARY_INTERVAL_SEC,
  SITE_BASE_URL,
  VENUE_CACHE_TTL_MS,
} from "./config.ts";
import {
  fetchVenueAndHallLookup,
  runConnectivityProbe,
  scanStarCineplex,
  SourceFetchError,
} from "./starcineplex.ts";
import {
  buildMovieSnapshot,
  detectEvents,
  formatStatusLabel,
  hasSnapshotMateriallyChanged,
} from "./state-machine.ts";
import { SentinelStorage } from "./storage.ts";
import {
  isAuthorizedChat,
  renderEventNotification,
  renderHealthCommand,
  renderHelpCommand,
  renderMoviesCommand,
  renderStartCommand,
  renderStatusCommand,
  renderTestMessage,
  sendTelegramMessage,
} from "./telegram.ts";
import type {
  DetectedEvent,
  Env,
  InlineButton,
  MovieObservation,
  MovieSnapshot,
  ShowtimeInfo,
} from "./types.ts";
import { computeBackoffMs, escapeHtml, safeLog, sha256Hex } from "./utils.ts";

const PRIMARY_SOURCE_NAME = "starcineplex-api";
const URGENT_BURST_EVENTS = new Set([
  "NOW_SHOWING",
  "ADVANCE_BOOKING",
  "BOOKING_AVAILABLE",
]);
const SUBSCRIBER_MOVIE_EVENTS = new Set([
  "NOW_SHOWING",
  "ADVANCE_BOOKING",
  "BOOKING_AVAILABLE",
  "BD_RELEASE_ANNOUNCED",
  "NEW_SHOWTIMES",
]);

function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class SentinelMonitor extends DurableObject<Env> {
  private readonly store: SentinelStorage;
  private readonly settings: ReturnType<typeof getRuntimeSettings>;
  private isScanning = false;
  private lastBlockbusterCheckAt = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.settings = getRuntimeSettings(env);
    this.store = new SentinelStorage(ctx.storage.sql);
    this.store.initialize({
      movieSlug: this.settings.movieSlug,
      movieTitle: this.settings.movieTitle,
      primaryIntervalSec: this.settings.primaryIntervalSec,
      catalogueIntervalSec: this.settings.catalogueIntervalSec,
      failureAlertThreshold: this.settings.failureAlertThreshold,
    });
  }

  override async alarm(): Promise<void> {
    const config = this.store.getConfig();
    if (!config.enabled) {
      safeLog("info", "Alarm fired while monitoring is paused; skipping scan");
      return;
    }

    let nextDelayMs = config.primaryIntervalSec * 1000;
    let keepScheduling = true;

    try {
      const health = this.store.getSourceHealth(PRIMARY_SOURCE_NAME);
      if (health.suspended) {
        safeLog("warn", "Primary source is suspended due to access restriction; flushing outbox only");
        await this.flushOutbox();
        keepScheduling = this.store.countPendingOutbox() > 0;
        nextDelayMs = 60_000;
        return;
      }

      const cycle = await this.executeScan({ forceCatalogue: false });
      nextDelayMs = cycle.nextDelayMs;
      keepScheduling = !cycle.suspended;
    } catch (err) {
      safeLog("error", "Unhandled exception in alarm cycle", {
        error: err instanceof Error ? err.message : String(err),
      });
      try {
        const metrics = this.store.getMetrics();
        nextDelayMs = computeBackoffMs(
          Math.max(1, metrics.consecutiveFailures + 1),
          config.primaryIntervalSec * 1000
        );
      } catch {
        nextDelayMs = config.primaryIntervalSec * 1000;
      }
    } finally {
      try {
        await this.flushOutbox();
      } catch (err) {
        safeLog("error", "Outbox flush failed inside alarm finally", {
          error: err instanceof Error ? err.message : String(err),
        });
      }

      const latestCfg = this.store.getConfig();
      const pendingOutbox = this.store.countPendingOutbox();
      if (latestCfg.enabled && (keepScheduling || pendingOutbox > 0)) {
        const clampedDelay = Math.max(5_000, nextDelayMs);
        await this.scheduleNextAlarm(clampedDelay);
      } else {
        const metrics = this.store.getMetrics();
        metrics.nextCheckAt = null;
        this.store.saveMetrics(metrics);
      }
    }
  }

  private async scheduleNextAlarm(delayMs: number): Promise<string> {
    const nextMs = Date.now() + delayMs;
    await this.ctx.storage.setAlarm(nextMs);
    const nextIso = new Date(nextMs).toISOString();
    const metrics = this.store.getMetrics();
    metrics.nextCheckAt = nextIso;
    this.store.saveMetrics(metrics);
    return nextIso;
  }

  async executeScan(options: { forceCatalogue: boolean }): Promise<{
    ok: boolean;
    snapshot: MovieSnapshot | null;
    eventsEnqueued: number;
    nextDelayMs: number;
    suspended: boolean;
    error?: string;
  }> {
    const config = this.store.getConfig();
    if (this.isScanning) {
      return {
        ok: true,
        snapshot: this.store.getMovieSnapshot(this.settings.movieSlug),
        eventsEnqueued: 0,
        nextDelayMs: config.primaryIntervalSec * 1000,
        suspended: false,
      };
    }

    this.isScanning = true;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const metrics = this.store.getMetrics();
    const health = this.store.getSourceHealth(PRIMARY_SOURCE_NAME);

    try {
      const movies = this.store.getMonitoredMovies();
      const target = movies.find((m) => m.slug === this.settings.movieSlug) ?? {
        slug: this.settings.movieSlug,
        title: this.settings.movieTitle,
        movieId: null,
        enabled: true,
      };

      const venueCache = this.store.getVenueCache();
      if (venueCache.venues.size === 0 || nowMs - venueCache.updatedAt > VENUE_CACHE_TTL_MS) {
        try {
          const fresh = await fetchVenueAndHallLookup(this.settings.orgId);
          this.store.saveVenueCache(fresh.venues, fresh.halls, nowMs);
          venueCache.venues = fresh.venues;
          venueCache.halls = fresh.halls;
          config.lastVenueRefreshAt = nowMs;
        } catch (err) {
          safeLog("warn", "Venue cache refresh skipped due to error", {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      const includeCatalogues =
        options.forceCatalogue ||
        !config.initialized ||
        nowMs - config.lastCatalogueCheckAt >= config.catalogueIntervalSec * 1000;

      const shouldScanBlockbuster =
        options.forceCatalogue ||
        this.store.getMovieSnapshot(BLOCKBUSTER_MOVIE_KEY) === null ||
        nowMs - this.lastBlockbusterCheckAt >= 60_000;
      const bbEventsEnqueued = shouldScanBlockbuster
        ? await this.scanBlockbusterIsolated(includeCatalogues, nowMs)
        : 0;

      const scan = await scanStarCineplex({
        orgId: this.settings.orgId,
        targetSlug: target.slug,
        targetTitle: target.title,
        knownMovieId: target.movieId,
        includeCatalogues,
        venueLookup: { venues: venueCache.venues, halls: venueCache.halls },
        nowMs,
      });

      if (scan.needsVenueRefresh && venueCache.venues.size > 0) {
        this.store.saveVenueCache(venueCache.venues, venueCache.halls, nowMs);
        config.lastVenueRefreshAt = nowMs;
      }

      if (scan.observation.movieId && scan.observation.movieId !== target.movieId) {
        this.store.updateMovieId(target.slug, scan.observation.movieId, scan.observation.title);
      }

      const previousSnapshot = this.store.getMovieSnapshot(target.slug);
      const nextSnapshot = buildMovieSnapshot(scan.observation, previousSnapshot, nowMs);
      const isInitialScan = !config.initialized;

      if (isInitialScan || hasSnapshotMateriallyChanged(previousSnapshot, nextSnapshot)) {
        this.store.saveMovieSnapshot(nextSnapshot);
      }

      const events = await detectEvents(previousSnapshot, nextSnapshot, {
        isInitialScan,
        alreadyAlertedBookingLive: this.store.hasRecordedBookingLive(target.slug),
      });
      let eventsEnqueued = 0;
      for (const evt of events) {
        const rendered = renderEventNotification(evt);
        if (this.store.recordEventAndEnqueue(evt, rendered.text, rendered.buttons, nowMs)) {
          eventsEnqueued++;
        }
      }

      const wasAlerting = health.alertSent;
      if (wasAlerting) {
        const recFp = await sha256Hex(
          `recovery:${PRIMARY_SOURCE_NAME}:${health.lastErrorAt ?? nowIso}`
        );
        const recEvent: DetectedEvent = {
          fingerprint: recFp,
          movieSlug: target.slug,
          eventType: "SYSTEM_RECOVERY",
          summary: "Monitoring recovered successfully",
          payload: { source: PRIMARY_SOURCE_NAME },
          detectedAt: nowIso,
        };
        const rendered = renderEventNotification(recEvent);
        if (this.store.recordEventAndEnqueue(recEvent, rendered.text, rendered.buttons, nowMs)) {
          eventsEnqueued++;
        }
      }

      if (health.status !== "HEALTHY" || health.consecutiveFailures > 0 || !health.lastSuccessAt) {
        this.store.saveSourceHealth({
          sourceName: PRIMARY_SOURCE_NAME,
          status: "HEALTHY",
          consecutiveFailures: 0,
          lastSuccessAt: nowIso,
          lastErrorAt: health.lastErrorAt,
          lastErrorMessage: null,
          nextRetryAt: null,
          alertSent: false,
          suspended: false,
        });
      }

      const prevTotal = metrics.successfulChecks;
      metrics.totalChecks += 1;
      metrics.successfulChecks += 1;
      metrics.consecutiveFailures = 0;
      metrics.avgResponseTimeMs =
        prevTotal === 0
          ? scan.avgResponseTimeMs
          : Math.round((metrics.avgResponseTimeMs * Math.min(prevTotal, 49) + scan.avgResponseTimeMs) / Math.min(prevTotal + 1, 50));
      metrics.lastCheckAt = nowIso;
      metrics.lastSuccessAt = nowIso;
      this.store.saveMetrics(metrics);

      if (includeCatalogues || !config.initialized) {
        config.initialized = true;
        if (includeCatalogues) config.lastCatalogueCheckAt = nowMs;
        this.store.saveConfig(config);
      }

      return {
        ok: true,
        snapshot: nextSnapshot,
        eventsEnqueued: eventsEnqueued + bbEventsEnqueued,
        nextDelayMs: config.primaryIntervalSec * 1000,
        suspended: false,
      };
    } catch (err) {

      const isSourceErr = err instanceof SourceFetchError;
      const errMsg = err instanceof Error ? err.message : String(err);
      const kind = isSourceErr ? err.kind : "NETWORK_ERROR";
      const retryAfterSec = isSourceErr ? err.retryAfterSeconds : null;

      const consecutiveFailures = health.consecutiveFailures + 1;
      const isBlocked = kind === "BLOCKED";
      const isRateLimited = kind === "RATE_LIMITED";

      const nextDelayMs = isBlocked
        ? 0
        : computeBackoffMs(
            consecutiveFailures,
            config.primaryIntervalSec * 1000,
            10 * 60 * 1000,
            retryAfterSec
          );
      const nextRetryAt = isBlocked ? null : new Date(nowMs + nextDelayMs).toISOString();

      const shouldAlert =
        !health.alertSent && (isBlocked || consecutiveFailures >= config.failureAlertThreshold);

      const lastVerifiedSuccessAt = metrics.lastSuccessAt ?? health.lastSuccessAt;
      if (shouldAlert) {
        const failFp = await sha256Hex(
          `failure:${PRIMARY_SOURCE_NAME}:${lastVerifiedSuccessAt ?? "never"}:${kind}:${isBlocked ? "blocked" : "threshold"}`
        );
        const failEvent: DetectedEvent = {
          fingerprint: failFp,
          movieSlug: this.settings.movieSlug,
          eventType: "SYSTEM_FAILURE",
          summary: errMsg,
          payload: {
            source: isSourceErr ? err.sourceName : PRIMARY_SOURCE_NAME,
            problem: isBlocked
              ? `${errMsg}. Automated polling suspended to respect site access controls.`
              : errMsg,
            consecutiveFailures,
            lastSuccessAt: lastVerifiedSuccessAt,
            nextRetryAt,
          },
          detectedAt: nowIso,
        };
        const rendered = renderEventNotification(failEvent);
        this.store.recordEventAndEnqueue(failEvent, rendered.text, rendered.buttons, nowMs);
      }

      this.store.saveSourceHealth({
        sourceName: PRIMARY_SOURCE_NAME,
        status: isBlocked ? "BLOCKED" : isRateLimited ? "RATE_LIMITED" : "ERROR",
        consecutiveFailures,
        lastSuccessAt: lastVerifiedSuccessAt,
        lastErrorAt: nowIso,
        lastErrorMessage: errMsg.slice(0, 300),
        nextRetryAt,
        alertSent: health.alertSent || shouldAlert,
        suspended: isBlocked,
      });

      metrics.totalChecks += 1;
      metrics.failedChecks += 1;
      metrics.consecutiveFailures = consecutiveFailures;
      metrics.lastCheckAt = nowIso;
      this.store.saveMetrics(metrics);

      safeLog("warn", "Star Cineplex scan failed; preserved previous verified state", {
        kind,
        consecutiveFailures,
        suspended: isBlocked,
        error: errMsg,
      });

      return {
        ok: false,
        snapshot: this.store.getMovieSnapshot(this.settings.movieSlug),
        eventsEnqueued: shouldAlert ? 1 : 0,
        nextDelayMs: nextDelayMs || config.primaryIntervalSec * 1000,
        suspended: isBlocked,
        error: errMsg,
      };
    } finally {
      this.isScanning = false;
    }
  }

  private async scanBlockbusterIsolated(includeHomeCheck: boolean, nowMs: number): Promise<number> {
    this.lastBlockbusterCheckAt = nowMs;
    const bbHealth = this.store.getSourceHealth(BLOCKBUSTER_SOURCE_NAME);
    if (bbHealth.suspended) return 0;

    const nowIso = new Date(nowMs).toISOString();
    try {
      const scan = await scanBlockbusterCinemas({
        targetTitle: this.settings.movieTitle,
        includeHomeCheck,
        nowMs,
      });

      const prevBb = this.store.getMovieSnapshot(BLOCKBUSTER_MOVIE_KEY);
      const nextBb = buildMovieSnapshot(scan.observation, prevBb, nowMs);

      if (!prevBb || hasSnapshotMateriallyChanged(prevBb, nextBb)) {
        this.store.saveMovieSnapshot(nextBb);
      }

      const rawEvents = await detectEvents(prevBb, nextBb, {
        isInitialScan: !prevBb,
        alreadyAlertedBookingLive: this.store.hasRecordedBookingLive(BLOCKBUSTER_MOVIE_KEY),
      });
      const actionableEvents = rawEvents.filter((e) => e.eventType !== "STARTUP");
      let enqueued = 0;
      for (const evt of actionableEvents) {
        const rendered = renderEventNotification(evt);
        if (this.store.recordEventAndEnqueue(evt, rendered.text, rendered.buttons, nowMs)) {
          enqueued++;
        }
      }

      if (bbHealth.status !== "HEALTHY" || bbHealth.consecutiveFailures > 0 || !bbHealth.lastSuccessAt) {
        this.store.saveSourceHealth({
          sourceName: BLOCKBUSTER_SOURCE_NAME,
          status: "HEALTHY",
          consecutiveFailures: 0,
          lastSuccessAt: nowIso,
          lastErrorAt: bbHealth.lastErrorAt,
          lastErrorMessage: null,
          nextRetryAt: null,
          alertSent: false,
          suspended: false,
        });
      }

      return enqueued;
    } catch (err) {
      const isSourceErr = err instanceof SourceFetchError;
      const errMsg = err instanceof Error ? err.message : String(err);
      const kind = isSourceErr ? err.kind : "NETWORK_ERROR";
      const isBlocked = kind === "BLOCKED";
      const isRateLimited = kind === "RATE_LIMITED";

      this.store.saveSourceHealth({
        sourceName: BLOCKBUSTER_SOURCE_NAME,
        status: isBlocked ? "BLOCKED" : isRateLimited ? "RATE_LIMITED" : "ERROR",
        consecutiveFailures: bbHealth.consecutiveFailures + 1,
        lastSuccessAt: bbHealth.lastSuccessAt,
        lastErrorAt: nowIso,
        lastErrorMessage: errMsg.slice(0, 300),
        nextRetryAt: null,
        alertSent: bbHealth.alertSent,
        suspended: isBlocked,
      });

      safeLog("warn", "Blockbuster Cinemas scan failed; Star Cineplex unaffected", {
        kind,
        error: errMsg,
      });
      return 0;
    }
  }

  async flushOutbox(): Promise<{ sent: number; failed: number }> {
    const botToken = this.env.TELEGRAM_BOT_TOKEN ?? "";
    const chatId = this.env.TELEGRAM_CHAT_ID ?? "";
    const nowMs = Date.now();
    const due = this.store.getDueOutboxItems(nowMs, 5);
    let sent = 0;
    let failed = 0;

    for (const item of due) {
      const buttons: InlineButton[] = item.buttonsJson
        ? (JSON.parse(item.buttonsJson) as InlineButton[])
        : [];
      const isUrgent = URGENT_BURST_EVENTS.has(item.eventType);
      const totalBuzzes = isUrgent ? this.settings.urgentAlertBurstCount : 1;
      const firstText =
        totalBuzzes > 1 ? `🔔 <b>ALERT 1/${totalBuzzes}</b>\n\n${item.text}` : item.text;
      const result = await sendTelegramMessage(botToken, chatId, firstText, buttons);

      if (result.ok) {
        const extraChatIds = SUBSCRIBER_MOVIE_EVENTS.has(item.eventType)
          ? this.store
              .getSubscribers()
              .map((s) => s.chatId)
              .filter((id) => id !== chatId)
          : [];

        if (extraChatIds.length > 0) {
          await Promise.allSettled(
            extraChatIds.map((subId) => sendTelegramMessage(botToken, subId, firstText, buttons))
          );
        }

        for (let buzz = 2; buzz <= totalBuzzes; buzz++) {
          await sleepMs(this.settings.urgentAlertBurstDelayMs);
          const followUp = `🔔 <b>ALERT ${buzz}/${totalBuzzes} — HURRY!</b>\n\n${item.text}`;
          await Promise.allSettled([
            sendTelegramMessage(botToken, chatId, followUp, buttons),
            ...extraChatIds.map((subId) => sendTelegramMessage(botToken, subId, followUp, buttons)),
          ]);
        }

        const sentIso = new Date().toISOString();
        this.store.markOutboxSent(item.id, sentIso);
        const metrics = this.store.getMetrics();
        metrics.lastNotificationStatus =
          totalBuzzes > 1
            ? `SENT (${item.eventType} x${totalBuzzes}) at ${sentIso}`
            : `SENT (${item.eventType}) at ${sentIso}`;
        this.store.saveMetrics(metrics);
        sent++;
      } else {
        const nextAttempts = item.attempts + 1;
        const terminal = nextAttempts >= MAX_OUTBOX_ATTEMPTS;
        const backoff = computeBackoffMs(nextAttempts, 15_000, 15 * 60 * 1000, result.retryAfterSeconds);
        this.store.markOutboxRetry(
          item.id,
          nextAttempts,
          Date.now() + backoff,
          result.error ?? "Telegram delivery failed",
          terminal
        );
        const metrics = this.store.getMetrics();
        metrics.lastNotificationStatus = terminal
          ? `FAILED (${item.eventType}): ${result.error ?? "unknown"}`
          : `RETRYING (${item.eventType}, attempt ${nextAttempts})`;
        this.store.saveMetrics(metrics);
        failed++;
      }
    }

    return { sent, failed };
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();

    if (method === "GET" && path === "/internal/health") {
      const cfg = this.store.getConfig();
      const health = this.store.getSourceHealth(PRIMARY_SOURCE_NAME);
      return Response.json({
        status: health.suspended ? "degraded" : "ok",
        monitoringEnabled: cfg.enabled,
        sourceStatus: health.status,
        version: this.settings.appVersion,
      });
    }

    if (method === "GET" && path === "/internal/status") {
      return Response.json(await this.getDetailedStatus());
    }

    if (method === "POST" && (path === "/internal/start" || path === "/internal/resume")) {
      const res = await this.startOrResume(path === "/internal/start");
      return Response.json(res);
    }

    if (method === "POST" && path === "/internal/pause") {
      await this.pauseMonitoring();
      return Response.json({ ok: true, enabled: false });
    }

    if (method === "POST" && path === "/internal/check") {
      const bypassRateLimit = url.searchParams.get("force") === "1";
      const res = await this.triggerManualCheck(bypassRateLimit);
      return Response.json(res, { status: res.rateLimited ? 429 : 200 });
    }

    if (method === "POST" && path === "/internal/test-notification") {
      const includeSubscribers = url.searchParams.get("all") === "1";
      const res = await this.sendTestNotification(includeSubscribers);
      return Response.json(res, { status: res.ok ? 200 : 502 });
    }

    if (method === "POST" && path === "/internal/connectivity-test") {
      const [scReport, bbResults] = await Promise.all([
        runConnectivityProbe(this.settings.orgId, this.settings.movieSlug),
        runBlockbusterConnectivityProbe(this.settings.movieTitle),
      ]);
      const allResults = [...scReport.results, ...bbResults];
      const ok = scReport.ok && bbResults.every((r) => r.ok);
      return Response.json(
        { ok, probedAt: scReport.probedAt, results: allResults },
        { status: ok ? 200 : 502 }
      );
    }

    if (method === "POST" && path === "/internal/simulate") {
      const sendTelegram = url.searchParams.get("notify") !== "0";
      const useBurst = url.searchParams.get("burst") === "1";
      const includeSubscribers = url.searchParams.get("all") === "1";
      const rawScenario = url.searchParams.get("scenario");
      const scenario =
        rawScenario === "new-show"
          ? "new-show"
          : rawScenario === "blockbuster"
            ? "blockbuster"
            : "now-showing";
      const res = await this.runSimulation(sendTelegram, useBurst, includeSubscribers, scenario);
      return Response.json(res);
    }

    if (method === "POST" && path === "/internal/broadcast") {
      const body = (await request.json().catch(() => null)) as { message?: string } | null;
      const message = typeof body?.message === "string" ? body.message.trim() : "";
      if (!message || message.length > 3500) {
        return Response.json({ ok: false, error: "Provide a message between 1 and 3500 characters" }, { status: 400 });
      }
      const res = await this.broadcastAnnouncement(message);
      return Response.json(res, { status: res.ok ? 200 : 502 });
    }

    if (method === "POST" && path === "/internal/telegram-update") {
      const payload = (await request.json().catch(() => null)) as {
        message?: {
          chat?: { id?: number | string; type?: string; first_name?: string; last_name?: string; username?: string };
          from?: { id?: number | string; first_name?: string; last_name?: string; username?: string };
          text?: string;
        };
      } | null;
      const result = await this.handleTelegramUpdate(payload);
      return Response.json(result);
    }

    return Response.json({ error: "Not found" }, { status: 404 });
  }

  private async getDetailedStatus() {
    const config = this.store.getConfig();
    const snapshot = this.store.getMovieSnapshot(this.settings.movieSlug);
    const bbSnapshot = this.store.getMovieSnapshot(BLOCKBUSTER_MOVIE_KEY);
    const metrics = this.store.getMetrics();
    const sources = this.store.getAllSourceHealth().map((s) => ({
      ...s,
      lastSuccessAt:
        s.status === "HEALTHY" && metrics.lastSuccessAt ? metrics.lastSuccessAt : s.lastSuccessAt,
    }));
    const rawAlarmMs = await this.ctx.storage.getAlarm();
    const scheduledAlarmAt = rawAlarmMs !== null ? new Date(rawAlarmMs).toISOString() : null;
    const lastSuccessfulCheckAt = metrics.lastSuccessAt ?? snapshot?.lastSuccessfulCheckAt ?? null;
    return {
      monitoringEnabled: config.enabled,
      primaryIntervalSec: config.primaryIntervalSec,
      catalogueIntervalSec: config.catalogueIntervalSec,
      scheduledAlarmAt,
      movie: snapshot
        ? {
            title: snapshot.title,
            slug: snapshot.slug,
            primaryState: snapshot.primaryState,
            releaseStatus: snapshot.releaseStatus,
            bookingStatus: snapshot.bookingStatus,
            bdReleaseDate: snapshot.bdReleaseDate,
            internationalReleaseDate: snapshot.internationalReleaseDate,
            activeShowtimesCount: snapshot.activeShowtimes.length,
            branches: snapshot.branches,
            formats: snapshot.formats,
            sourceUrl: snapshot.sourceUrl,
            lastSuccessfulCheckAt,
            lastStatusChangeAt: snapshot.lastStatusChangeAt,
          }
        : null,
      blockbuster: bbSnapshot
        ? {
            title: bbSnapshot.title,
            primaryState: bbSnapshot.primaryState,
            releaseStatus: bbSnapshot.releaseStatus,
            bookingStatus: bbSnapshot.bookingStatus,
            activeShowtimesCount: bbSnapshot.activeShowtimes.length,
            formats: bbSnapshot.formats,
            sourceUrl: bbSnapshot.sourceUrl,
            lastStatusChangeAt: bbSnapshot.lastStatusChangeAt,
          }
        : null,
      metrics,
      sources,
      pendingOutboxCount: this.store.countPendingOutbox(),
      recordedEventsCount: this.store.getEventCount(),
      subscribersCount: this.store.getSubscribers().length,
      version: this.settings.appVersion,
    };
  }

  private async startOrResume(runImmediateScan: boolean) {
    const config = this.store.getConfig();
    config.enabled = true;
    this.store.saveConfig(config);

    const health = this.store.getSourceHealth(PRIMARY_SOURCE_NAME);
    if (health.suspended) {
      health.suspended = false;
      health.status = "DEGRADED";
      this.store.saveSourceHealth(health);
    }

    let scanResult = null;
    if (runImmediateScan || !config.initialized) {
      scanResult = await this.executeScan({ forceCatalogue: true });
      await this.flushOutbox();
    }

    let nextCheckAt: string | null = null;
    if (!scanResult?.suspended || this.store.countPendingOutbox() > 0) {
      nextCheckAt = await this.scheduleNextAlarm(
        scanResult?.nextDelayMs ?? config.primaryIntervalSec * 1000
      );
    }
    return {
      ok: true,
      enabled: true,
      nextCheckAt,
      initialScan: scanResult
        ? {
            ok: scanResult.ok,
            releaseStatus: scanResult.snapshot?.releaseStatus ?? "UNKNOWN",
            bookingStatus: scanResult.snapshot?.bookingStatus ?? "UNKNOWN",
            eventsEnqueued: scanResult.eventsEnqueued,
          }
        : null,
    };
  }

  private async pauseMonitoring(): Promise<void> {
    const config = this.store.getConfig();
    config.enabled = false;
    this.store.saveConfig(config);
    await this.ctx.storage.deleteAlarm();
    const metrics = this.store.getMetrics();
    metrics.nextCheckAt = null;
    this.store.saveMetrics(metrics);
  }

  private async triggerManualCheck(bypassRateLimit = false) {
    const config = this.store.getConfig();
    const nowMs = Date.now();
    const elapsed = nowMs - config.lastManualCheckAt;
    if (!bypassRateLimit && elapsed < MANUAL_CHECK_COOLDOWN_MS) {
      const waitSec = Math.ceil((MANUAL_CHECK_COOLDOWN_MS - elapsed) / 1000);
      return {
        ok: false,
        rateLimited: true,
        retryAfterSeconds: waitSec,
        message: `Please wait ${waitSec}s before running another manual scan.`,
      };
    }

    config.lastManualCheckAt = nowMs;
    this.store.saveConfig(config);

    const scan = await this.executeScan({ forceCatalogue: true });
    await this.flushOutbox();

    return {
      ok: scan.ok,
      rateLimited: false,
      eventsEnqueued: scan.eventsEnqueued,
      snapshot: scan.snapshot,
      error: scan.error,
    };
  }

  private async sendTestNotification(includeSubscribers = false) {
    const snapshot = this.store.getMovieSnapshot(this.settings.movieSlug);
    const text = renderTestMessage(snapshot, new Date().toISOString());
    const botToken = this.env.TELEGRAM_BOT_TOKEN ?? "";
    const adminChatId = this.env.TELEGRAM_CHAT_ID ?? "";
    const result = await sendTelegramMessage(botToken, adminChatId, text);

    let subscribersNotified = 0;
    let subscribersTotal = 0;
    if (result.ok && includeSubscribers) {
      const subs = this.store
        .getSubscribers()
        .map((s) => s.chatId)
        .filter((id) => id !== adminChatId);
      subscribersTotal = subs.length;
      const results = await Promise.allSettled(
        subs.map((subId) => sendTelegramMessage(botToken, subId, text))
      );
      subscribersNotified = results.filter((r) => r.status === "fulfilled" && r.value.ok).length;
    }

    const metrics = this.store.getMetrics();
    metrics.lastNotificationStatus = result.ok
      ? `SENT (TEST${includeSubscribers ? ` +${subscribersNotified} subs` : ""}) at ${new Date().toISOString()}`
      : `FAILED (TEST): ${result.error ?? "unknown"}`;
    this.store.saveMetrics(metrics);
    return {
      ...result,
      ...(includeSubscribers ? { subscribersNotified, subscribersTotal } : {}),
    };
  }

  private async broadcastAnnouncement(htmlMessage: string) {
    const botToken = this.env.TELEGRAM_BOT_TOKEN ?? "";
    const adminChatId = this.env.TELEGRAM_CHAT_ID ?? "";
    const adminRes = await sendTelegramMessage(botToken, adminChatId, htmlMessage);

    const subs = this.store
      .getSubscribers()
      .map((s) => s.chatId)
      .filter((id) => id !== adminChatId);

    const subResults = await Promise.allSettled(
      subs.map((subId) => sendTelegramMessage(botToken, subId, htmlMessage))
    );
    const subscribersNotified = subResults.filter(
      (r) => r.status === "fulfilled" && r.value.ok
    ).length;

    const metrics = this.store.getMetrics();
    metrics.lastNotificationStatus = adminRes.ok
      ? `SENT (BROADCAST +${subscribersNotified}/${subs.length} subs) at ${new Date().toISOString()}`
      : `FAILED (BROADCAST): ${adminRes.error ?? "unknown"}`;
    this.store.saveMetrics(metrics);

    return {
      ok: adminRes.ok,
      adminNotified: adminRes.ok,
      subscribersNotified,
      subscribersTotal: subs.length,
      ...(adminRes.error ? { error: adminRes.error } : {}),
    };
  }

  private async runSimulation(
    sendTelegram: boolean,
    useBurst = false,
    includeSubscribers = false,
    scenario: "now-showing" | "new-show" | "blockbuster" = "now-showing"
  ) {
    const nowIso = new Date().toISOString();
    let before: MovieSnapshot;
    let after: MovieSnapshot;

    if (scenario === "blockbuster") {
      const sampleHtml =
        `<div class="show show-media"><div class="show-info">` +
        `<a class="show-title" href="/Schedule?date=2026-12-18">Avengers: Doomsday</a>` +
        `<div class="sch-meta">3D · Action, Adventure</div>` +
        `<div class="th-row"><div class="th">◆ CLUB ROYALE (TEST)</div>` +
        `<div class="times"><a class="time next" href="/Schedule?date=2026-12-18">6:30 pm</a></div></div>` +
        `<div class="th-row"><div class="th">◆ EXPOSURE (TEST)</div>` +
        `<div class="times"><a class="time" href="/Schedule?date=2026-12-18">9:15 pm</a></div></div>` +
        `</div></div>`;
      const parsed = parseBlockbusterScheduleHtml(sampleHtml, "2026-12-18", this.settings.movieTitle);
      const baseBb: MovieObservation = {
        movieId: null,
        slug: BLOCKBUSTER_MOVIE_KEY,
        title: `${this.settings.movieTitle} (Blockbuster Cinemas)`,
        inNowShowingCatalogue: false,
        inComingSoonCatalogue: true,
        isNowShowingFlag: false,
        isUpcomingFlag: true,
        bdReleaseMode: "coming-soon",
        bdReleaseDate: null,
        internationalReleaseDate: "2026-12-18",
        releaseClassification: "ComingSoon",
        formats: ["2D", "3D"],
        activeShowtimes: [],
        sourceUrl: `${BLOCKBUSTER_BASE_URL}/Schedule?date=2026-12-18`,
        observedAt: nowIso,
      };
      before = buildMovieSnapshot(baseBb, null);
      after = buildMovieSnapshot(
        {
          ...baseBb,
          movieId: parsed.matchedMovieId,
          inNowShowingCatalogue: parsed.showtimes.length > 0,
          inComingSoonCatalogue: parsed.showtimes.length === 0,
          isNowShowingFlag: parsed.showtimes.length > 0,
          isUpcomingFlag: parsed.showtimes.length === 0,
          bdReleaseMode: "date",
          bdReleaseDate: "2026-12-18",
          releaseClassification: "Released",
          formats: parsed.formats.length > 0 ? parsed.formats : ["3D"],
          activeShowtimes: parsed.showtimes,
        },
        before
      );
    } else if (scenario === "new-show") {
      const existingShow: ShowtimeInfo = {
        id: "sim-existing-dec18",
        date: "2026-12-18",
        time: "14:00",
        branchId: "sim-bashundhara",
        branchName: "Bashundhara City",
        hallId: "sim-hall-1",
        hallName: "Hall 1",
        format: "2D",
        language: "English",
        status: "Selling",
        availableSeats: 5,
        totalSeats: 120,
        bookableOnline: true,
        bookingUrl: `${SITE_BASE_URL}/showtimes`,
      };
      const newShow: ShowtimeInfo = {
        id: "sim-new-dec19",
        date: "2026-12-19",
        time: "19:30",
        branchId: "sim-centrepoint",
        branchName: "Centrepoint, Uttara (TEST)",
        hallId: "sim-hall-2",
        hallName: "Hall 1 (Sample)",
        format: "3D",
        language: "English",
        status: "Selling",
        availableSeats: 42,
        totalSeats: 120,
        bookableOnline: true,
        bookingUrl: `${SITE_BASE_URL}/showtimes`,
      };
      const baseObs: MovieObservation = {
        movieId: "sim-movie-id",
        slug: this.settings.movieSlug,
        title: this.settings.movieTitle,
        inNowShowingCatalogue: true,
        inComingSoonCatalogue: false,
        isNowShowingFlag: true,
        isUpcomingFlag: false,
        bdReleaseMode: "date",
        bdReleaseDate: "2026-12-18",
        internationalReleaseDate: "2026-12-18",
        releaseClassification: "NowShowing",
        formats: ["2D", "3D"],
        activeShowtimes: [existingShow],
        sourceUrl: `${SITE_BASE_URL}/movies/${this.settings.movieSlug}`,
        observedAt: nowIso,
      };
      before = buildMovieSnapshot(baseObs, null);
      after = buildMovieSnapshot(
        {
          ...baseObs,
          activeShowtimes: [existingShow, newShow],
        },
        before
      );
    } else {
      const baseObs: MovieObservation = {
        movieId: "sim-movie-id",
        slug: this.settings.movieSlug,
        title: this.settings.movieTitle,
        inNowShowingCatalogue: false,
        inComingSoonCatalogue: true,
        isNowShowingFlag: false,
        isUpcomingFlag: true,
        bdReleaseMode: "coming-soon",
        bdReleaseDate: null,
        internationalReleaseDate: "2026-12-18",
        releaseClassification: "ComingSoon",
        formats: ["2D", "3D"],
        activeShowtimes: [],
        sourceUrl: `${SITE_BASE_URL}/movies/${this.settings.movieSlug}`,
        observedAt: nowIso,
      };
      before = buildMovieSnapshot(baseObs, null);

      const afterObs: MovieObservation = {
        ...baseObs,
        inNowShowingCatalogue: true,
        inComingSoonCatalogue: false,
        isNowShowingFlag: true,
        isUpcomingFlag: false,
      };
      after = buildMovieSnapshot(afterObs, before);
    }

    const firstEvents = await detectEvents(before, after, { isInitialScan: false, isTest: true });
    const repeatEvents = await detectEvents(after, after, { isInitialScan: false, isTest: true });
    const targetEvent =
      firstEvents.find((e) => e.eventType === "BOOKING_AVAILABLE" || e.eventType === "ADVANCE_BOOKING") ??
      firstEvents.find((e) => e.eventType === "NEW_SHOWTIMES") ??
      firstEvents[0] ??
      null;

    let telegramSentCount = 0;
    let subscribersNotified = 0;
    if (sendTelegram && targetEvent) {
      const rendered = renderEventNotification(targetEvent, { isTest: true });
      const totalBuzzes =
        useBurst && URGENT_BURST_EVENTS.has(targetEvent.eventType)
          ? this.settings.urgentAlertBurstCount
          : 1;
      const botToken = this.env.TELEGRAM_BOT_TOKEN ?? "";
      const adminChatId = this.env.TELEGRAM_CHAT_ID ?? "";
      const subs = includeSubscribers
        ? this.store
            .getSubscribers()
            .map((s) => s.chatId)
            .filter((id) => id !== adminChatId)
        : [];

      for (let buzz = 1; buzz <= totalBuzzes; buzz++) {
        if (buzz > 1) await sleepMs(this.settings.urgentAlertBurstDelayMs);
        const text =
          totalBuzzes > 1
            ? `🔔 <b>ALERT ${buzz}/${totalBuzzes}${buzz > 1 ? " — HURRY!" : ""}</b>\n\n${rendered.text}`
            : rendered.text;
        const r = await sendTelegramMessage(botToken, adminChatId, text, rendered.buttons);
        if (r.ok) telegramSentCount++;
        if (subs.length > 0) {
          const subRes = await Promise.allSettled(
            subs.map((subId) => sendTelegramMessage(botToken, subId, text, rendered.buttons))
          );
          if (buzz === 1) {
            subscribersNotified = subRes.filter((x) => x.status === "fulfilled" && x.value.ok).length;
          }
        }
      }
    }

    return {
      ok: targetEvent !== null && repeatEvents.length === 0,
      firstTransitionEventCount: firstEvents.length,
      repeatCheckEventCount: repeatEvents.length,
      eventType: targetEvent?.eventType ?? null,
      fingerprint: targetEvent?.fingerprint ?? null,
      telegramSent: telegramSentCount > 0,
      telegramSentCount,
      ...(includeSubscribers ? { subscribersNotified } : {}),
    };
  }

  private async handleTelegramUpdate(
    update: {
      message?: {
        chat?: { id?: number | string; type?: string; first_name?: string; last_name?: string; username?: string };
        from?: { id?: number | string; first_name?: string; last_name?: string; username?: string };
        text?: string;
      };
    } | null
  ): Promise<{ ok: boolean; ignored?: boolean; command?: string }> {
    const chatId = update?.message?.chat?.id;
    const rawText = update?.message?.text?.trim();
    if (!chatId || !rawText) return { ok: true, ignored: true };

    const parts = rawText.split(/\s+/);
    const cmd = (parts[0] ?? "").toLowerCase().split("@")[0] ?? "";
    const arg = parts[1];
    const botToken = this.env.TELEGRAM_BOT_TOKEN ?? "";
    const adminChatId = this.env.TELEGRAM_CHAT_ID ?? "";

    if (!isAuthorizedChat(chatId, adminChatId)) {
      safeLog("warn", "Rejected Telegram command from unauthorized chat");

      if (cmd === "/start" && adminChatId) {
        const strChatId = String(chatId);
        const alreadySub = this.store.getSubscribers().some((s) => s.chatId === strChatId);
        if (alreadySub) {
          await sendTelegramMessage(
            botToken,
            strChatId,
            "✅ You are already subscribed to <b>Avengers: Doomsday</b> alerts on Star Cineplex!"
          );
        } else {
          const sender = update?.message?.from ?? update?.message?.chat;
          const displayName = [sender?.first_name, sender?.last_name]
            .filter(Boolean)
            .join(" ")
            .trim() || "Friend";
          const handle = sender?.username ? ` (@${sender.username})` : "";
          const safeArgName = displayName.replace(/\s+/g, "_").slice(0, 24);

          await sendTelegramMessage(
            botToken,
            adminChatId,
            `👤 <b>New Alert Access Request</b>\n\n` +
              `<b>From:</b> ${escapeHtml(displayName)}${escapeHtml(handle)}\n\n` +
              `To approve them for movie alerts, send:\n` +
              `<code>/adduser ${escapeHtml(strChatId)} ${escapeHtml(safeArgName)}</code>`
          );
          await sendTelegramMessage(
            botToken,
            strChatId,
            `👋 Access request sent to the bot owner. Once approved, you'll automatically receive <b>Avengers: Doomsday</b> ticket alerts!`
          );
        }
      }
      return { ok: false, ignored: true };
    }

    const authChat = String(chatId);
    let reply = "";

    switch (cmd) {
      case "/start": {
        const cfg = this.store.getConfig();
        reply = renderStartCommand(cfg);
        break;
      }
      case "/help": {
        reply = renderHelpCommand();
        break;
      }
      case "/status": {
        const cfg = this.store.getConfig();
        const snap = this.store.getMovieSnapshot(this.settings.movieSlug);
        const bbSnap = this.store.getMovieSnapshot(BLOCKBUSTER_MOVIE_KEY);
        const metrics = this.store.getMetrics();
        reply = renderStatusCommand(cfg, snap, metrics, bbSnap);
        break;
      }
      case "/health": {
        const metrics = this.store.getMetrics();
        const sources = this.store.getAllSourceHealth().map((s) => ({
          ...s,
          lastSuccessAt:
            s.status === "HEALTHY" && metrics.lastSuccessAt ? metrics.lastSuccessAt : s.lastSuccessAt,
        }));
        const pending = this.store.countPendingOutbox();
        reply = renderHealthCommand(sources, metrics, pending);
        break;
      }
      case "/movies": {
        reply = renderMoviesCommand(this.store.getMonitoredMovies());
        break;
      }
      case "/subscribers": {
        const subs = this.store.getSubscribers();
        if (subs.length === 0) {
          reply =
            `👥 <b>Alert Subscribers</b>\n\n` +
            `Only you (admin) are currently receiving alerts.\n\n` +
            `Have a friend tap <b>Start</b> on this bot, then approve them with <code>/adduser &lt;id&gt; [name]</code>.`;
        } else {
          const lines = subs
            .map(
              (s) =>
                `• <b>${escapeHtml(s.label)}</b> — <code>${escapeHtml(s.chatId)}</code>`
            )
            .join("\n");
          reply =
            `👥 <b>Alert Subscribers (${subs.length})</b>\n\n` +
            `${lines}\n\n` +
            `Remove someone anytime with: <code>/removeuser &lt;id&gt;</code>`;
        }
        break;
      }
      case "/adduser": {
        if (!arg || !/^-?\d{5,20}$/.test(arg)) {
          reply = `❌ Usage: <code>/adduser &lt;numeric_chat_id&gt; [name]</code>`;
        } else if (arg === adminChatId) {
          reply = `ℹ️ You are already the bot admin and always receive all alerts.`;
        } else {
          const label = parts.slice(2).join(" ").trim() || `User ${arg.slice(-4)}`;
          this.store.addSubscriber(arg, label);
          await sendTelegramMessage(
            botToken,
            arg,
            `✅ <b>Approved!</b> You will now automatically receive instant <b>Avengers: Doomsday</b> alerts when tickets drop on Star Cineplex.`
          );
          reply = `✅ Added <b>${escapeHtml(label)}</b> (<code>${escapeHtml(arg)}</code>) to movie alerts.`;
        }
        break;
      }
      case "/removeuser": {
        if (!arg || !/^-?\d{5,20}$/.test(arg)) {
          reply = `❌ Usage: <code>/removeuser &lt;numeric_chat_id&gt;</code>`;
        } else {
          const removed = this.store.removeSubscriber(arg);
          reply = removed
            ? `🗑️ Removed subscriber <code>${escapeHtml(arg)}</code>.`
            : `ℹ️ Subscriber <code>${escapeHtml(arg)}</code> was not found.`;
        }
        break;
      }
      case "/pause": {
        await this.pauseMonitoring();
        reply = "⏸️ Automatic monitoring has been <b>paused</b>. Send /resume to restart.";
        break;
      }
      case "/resume": {
        const res = await this.startOrResume(false);
        reply = `▶️ Automatic monitoring <b>resumed</b>. Next scan scheduled (${res.nextCheckAt}).`;
        break;
      }
      case "/check": {
        const res = await this.triggerManualCheck(false);
        if (res.rateLimited) {
          reply = `⏳ ${res.message}`;
        } else if (res.ok && res.snapshot) {
          reply =
            `🔎 <b>Manual Scan Complete</b>\n\n` +
            `<b>Release:</b> ${formatStatusLabel(res.snapshot.releaseStatus)}\n` +
            `<b>Booking:</b> ${formatStatusLabel(res.snapshot.bookingStatus)}\n` +
            `<b>Active shows:</b> ${res.snapshot.activeShowtimes.length}\n` +
            `<b>New alerts queued:</b> ${res.eventsEnqueued}`;
        } else {
          reply = `⚠️ Manual scan failed: ${res.error ?? "Unknown error"}. Last verified state preserved.`;
        }
        break;
      }
      case "/test": {
        const includeAll = arg?.toLowerCase() === "all";
        const res = await this.sendTestNotification(includeAll);
        if (includeAll && res.ok) {
          await sendTelegramMessage(
            botToken,
            authChat,
            `📣 Broadcast TEST sent to you + <b>${res.subscribersNotified ?? 0}/${res.subscribersTotal ?? 0}</b> subscriber(s).`
          );
        }
        return { ok: res.ok, command: "/test" };
      }
      case "/interval": {
        const cfg = this.store.getConfig();
        if (!arg) {
          reply =
            `⏱️ Current intervals:\n` +
            `• Primary scan: <b>${cfg.primaryIntervalSec}s</b> (allowed: ${MIN_PRIMARY_INTERVAL_SEC}–${MAX_PRIMARY_INTERVAL_SEC}s)\n` +
            `• Catalogue cross-check: <b>${cfg.catalogueIntervalSec}s</b>\n\n` +
            `Change primary interval with: <code>/interval 30</code>`;
        } else {
          const parsed = Number(arg);
          if (!Number.isInteger(parsed) || parsed < MIN_PRIMARY_INTERVAL_SEC || parsed > MAX_PRIMARY_INTERVAL_SEC) {
            reply = `❌ Invalid interval. Please provide an integer between ${MIN_PRIMARY_INTERVAL_SEC} and ${MAX_PRIMARY_INTERVAL_SEC} seconds.`;
          } else {
            cfg.primaryIntervalSec = clampInt(
              parsed,
              MIN_PRIMARY_INTERVAL_SEC,
              MAX_PRIMARY_INTERVAL_SEC,
              30
            );
            this.store.saveConfig(cfg);
            if (cfg.enabled) {
              await this.scheduleNextAlarm(cfg.primaryIntervalSec * 1000);
            }
            reply = `✅ Primary monitoring interval updated to <b>${cfg.primaryIntervalSec}s</b>.`;
          }
        }
        break;
      }
      default: {
        reply = `Unknown command. Send /help to see available commands.`;
      }
    }

    if (reply) {
      await sendTelegramMessage(botToken, authChat, reply);
    }
    return { ok: true, command: cmd };
  }
}
