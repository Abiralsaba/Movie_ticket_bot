import { BLOCKBUSTER_BASE_URL } from "./blockbuster.ts";
import { CENTREPOINT_BRANCH_URL, SITE_BASE_URL } from "./config.ts";
import { formatStatusLabel } from "./state-machine.ts";
import type {
  DetectedEvent,
  HealthMetrics,
  InlineButton,
  MonitorConfig,
  MonitoredMovieConfig,
  MovieSnapshot,
  ShowtimeInfo,
  SourceHealth,
} from "./types.ts";
import { escapeHtml, formatDhakaDateTime, formatDisplayDate, timingSafeEqual } from "./utils.ts";

export interface TelegramSendResult {
  ok: boolean;
  retryAfterSeconds?: number;
  error?: string;
}

export type TelegramFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export async function sendTelegramMessage(
  botToken: string,
  chatId: string,
  htmlText: string,
  buttons: InlineButton[] = [],
  fetcher: TelegramFetch = fetch
): Promise<TelegramSendResult> {
  if (!botToken || !chatId) {
    return { ok: false, error: "Missing Telegram bot token or chat ID" };
  }

  const body: Record<string, unknown> = {
    chat_id: chatId,
    text: htmlText,
    parse_mode: "HTML",
    disable_web_page_preview: true,
  };

  if (buttons.length > 0) {
    const rows: Array<Array<{ text: string; url: string }>> = [];
    for (let i = 0; i < buttons.length; i += 2) {
      rows.push(buttons.slice(i, i + 2).map((b) => ({ text: b.text, url: b.url })));
    }
    body.reply_markup = { inline_keyboard: rows };
  }

  try {
    const res = await fetcher(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });

    const json = (await res.json().catch(() => null)) as {
      ok?: boolean;
      description?: string;
      parameters?: { retry_after?: number };
    } | null;

    if (res.ok && json?.ok) {
      return { ok: true };
    }

    const retryAfter = json?.parameters?.retry_after;
    return {
      ok: false,
      retryAfterSeconds: typeof retryAfter === "number" ? retryAfter : undefined,
      error: json?.description ?? `Telegram HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function verifyWebhookSecret(
  receivedHeader: string | null,
  expectedSecret: string | undefined
): boolean {
  if (!expectedSecret || !receivedHeader) return false;
  return timingSafeEqual(receivedHeader, expectedSecret);
}

export function isAuthorizedChat(
  chatId: string | number | undefined,
  authorizedChatId: string | undefined
): boolean {
  if (chatId === undefined || !authorizedChatId) return false;
  return timingSafeEqual(String(chatId), authorizedChatId.trim());
}

export function renderEventNotification(
  event: DetectedEvent,
  options: { isTest?: boolean } = {}
): { text: string; buttons: InlineButton[] } {
  const prefix = options.isTest ? "<b>TEST</b>\n\n" : "";
  const detectedStr = escapeHtml(formatDhakaDateTime(event.detectedAt));
  const isBlockbuster = event.movieSlug.startsWith("blockbuster:");
  const movieUrl = String(
    event.payload.sourceUrl ??
      (isBlockbuster ? `${BLOCKBUSTER_BASE_URL}/Schedule?date=2026-12-18` : `${SITE_BASE_URL}/movies/${event.movieSlug}`)
  );
  const showtimesUrl = isBlockbuster
    ? `${BLOCKBUSTER_BASE_URL}/Schedule?date=2026-12-18`
    : `${SITE_BASE_URL}/showtimes`;
  const cinemaName = isBlockbuster ? "Blockbuster Cinemas (Jamuna Future Park)" : "Star Cineplex";
  const secondaryBtn: InlineButton = isBlockbuster
    ? { text: "Blockbuster Home", url: `${BLOCKBUSTER_BASE_URL}/` }
    : { text: "Centrepoint, Uttara", url: CENTREPOINT_BRANCH_URL };
  const secondaryLine = isBlockbuster
    ? `Blockbuster Schedule:\n${escapeHtml(showtimesUrl)}`
    : `Centrepoint, Uttara:\n${escapeHtml(CENTREPOINT_BRANCH_URL)}`;

  switch (event.eventType) {
    case "NOW_SHOWING": {
      const title = escapeHtml(String(event.payload.title ?? "Avengers: Doomsday"));
      const prev = escapeHtml(String(event.payload.previousStatus ?? "Coming Soon"));
      const heading = isBlockbuster
        ? "DOOMSDAY IS NOW SHOWING (BLOCKBUSTER CINEMAS)!"
        : "DOOMSDAY IS NOW SHOWING!";
      return {
        text:
          `${prefix}🚨 <b>${heading}</b>\n\n` +
          `<b>Movie:</b> ${title}\n` +
          `<b>Cinema:</b> ${escapeHtml(cinemaName)}\n` +
          `<b>Status:</b> Now Showing\n` +
          `<b>Previous status:</b> ${prev}\n` +
          `<b>Detected at:</b> ${detectedStr}\n\n` +
          `${escapeHtml(cinemaName)} has added ${title} to its Now Showing catalogue.\n\n` +
          `Movie page:\n${escapeHtml(movieUrl)}\n` +
          secondaryLine,
        buttons: [
          { text: "View Movie", url: movieUrl },
          secondaryBtn,
          { text: "View Showtimes", url: showtimesUrl },
        ],
      };
    }

    case "ADVANCE_BOOKING":
    case "BOOKING_AVAILABLE": {
      const title = escapeHtml(String(event.payload.title ?? "Avengers: Doomsday"));
      const statusLabel = escapeHtml(
        String(event.payload.bookingStatusLabel ?? "Advance Booking / Booking Available")
      );
      const show = event.payload.featuredShow as ShowtimeInfo | undefined;
      const showCount = Number(event.payload.showCount ?? 1);
      const branches = (event.payload.branches as string[] | undefined) ?? [];
      const bookUrl = show?.bookingUrl ?? movieUrl;
      const branch = escapeHtml(show?.branchName ?? cinemaName);
      const hallStr = show?.hallName ? `\n<b>Hall:</b> ${escapeHtml(show.hallName)}` : "";
      const dateStr = escapeHtml(formatDisplayDate(show?.date ?? null));
      const timeStr = escapeHtml(show?.time ?? "TBA");
      const formatStr = escapeHtml(show?.format ?? "2D");
      const extraNote =
        (showCount > 1 ? `\n<b>Total bookable shows:</b> ${showCount}` : "") +
        (branches.length > 1 ? `\n<b>Branches:</b> ${escapeHtml(branches.join(", "))}` : "");

      const heading = isBlockbuster
        ? "DOOMSDAY TICKETS ARE LIVE (BLOCKBUSTER CINEMAS)!"
        : "DOOMSDAY TICKETS ARE LIVE!";
      return {
        text:
          `${prefix}🎟️ <b>${heading}</b>\n\n` +
          `<b>Movie:</b> ${title}\n` +
          `<b>Status:</b> ${statusLabel}\n` +
          `<b>Branch:</b> ${branch}${hallStr}\n` +
          `<b>Date:</b> ${dateStr}\n` +
          `<b>Time:</b> ${timeStr}\n` +
          `<b>Format:</b> ${formatStr}${extraNote}\n` +
          `<b>Detected at:</b> ${detectedStr}\n\n` +
          `Book tickets:\n${escapeHtml(bookUrl)}\n` +
          secondaryLine,
        buttons: [
          { text: "Book Tickets", url: bookUrl },
          secondaryBtn,
          { text: "View Movie", url: movieUrl },
          { text: "View Showtimes", url: showtimesUrl },
        ],
      };
    }

    case "BD_RELEASE_ANNOUNCED": {
      const prev = escapeHtml(String(event.payload.previousStatus ?? "Coming Soon"));
      const newDate = escapeHtml(formatDisplayDate(String(event.payload.bdReleaseDate ?? "")));
      return {
        text:
          `${prefix}📅 <b>DOOMSDAY BANGLADESH RELEASE ANNOUNCED!</b>\n\n` +
          `<b>Cinema:</b> ${escapeHtml(cinemaName)}\n` +
          `<b>Previous status:</b> ${prev}\n` +
          `<b>Bangladesh release:</b> ${newDate}\n` +
          `<b>Detected at:</b> ${detectedStr}\n\n` +
          `Official movie page:\n${escapeHtml(movieUrl)}\n` +
          secondaryLine,
        buttons: [
          { text: "View Movie", url: movieUrl },
          secondaryBtn,
          { text: "View Showtimes", url: showtimesUrl },
        ],
      };
    }

    case "NEW_SHOWTIMES": {
      const shows = (event.payload.shows as ShowtimeInfo[] | undefined) ?? [];
      const total = Number(event.payload.totalNewShows ?? shows.length);
      const lines = shows
        .slice(0, 12)
        .map((s) => {
          const hallPart = s.hallName ? ` · ${escapeHtml(s.hallName)}` : "";
          const seatPart = s.totalSeats > 0 ? ` · ${s.availableSeats}/${s.totalSeats} seats` : "";
          const linkPart = s.bookableOnline
            ? ` · <a href="${escapeHtml(s.bookingUrl)}">Book</a>`
            : ` [${escapeHtml(s.status)}]`;
          return `• <b>${escapeHtml(formatDisplayDate(s.date))} ${escapeHtml(s.time)}</b> — ${escapeHtml(s.branchName)}${hallPart} (${escapeHtml(s.format)})${seatPart}${linkPart}`;
        })
        .join("\n");
      const firstBookable = shows.find((s) => s.bookableOnline);
      const buttons: InlineButton[] = firstBookable
        ? [
            { text: "Book Tickets", url: firstBookable.bookingUrl },
            secondaryBtn,
            { text: "View Showtimes", url: showtimesUrl },
          ]
        : [
            { text: "View Movie", url: movieUrl },
            secondaryBtn,
            { text: "View Showtimes", url: showtimesUrl },
          ];
      const moreLine = total > shows.length ? `\n…and ${total - shows.length} more show(s).` : "";

      const heading = isBlockbuster
        ? "NEW DOOMSDAY SHOWTIMES (BLOCKBUSTER CINEMAS)!"
        : "NEW DOOMSDAY SHOWTIMES / HALLS!";
      return {
        text:
          `${prefix}🎬 <b>${heading}</b>\n\n` +
          `${lines}${moreLine}\n\n` +
          `<b>Detected at:</b> ${detectedStr}\n` +
          `Movie page:\n${escapeHtml(movieUrl)}\n` +
          secondaryLine,
        buttons,
      };
    }

    case "STARTUP": {
      const title = escapeHtml(String(event.payload.title ?? "Avengers: Doomsday"));
      const rel = escapeHtml(
        formatStatusLabel(String(event.payload.releaseStatus ?? "UNKNOWN") as MovieSnapshot["releaseStatus"])
      );
      const book = escapeHtml(
        formatStatusLabel(String(event.payload.bookingStatus ?? "UNAVAILABLE") as MovieSnapshot["bookingStatus"])
      );
      const bdDate = event.payload.bdReleaseDate
        ? formatDisplayDate(String(event.payload.bdReleaseDate))
        : "Coming soon";
      return {
        text:
          `${prefix}🛰️ <b>CINEPLEX SENTINEL STARTED</b>\n\n` +
          `<b>Movie:</b> ${title}\n` +
          `<b>Release status:</b> ${rel}\n` +
          `<b>Booking status:</b> ${book}\n` +
          `<b>Bangladesh release:</b> ${escapeHtml(bdDate)}\n` +
          `<b>Verified at:</b> ${detectedStr}\n\n` +
          `Monitoring is active 24/7 on Cloudflare Workers.`,
        buttons: [
          { text: "View Movie", url: movieUrl },
          { text: "View Showtimes", url: showtimesUrl },
        ],
      };
    }

    case "SYSTEM_FAILURE": {
      const source = escapeHtml(String(event.payload.source ?? "Star Cineplex"));
      const problem = escapeHtml(String(event.payload.problem ?? "Unknown error"));
      const count = escapeHtml(String(event.payload.consecutiveFailures ?? 1));
      const lastOk = event.payload.lastSuccessAt
        ? escapeHtml(formatDhakaDateTime(String(event.payload.lastSuccessAt)))
        : "Never";
      const nextRetry = event.payload.nextRetryAt
        ? escapeHtml(formatDhakaDateTime(String(event.payload.nextRetryAt)))
        : "Paused (manual action required)";
      return {
        text:
          `${prefix}⚠️ <b>CINEPLEX SENTINEL WARNING</b>\n\n` +
          `<b>Source:</b> ${source}\n` +
          `<b>Problem:</b> ${problem}\n` +
          `<b>Consecutive failures:</b> ${count}\n` +
          `<b>Last successful check:</b> ${lastOk}\n` +
          `<b>Next retry:</b> ${nextRetry}`,
        buttons: [],
      };
    }

    case "SYSTEM_RECOVERY": {
      return {
        text:
          `${prefix}✅ <b>CINEPLEX SENTINEL RECOVERED</b>\n\n` +
          `Monitoring has resumed successfully.\n` +
          `<b>Recovered at:</b> ${detectedStr}`,
        buttons: [],
      };
    }
  }
}

export function renderTestMessage(snapshot: MovieSnapshot | null, nowIso: string): string {
  const status = snapshot ? formatStatusLabel(snapshot.releaseStatus) : "Not scanned yet";
  const booking = snapshot ? formatStatusLabel(snapshot.bookingStatus) : "Unknown";
  return (
    `<b>TEST</b> — Cineplex Sentinel Notification Check\n\n` +
    `Telegram delivery is working properly.\n` +
    `<b>Current release status:</b> ${escapeHtml(status)}\n` +
    `<b>Current booking status:</b> ${escapeHtml(booking)}\n` +
    `<b>Time:</b> ${escapeHtml(formatDhakaDateTime(nowIso))}`
  );
}

export function renderStatusCommand(
  config: MonitorConfig,
  snapshot: MovieSnapshot | null,
  metrics: HealthMetrics,
  blockbusterSnapshot: MovieSnapshot | null = null
): string {
  const monState = config.enabled ? "Active" : "Paused";
  const release = snapshot ? formatStatusLabel(snapshot.releaseStatus) : "Unknown";
  const booking = snapshot ? formatStatusLabel(snapshot.bookingStatus) : "Unknown";
  const bdDate = snapshot?.bdReleaseDate ? formatDisplayDate(snapshot.bdReleaseDate) : "Coming soon";
  const lastOkIso = metrics.lastSuccessAt ?? snapshot?.lastSuccessfulCheckAt ?? null;
  const lastOk = lastOkIso ? formatDhakaDateTime(lastOkIso) : "None yet";
  const nextScan = metrics.nextCheckAt ? formatDhakaDateTime(metrics.nextCheckAt) : "Not scheduled";
  const bbLine = blockbusterSnapshot
    ? `\n<b>Blockbuster Cinemas (1m):</b> ${escapeHtml(formatStatusLabel(blockbusterSnapshot.bookingStatus))} (${blockbusterSnapshot.activeShowtimes.length} shows)`
    : `\n<b>Blockbuster Cinemas (1m):</b> Scanning`;

  return (
    `📊 <b>Cineplex Sentinel Status</b>\n\n` +
    `<b>Movie:</b> ${escapeHtml(snapshot?.title ?? "Avengers: Doomsday")}\n` +
    `<b>Star Cineplex:</b> ${escapeHtml(release)} / ${escapeHtml(booking)} (${snapshot?.activeShowtimes.length ?? 0} shows)${bbLine}\n` +
    `<b>BD release:</b> ${escapeHtml(bdDate)}\n` +
    `<b>Monitoring:</b> ${monState} (every ${config.primaryIntervalSec}s)\n` +
    `<b>Last successful scan:</b> ${escapeHtml(lastOk)}\n` +
    `<b>Next expected scan:</b> ${escapeHtml(nextScan)}`
  );
}

export function renderHealthCommand(
  sources: SourceHealth[],
  metrics: HealthMetrics,
  pendingOutboxCount: number
): string {
  const sourceLines =
    sources.length > 0
      ? sources
          .map(
            (s) =>
              `• <b>${escapeHtml(s.sourceName)}</b>: ${escapeHtml(s.status)}` +
              (s.consecutiveFailures > 0 ? ` (failures: ${s.consecutiveFailures})` : "") +
              (s.suspended ? " [SUSPENDED]" : "") +
              (s.lastErrorMessage ? `\n  Last error: ${escapeHtml(s.lastErrorMessage.slice(0, 120))}` : "")
          )
          .join("\n")
      : "• No source checks recorded yet";

  return (
    `🩺 <b>Cineplex Sentinel Health</b>\n\n` +
    `<b>Checks:</b> ${metrics.totalChecks} total / ${metrics.successfulChecks} ok / ${metrics.failedChecks} failed\n` +
    `<b>Avg response time:</b> ${metrics.avgResponseTimeMs} ms\n` +
    `<b>Last notification:</b> ${escapeHtml(metrics.lastNotificationStatus ?? "None")}\n` +
    `<b>Pending outbox retries:</b> ${pendingOutboxCount}\n\n` +
    `<b>Sources:</b>\n${sourceLines}`
  );
}

export function renderHelpCommand(): string {
  return (
    `🤖 <b>Cineplex Sentinel Commands</b>\n\n` +
    `/start — Bot overview and current configuration\n` +
    `/status — Current movie & booking status\n` +
    `/check — Run an immediate scan (rate-limited)\n` +
    `/pause — Pause automatic monitoring\n` +
    `/resume — Resume automatic monitoring\n` +
    `/health — Source health, errors & delivery status\n` +
    `/test — Send a clearly marked TEST notification\n` +
    `/interval [seconds] — View or set check interval (15–300s)\n` +
    `/movies — Show monitored movies\n` +
    `/subscribers — List approved alert subscribers\n` +
    `/adduser &lt;id&gt; [name] — Approve a friend for movie alerts\n` +
    `/removeuser &lt;id&gt; — Remove a subscriber\n` +
    `/help — Show this help message`
  );
}

export function renderStartCommand(config: MonitorConfig): string {
  return (
    `🛰️ <b>Cineplex Sentinel</b>\n\n` +
    `24/7 Star Cineplex Bangladesh release & ticket monitoring bot.\n\n` +
    `<b>Monitoring:</b> ${config.enabled ? "Active" : "Paused"}\n` +
    `<b>Primary interval:</b> ${config.primaryIntervalSec}s\n` +
    `<b>Catalogue cross-check:</b> ${config.catalogueIntervalSec}s\n\n` +
    `Use /status to check current movie status or /help for all commands.`
  );
}

export function renderMoviesCommand(movies: MonitoredMovieConfig[]): string {
  const lines = movies
    .map(
      (m) =>
        `• <b>${escapeHtml(m.title)}</b> (<code>${escapeHtml(m.slug)}</code>) — ${m.enabled ? "Enabled" : "Disabled"}`
    )
    .join("\n");
  return `🎬 <b>Monitored Movies</b>\n\n${lines || "None configured."}`;
}
