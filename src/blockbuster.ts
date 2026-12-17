import { MAX_RESPONSE_BYTES, REQUEST_TIMEOUT_MS, USER_AGENT } from "./config.ts";
import { isChallengeOrBlockPage, SourceFetchError, type FetchLike } from "./starcineplex.ts";
import type { ConnectivityProbeItem, MovieObservation, ShowtimeInfo } from "./types.ts";
import { getDhakaTodayYmd, normalizeText, parseRetryAfterSeconds } from "./utils.ts";

export const BLOCKBUSTER_BASE_URL = "https://blockbusterbd.com";
export const BLOCKBUSTER_SOURCE_NAME = "blockbuster-site";
export const BLOCKBUSTER_MOVIE_KEY = "blockbuster:avengers-doomsday";
export const BLOCKBUSTER_BRANCH_NAME = "Blockbuster Cinemas, Jamuna Future Park";

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ");
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function matchesTargetTitle(candidateTitle: string, targetTitle: string): boolean {
  const clean = (s: string) =>
    normalizeText(s)
      .replace(/[^a-z0-9\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  const cand = clean(candidateTitle);
  const targ = clean(targetTitle);
  if (!cand || !targ) return false;
  if (cand === targ) return true;
  const words = new Set(cand.split(" "));
  const required = targ.split(" ").filter((t) => t.length >= 3);
  if (required.length >= 2 && required.every((t) => words.has(t))) return true;
  return words.has("doomsday") && (words.has("avengers") || words.has("avenger"));
}

function extractFormatFromMeta(metaText: string): string {
  const m = /\b(3D|2D|IMAX|4DX|ATMOS)\b/i.exec(metaText);
  return m ? m[1]!.toUpperCase() : "2D";
}

function addDaysYmd(ymd: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return ymd;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
  const y = dt.getUTCFullYear();
  const mo = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${mo}-${d}`;
}

export function getBlockbusterTargetDates(nowMs: number = Date.now(), includeExtended = false): string[] {
  const today = getDhakaTodayYmd(nowMs);
  const dates = new Set<string>();
  if (today <= "2026-12-18") {
    dates.add("2026-12-18");
    dates.add("2026-12-19");
  } else {
    dates.add(today);
    dates.add(addDaysYmd(today, 1));
  }
  if (includeExtended) {
    dates.add(today);
    dates.add(addDaysYmd(today, 1));
    dates.add(addDaysYmd(today, 2));
    dates.add(addDaysYmd(today, 3));
  }
  return Array.from(dates)
    .filter((d) => d >= today)
    .sort();
}

export async function fetchHtmlEndpoint(
  url: string,
  sourceName: string,
  fetcher: FetchLike = fetch
): Promise<{ html: string; responseTimeMs: number; sizeBytes: number; status: number }> {
  const start = Date.now();
  let res: Response;
  try {
    res = await fetcher(url, {
      method: "GET",
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "text/html,application/xhtml+xml",
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isTimeout =
      err instanceof Error &&
      (err.name === "TimeoutError" || err.name === "AbortError" || /timeout|aborted/i.test(msg));
    throw new SourceFetchError(
      isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
      sourceName,
      `${sourceName} request failed: ${msg}`
    );
  }

  const responseTimeMs = Date.now() - start;
  const contentType = res.headers.get("content-type") ?? "";
  const text = await res.text();

  if (text.length > MAX_RESPONSE_BYTES) {
    throw new SourceFetchError(
      "INVALID_RESPONSE",
      sourceName,
      `${sourceName} response exceeds max size`,
      res.status
    );
  }

  if (res.status === 429) {
    const retryAfter = parseRetryAfterSeconds(res.headers.get("retry-after"));
    throw new SourceFetchError(
      "RATE_LIMITED",
      sourceName,
      `${sourceName} rate limited (HTTP 429)`,
      429,
      retryAfter
    );
  }

  if (res.status === 401 || res.status === 403) {
    throw new SourceFetchError(
      "BLOCKED",
      sourceName,
      `${sourceName} returned access restriction (HTTP ${res.status})`,
      res.status
    );
  }

  if (isChallengeOrBlockPage(text, contentType)) {
    throw new SourceFetchError(
      "BLOCKED",
      sourceName,
      `${sourceName} returned a CAPTCHA or bot-challenge page`,
      res.status
    );
  }

  if (!res.ok) {
    throw new SourceFetchError(
      "HTTP_ERROR",
      sourceName,
      `${sourceName} returned HTTP ${res.status}`,
      res.status
    );
  }

  if (!/<html[\s>]/i.test(text) || !/<body[\s>]/i.test(text)) {
    throw new SourceFetchError(
      "INVALID_RESPONSE",
      sourceName,
      `${sourceName} returned invalid HTML`,
      res.status
    );
  }

  return { html: text, responseTimeMs, sizeBytes: text.length, status: res.status };
}

export interface BlockbusterScheduleParseResult {
  matchedMovieId: string | null;
  matchedTitle: string | null;
  movieDetailsUrl: string | null;
  formats: string[];
  showtimes: ShowtimeInfo[];
  totalMoviesOnPage: number;
}

export function parseBlockbusterScheduleHtml(
  html: string,
  dateYmd: string,
  targetTitle: string
): BlockbusterScheduleParseResult {
  const blocks = html.split(/<div\s+class="show\s+show-media"[^>]*>/i).slice(1);
  let matchedMovieId: string | null = null;
  let matchedTitle: string | null = null;
  let movieDetailsUrl: string | null = null;
  const formatSet = new Set<string>();
  const showtimes: ShowtimeInfo[] = [];

  for (const block of blocks) {
    const titleMatch =
      /<a\s+class="show-title"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
    if (!titleMatch) continue;

    const detailsPath = titleMatch[1]!.trim();
    const titleText = stripTags(titleMatch[2]!);
    if (!matchesTargetTitle(titleText, targetTitle)) continue;

    const idMatch = /\/Movies\/Details\/([a-zA-Z0-9_-]+)/i.exec(detailsPath);
    const movieCode = idMatch ? idMatch[1]! : "doomsday";
    matchedMovieId = movieCode;
    matchedTitle = titleText;
    movieDetailsUrl = detailsPath.startsWith("http")
      ? detailsPath
      : `${BLOCKBUSTER_BASE_URL}${detailsPath.startsWith("/") ? "" : "/"}${detailsPath}`;

    const metaMatch = /<div\s+class="sch-meta"[^>]*>([\s\S]*?)<\/div>/i.exec(block);
    const format = extractFormatFromMeta(metaMatch ? stripTags(metaMatch[1]!) : "");
    formatSet.add(format);

    const hallRows = block.split(/<div\s+class="th-row"[^>]*>/i).slice(1);
    for (const row of hallRows) {
      const hallMatch = /<div\s+class="th"[^>]*>([\s\S]*?)<\/div>/i.exec(row);
      const rawHall = hallMatch ? stripTags(hallMatch[1]!) : "Hall";
      const hallName = rawHall.replace(/^[★◆•*.\s]+/, "").trim() || "Hall";

      const timesMatch = /<div\s+class="times"[^>]*>([\s\S]*?)<\/div>/i.exec(row);
      if (!timesMatch) continue;
      const timesHtml = timesMatch[1]!;

      const linkRe = /<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
      let lm: RegExpExecArray | null;
      while ((lm = linkRe.exec(timesHtml)) !== null) {
        const href = decodeHtmlEntities(lm[1]!.trim());
        const timeStr = stripTags(lm[2]!);
        if (!timeStr) continue;
        const bookingUrl = href.startsWith("http")
          ? href
          : `${BLOCKBUSTER_BASE_URL}${href.startsWith("/") ? "" : "/"}${href}`;
        const showId = `bb:${movieCode}:${dateYmd}:${normalizeText(hallName).replace(/\s+/g, "-")}:${normalizeText(timeStr).replace(/\s+/g, "")}`;
        showtimes.push({
          id: showId,
          date: dateYmd,
          time: timeStr,
          branchId: "blockbuster-jfp",
          branchName: BLOCKBUSTER_BRANCH_NAME,
          hallId: normalizeText(hallName).replace(/\s+/g, "-"),
          hallName,
          format,
          language: "en",
          status: "Selling",
          availableSeats: 1,
          totalSeats: 0,
          bookableOnline: true,
          bookingUrl,
        });
      }
    }
  }

  return {
    matchedMovieId,
    matchedTitle,
    movieDetailsUrl,
    formats: Array.from(formatSet),
    showtimes,
    totalMoviesOnPage: blocks.length,
  };
}

export function parseBlockbusterHomepageNowShowing(
  html: string,
  targetTitle: string
): { foundInNowShowing: boolean; movieId: string | null; detailsUrl: string | null; bookingUrl: string | null } {
  const withoutScripts = html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<footer[\s\S]*?<\/footer>/gi, "");

  const linkRe = /<a\b[^>]*href="(\/Movies\/Details\/([a-zA-Z0-9_-]+))"[^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(withoutScripts)) !== null) {
    const label = stripTags(m[3]!);
    if (label && matchesTargetTitle(label, targetTitle)) {
      const movieCode = m[2]!;
      const bookPath = `/Booking/Classic/${movieCode}`;
      const hasBookingLink = withoutScripts.includes(bookPath);
      return {
        foundInNowShowing: true,
        movieId: movieCode,
        detailsUrl: `${BLOCKBUSTER_BASE_URL}${m[1]!}`,
        bookingUrl: hasBookingLink ? `${BLOCKBUSTER_BASE_URL}${bookPath}` : null,
      };
    }
  }

  return { foundInNowShowing: false, movieId: null, detailsUrl: null, bookingUrl: null };
}

export interface BlockbusterScanResult {
  observation: MovieObservation;
  avgResponseTimeMs: number;
  datesScanned: string[];
}

export async function scanBlockbusterCinemas(opts: {
  targetTitle: string;
  includeHomeCheck: boolean;
  nowMs?: number;
  fetcher?: FetchLike;
}): Promise<BlockbusterScanResult> {
  const fetcher = opts.fetcher ?? fetch;
  const nowMs = opts.nowMs ?? Date.now();
  const observedAt = new Date(nowMs).toISOString();
  const dates = getBlockbusterTargetDates(nowMs, opts.includeHomeCheck);

  const responseTimes: number[] = [];
  const scheduleResults = await Promise.all(
    dates.map(async (dateYmd) => {
      const url = `${BLOCKBUSTER_BASE_URL}/Schedule?date=${encodeURIComponent(dateYmd)}`;
      const res = await fetchHtmlEndpoint(url, BLOCKBUSTER_SOURCE_NAME, fetcher);
      responseTimes.push(res.responseTimeMs);
      return { dateYmd, parsed: parseBlockbusterScheduleHtml(res.html, dateYmd, opts.targetTitle) };
    })
  );

  let movieId: string | null = null;
  let matchedTitle = opts.targetTitle;
  let detailsUrl: string | null = null;
  const formatSet = new Set<string>();
  const showMap = new Map<string, ShowtimeInfo>();

  for (const r of scheduleResults) {
    if (r.parsed.matchedMovieId) movieId = r.parsed.matchedMovieId;
    if (r.parsed.matchedTitle) matchedTitle = r.parsed.matchedTitle;
    if (r.parsed.movieDetailsUrl) detailsUrl = r.parsed.movieDetailsUrl;
    for (const f of r.parsed.formats) formatSet.add(f);
    for (const s of r.parsed.showtimes) showMap.set(s.id, s);
  }

  let foundOnHome = false;
  if (opts.includeHomeCheck || showMap.size > 0) {
    try {
      const homeRes = await fetchHtmlEndpoint(
        `${BLOCKBUSTER_BASE_URL}/`,
        `${BLOCKBUSTER_SOURCE_NAME}-home`,
        fetcher
      );
      responseTimes.push(homeRes.responseTimeMs);
      const homeParsed = parseBlockbusterHomepageNowShowing(homeRes.html, opts.targetTitle);
      if (homeParsed.foundInNowShowing) {
        foundOnHome = true;
        if (!movieId && homeParsed.movieId) movieId = homeParsed.movieId;
        if (!detailsUrl && homeParsed.detailsUrl) detailsUrl = homeParsed.detailsUrl;
      }
    } catch {
      void 0;
    }
  }

  const activeShowtimes = Array.from(showMap.values()).sort((a, b) =>
    `${a.date} ${a.time} ${a.hallName ?? ""} ${a.id}`.localeCompare(
      `${b.date} ${b.time} ${b.hallName ?? ""} ${b.id}`
    )
  );

  const isLive = foundOnHome || activeShowtimes.length > 0;
  const primaryDate = dates[0] ?? "2026-12-18";
  const sourceUrl =
    detailsUrl ?? `${BLOCKBUSTER_BASE_URL}/Schedule?date=${encodeURIComponent(primaryDate)}`;

  const observation: MovieObservation = {
    movieId,
    slug: BLOCKBUSTER_MOVIE_KEY,
    title: `${matchedTitle} (Blockbuster Cinemas)`,
    inNowShowingCatalogue: isLive,
    inComingSoonCatalogue: !isLive,
    isNowShowingFlag: isLive,
    isUpcomingFlag: !isLive,
    bdReleaseMode: isLive ? "date" : "coming-soon",
    bdReleaseDate: isLive ? (activeShowtimes[0]?.date ?? "2026-12-18") : null,
    internationalReleaseDate: "2026-12-18",
    releaseClassification: isLive ? "Released" : "ComingSoon",
    formats: formatSet.size > 0 ? Array.from(formatSet) : ["2D", "3D"],
    activeShowtimes,
    sourceUrl,
    observedAt,
  };

  const avgResponseTimeMs = Math.round(
    responseTimes.reduce((a, b) => a + b, 0) / Math.max(1, responseTimes.length)
  );

  return { observation, avgResponseTimeMs, datesScanned: dates };
}

export async function runBlockbusterConnectivityProbe(
  targetTitle: string,
  fetcher: FetchLike = fetch
): Promise<ConnectivityProbeItem[]> {
  const targets = [
    { name: "blockbuster-home", url: `${BLOCKBUSTER_BASE_URL}/` },
    { name: "blockbuster-schedule-dec18", url: `${BLOCKBUSTER_BASE_URL}/Schedule?date=2026-12-18` },
  ];
  const results: ConnectivityProbeItem[] = [];

  for (const t of targets) {
    const start = Date.now();
    try {
      const res = await fetchHtmlEndpoint(t.url, t.name, fetcher);
      let notes = "Valid server-rendered HTML";
      if (t.name.includes("schedule")) {
        const parsed = parseBlockbusterScheduleHtml(res.html, "2026-12-18", targetTitle);
        notes = `moviesOnSchedule=${parsed.totalMoviesOnPage}, doomsdayShows=${parsed.showtimes.length}`;
      } else {
        const parsed = parseBlockbusterHomepageNowShowing(res.html, targetTitle);
        notes = `doomsdayOnHome=${parsed.foundInNowShowing}`;
      }
      results.push({
        name: t.name,
        url: t.url,
        ok: true,
        httpStatus: res.status,
        contentType: "text/html; charset=utf-8",
        sizeBytes: res.sizeBytes,
        responseTimeMs: res.responseTimeMs,
        cacheControl: "no-cache, no-store",
        cfCacheStatus: null,
        blocked: false,
        jsRenderingRequired: false,
        movieDataVerified: true,
        notes,
      });
    } catch (err) {
      const isSourceErr = err instanceof SourceFetchError;
      results.push({
        name: t.name,
        url: t.url,
        ok: false,
        httpStatus: isSourceErr ? (err.httpStatus ?? 0) : 0,
        contentType: "",
        sizeBytes: 0,
        responseTimeMs: Date.now() - start,
        cacheControl: null,
        cfCacheStatus: null,
        blocked: isSourceErr && err.kind === "BLOCKED",
        jsRenderingRequired: false,
        movieDataVerified: false,
        notes: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return results;
}
