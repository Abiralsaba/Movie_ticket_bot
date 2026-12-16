import {
  buildUrls,
  MAX_RESPONSE_BYTES,
  REQUEST_TIMEOUT_MS,
  USER_AGENT,
} from "./config.ts";
import type {
  ConnectivityProbeItem,
  ListingMovieIdsResponse,
  MovieObservation,
  RawKicholeHall,
  RawKicholeMovie,
  RawKicholeShow,
  RawKicholeVenue,
  ShowtimeInfo,
} from "./types.ts";
import {
  getDhakaTodayYmd,
  normalizeText,
  parseRetryAfterSeconds,
  pickLocalized,
} from "./utils.ts";

export type FetchErrorKind =
  | "TIMEOUT"
  | "RATE_LIMITED"
  | "BLOCKED"
  | "NOT_FOUND"
  | "HTTP_ERROR"
  | "INVALID_RESPONSE"
  | "SCHEMA_CHANGED"
  | "NETWORK_ERROR";

export class SourceFetchError extends Error {
  readonly kind: FetchErrorKind;
  readonly sourceName: string;
  readonly httpStatus: number | null;
  readonly retryAfterSeconds: number | null;

  constructor(
    kind: FetchErrorKind,
    sourceName: string,
    message: string,
    httpStatus: number | null = null,
    retryAfterSeconds: number | null = null
  ) {
    super(message);
    this.name = "SourceFetchError";
    this.kind = kind;
    this.sourceName = sourceName;
    this.httpStatus = httpStatus;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const CHALLENGE_PATTERNS = [
  /cf-challenge/i,
  /challenge-platform/i,
  /just a moment\.\.\./i,
  /attention required!\s*\|\s*cloudflare/i,
  /g-recaptcha/i,
  /h-captcha/i,
  /challenges\.cloudflare\.com\/turnstile/i,
  /verify you are human/i,
  /access denied/i,
];

const ACTIVE_SHOW_STATUSES = new Set(["selling", "published", "scheduled", "soldout", "sold_out"]);

export function isChallengeOrBlockPage(body: string, contentType: string): boolean {
  const ct = contentType.toLowerCase();
  if (ct.includes("application/json")) return false;
  return CHALLENGE_PATTERNS.some((re) => re.test(body));
}

async function readTextBounded(res: Response, sourceName: string): Promise<string> {
  const contentLength = res.headers.get("content-length");
  if (contentLength && Number(contentLength) > MAX_RESPONSE_BYTES) {
    throw new SourceFetchError(
      "INVALID_RESPONSE",
      sourceName,
      `Response exceeds max allowed size (${contentLength} bytes)`,
      res.status
    );
  }
  const text = await res.text();
  if (text.length > MAX_RESPONSE_BYTES) {
    throw new SourceFetchError(
      "INVALID_RESPONSE",
      sourceName,
      `Response body exceeds max allowed size (${text.length} chars)`,
      res.status
    );
  }
  return text;
}

export async function fetchJsonEndpoint<T>(
  url: string,
  sourceName: string,
  fetcher: FetchLike = fetch
): Promise<{ data: T; responseTimeMs: number; sizeBytes: number; status: number }> {
  const start = Date.now();
  let res: Response;
  try {
    res = await fetcher(url, {
      method: "GET",
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "application/json",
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
  const text = await readTextBounded(res, sourceName);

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

  if (res.status === 404) {
    throw new SourceFetchError("NOT_FOUND", sourceName, `${sourceName} returned HTTP 404`, 404);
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

  if (!text.trim()) {
    throw new SourceFetchError(
      "INVALID_RESPONSE",
      sourceName,
      `${sourceName} returned an empty response body`,
      res.status
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new SourceFetchError(
      "INVALID_RESPONSE",
      sourceName,
      `${sourceName} returned invalid JSON (content-type: ${contentType || "unknown"})`,
      res.status
    );
  }

  return {
    data: parsed as T,
    responseTimeMs,
    sizeBytes: text.length,
    status: res.status,
  };
}

export function parseListingMovieIds(raw: unknown): ListingMovieIdsResponse {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new SourceFetchError(
      "SCHEMA_CHANGED",
      "listing-movie-ids",
      "Expected object with onSaleMovieIds and comingSoonMovieIds arrays"
    );
  }
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.onSaleMovieIds) || !Array.isArray(obj.comingSoonMovieIds)) {
    throw new SourceFetchError(
      "SCHEMA_CHANGED",
      "listing-movie-ids",
      "Missing onSaleMovieIds or comingSoonMovieIds array"
    );
  }
  return {
    onSaleMovieIds: obj.onSaleMovieIds.filter((x): x is string => typeof x === "string"),
    comingSoonMovieIds: obj.comingSoonMovieIds.filter((x): x is string => typeof x === "string"),
  };
}

export function parseMovieList(raw: unknown, sourceName: string): RawKicholeMovie[] {
  if (!Array.isArray(raw)) {
    throw new SourceFetchError(
      "SCHEMA_CHANGED",
      sourceName,
      `Expected movie array from ${sourceName}`
    );
  }
  for (const item of raw) {
    if (!item || typeof item !== "object" || typeof (item as RawKicholeMovie).slug !== "string") {
      throw new SourceFetchError(
        "SCHEMA_CHANGED",
        sourceName,
        `Movie entry missing required slug field in ${sourceName}`
      );
    }
  }
  return raw as RawKicholeMovie[];
}

export function parseMovieDetails(raw: unknown): RawKicholeMovie {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new SourceFetchError(
      "SCHEMA_CHANGED",
      "movie-details",
      "Expected movie details JSON object"
    );
  }
  const movie = raw as RawKicholeMovie;
  if (typeof movie.id !== "string" || typeof movie.slug !== "string" || !movie.title) {
    throw new SourceFetchError(
      "SCHEMA_CHANGED",
      "movie-details",
      "Movie details payload missing required id, slug, or title fields"
    );
  }
  return movie;
}

export function findMovieInCatalogue(
  movies: RawKicholeMovie[],
  targetSlug: string,
  targetTitle: string,
  targetMovieId?: string | null
): RawKicholeMovie | null {
  const normSlug = normalizeText(targetSlug);
  const stripPunct = (s: string) =>
    normalizeText(s)
      .replace(/[^a-z0-9\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  const normTargetTitle = stripPunct(targetTitle);
  const targetTokens = normTargetTitle.split(" ").filter((t) => t.length >= 3);

  // Pass 1: exact slug, UUID, or exact title match
  for (const m of movies) {
    if (normalizeText(m.slug) === normSlug) return m;
    if (targetMovieId && m.id === targetMovieId) return m;
    const titleEn = stripPunct(pickLocalized(m.title));
    if (titleEn && titleEn === normTargetTitle) return m;
  }

  // Pass 2: safeguard against duplicate/suffixed listings (e.g. "avengers-doomsday-3d" or "Avengers Doomsday (3D)")
  // Requires ALL significant title tokens (e.g. both "avengers" and "doomsday"), so "Avengers Endgame: Encore" never matches.
  for (const m of movies) {
    const slugNorm = normalizeText(m.slug);
    if (slugNorm.startsWith(`${normSlug}-`)) return m;
    const titleWords = new Set(stripPunct(pickLocalized(m.title)).split(" "));
    if (targetTokens.length >= 2 && targetTokens.every((t) => titleWords.has(t))) {
      return m;
    }
  }
  return null;
}

/**
 * Resolves official Bangladesh release date strictly matching Star Cineplex's frontend logic:
 * When `bdReleaseMode === "coming-soon"`, the site displays "Coming soon" even if
 * `localReleaseDate` holds a placeholder date. Only `"date"` (or null with active release)
 * represents an officially announced BD release date.
 */
export function resolveVerifiedBdReleaseDate(movie: RawKicholeMovie): string | null {
  const mode = normalizeText(movie.bdReleaseMode);
  if (mode === "coming-soon") return null;
  if (!movie.localReleaseDate || !/^\d{4}-\d{2}-\d{2}$/.test(movie.localReleaseDate.trim())) {
    return null;
  }
  if (mode === "date") return movie.localReleaseDate.trim();
  if (!mode && movie.isNowShowing) return movie.localReleaseDate.trim();
  return null;
}

export function parseActiveShows(
  raw: unknown,
  targetMovieId: string,
  venuesMap: Map<string, string>,
  hallsMap: Map<string, string>,
  todayYmd: string,
  orgId: string
): ShowtimeInfo[] {
  if (!Array.isArray(raw)) {
    throw new SourceFetchError("SCHEMA_CHANGED", "movie-shows", "Expected shows array");
  }
  const urls = buildUrls(orgId, "", targetMovieId);
  const active: ShowtimeInfo[] = [];

  for (const item of raw as RawKicholeShow[]) {
    if (!item || typeof item !== "object" || typeof item.id !== "string") continue;
    if (item.movieId !== targetMovieId) continue;

    const statusNorm = normalizeText(item.status);
    if (!statusNorm || !ACTIVE_SHOW_STATUSES.has(statusNorm)) continue;
    if (!item.date || !/^\d{4}-\d{2}-\d{2}$/.test(item.date) || item.date < todayYmd) continue;

    const totalSeats = Math.max(0, Number(item.totalSeats ?? 0));
    const availableSeats =
      item.availableSeats == null
        ? statusNorm === "selling"
          ? Math.max(1, totalSeats)
          : 0
        : Math.max(0, Number(item.availableSeats));
    const channelNorm = normalizeText(item.effectiveSalesChannel);
    const isSoldOut =
      statusNorm === "soldout" ||
      statusNorm === "sold_out" ||
      (statusNorm === "selling" && availableSeats <= 0);
    // Strictly bookable ONLY when status is "Selling", seats > 0, and online sales are enabled.
    // Published or Scheduled screenings must NEVER be treated as bookable tickets.
    const bookableOnline =
      statusNorm === "selling" && !isSoldOut && channelNorm !== "counteronly";

    active.push({
      id: item.id,
      date: item.date,
      time: item.time,
      branchId: item.venueId,
      branchName: venuesMap.get(item.venueId) ?? `Branch ${item.venueId.slice(0, 8)}`,
      hallId: item.hallId ?? null,
      hallName: item.hallId ? hallsMap.get(item.hallId) ?? null : null,
      format: (item.format ?? "2D").toUpperCase(),
      language: item.language ?? "en",
      status: item.status ?? "Unknown",
      availableSeats,
      totalSeats,
      bookableOnline,
      bookingUrl: urls.siteBookShow(item.id),
    });
  }

  active.sort((a, b) =>
    `${a.date} ${a.time} ${a.branchName} ${a.id}`.localeCompare(
      `${b.date} ${b.time} ${b.branchName} ${b.id}`
    )
  );
  return active;
}

/**
 * Safe HTML inspection helper (used for HTML sanity tests and connectivity probes).
 * Explicitly ignores global navigation "BUY TICKETS" links and hidden `<script>` / RSC payloads
 * so preloaded text never causes false positives.
 */
export function inspectHtmlPageSafety(html: string, targetSlug: string): {
  isValidHtml: boolean;
  isBlocked: boolean;
  isClientRenderedShell: boolean;
  hasVisibleMovieCardLink: boolean;
  hasMovieSpecificBookingControl: boolean;
} {
  const isBlocked = isChallengeOrBlockPage(html, "text/html");
  const isValidHtml = /<html[\s>]/i.test(html) && /<body[\s>]/i.test(html);
  const isClientRenderedShell =
    /MoviesPageClient|ShowtimesPageClient|Loading film artwork|Currently filtered 0 films/i.test(
      html
    );

  // Strip scripts, styles, header, and footer to avoid global nav "BUY TICKETS" and hidden RSC/JSON data.
  const visibleMain = html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<header[\s\S]*?<\/header>/gi, "")
    .replace(/<footer[\s\S]*?<\/footer>/gi, "");

  const escapedSlug = targetSlug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const hasVisibleMovieCardLink = new RegExp(
    `href=["']\\/movies\\/${escapedSlug}["']`,
    "i"
  ).test(visibleMain);

  const hasMovieSpecificBookingControl =
    /href=["']\/shows\/[0-9a-f-]{8,}\/seats["']/i.test(visibleMain);

  return {
    isValidHtml,
    isBlocked,
    isClientRenderedShell,
    hasVisibleMovieCardLink,
    hasMovieSpecificBookingControl,
  };
}

export interface VenueLookup {
  venues: Map<string, string>;
  halls: Map<string, string>;
}

export async function fetchVenueAndHallLookup(
  orgId: string,
  fetcher: FetchLike = fetch
): Promise<VenueLookup> {
  const urls = buildUrls(orgId, "");
  const [venuesRes, hallsRes] = await Promise.all([
    fetchJsonEndpoint<RawKicholeVenue[]>(urls.apiVenues, "venues", fetcher),
    fetchJsonEndpoint<RawKicholeHall[]>(urls.apiHalls, "halls", fetcher),
  ]);

  const venues = new Map<string, string>();
  if (Array.isArray(venuesRes.data)) {
    for (const v of venuesRes.data) {
      if (v && typeof v.id === "string") {
        venues.set(v.id, pickLocalized(v.name, v.shortCode ?? v.id));
      }
    }
  }

  const halls = new Map<string, string>();
  if (Array.isArray(hallsRes.data)) {
    for (const h of hallsRes.data) {
      if (h && typeof h.id === "string") {
        halls.set(h.id, pickLocalized(h.name, h.tier ?? "Hall"));
      }
    }
  }

  return { venues, halls };
}

export interface ScanOptions {
  orgId: string;
  targetSlug: string;
  targetTitle: string;
  knownMovieId: string | null;
  includeCatalogues: boolean;
  venueLookup: VenueLookup;
  nowMs?: number;
  fetcher?: FetchLike;
}

export interface ScanResult {
  observation: MovieObservation;
  avgResponseTimeMs: number;
  disappearedFromComingSoon: boolean;
  needsVenueRefresh: boolean;
}

/**
 * Executes a tiered scan of Star Cineplex's verified public endpoints.
 * Tier 1 (every cycle): listing-movie-ids (~518 B) + movie details (~5.9 KB) + movie shows (~3.4 KB).
 * Tier 2 (every 120s OR immediately on change): full on-sale & coming-soon catalogues for cross-verification.
 */
export async function scanStarCineplex(opts: ScanOptions): Promise<ScanResult> {
  const fetcher = opts.fetcher ?? fetch;
  const nowMs = opts.nowMs ?? Date.now();
  const observedAt = new Date(nowMs).toISOString();
  const todayYmd = getDhakaTodayYmd(nowMs);
  const urls = buildUrls(opts.orgId, opts.targetSlug, opts.knownMovieId);

  const responseTimes: number[] = [];

  // Tier 1: fast listing IDs + movie details in parallel
  const [listingRes, movieRes] = await Promise.all([
    fetchJsonEndpoint<unknown>(urls.apiListingIds, "listing-movie-ids", fetcher),
    fetchJsonEndpoint<unknown>(urls.apiMovieDetails, "movie-details", fetcher),
  ]);
  responseTimes.push(listingRes.responseTimeMs, movieRes.responseTimeMs);

  const listingIds = parseListingMovieIds(listingRes.data);
  const movie = parseMovieDetails(movieRes.data);
  const movieId = movie.id;

  let inNowShowingCatalogue = listingIds.onSaleMovieIds.includes(movieId);
  let inComingSoonCatalogue = listingIds.comingSoonMovieIds.includes(movieId);

  // Fetch movie showtimes (Monitor D)
  const showsUrl = buildUrls(opts.orgId, opts.targetSlug, movieId).apiMovieShows!;
  const showsRes = await fetchJsonEndpoint<unknown>(showsUrl, "movie-shows", fetcher);
  responseTimes.push(showsRes.responseTimeMs);

  // Tier 2: full catalogue verification on cadence OR whenever movie appears in Now Showing or leaves Coming Soon
  let disappearedFromComingSoon = false;
  let alternateOnSaleMovie: RawKicholeMovie | null = null;
  const shouldCrossVerify =
    opts.includeCatalogues || inNowShowingCatalogue || !inComingSoonCatalogue || Boolean(movie.isNowShowing);

  if (shouldCrossVerify) {
    const [nsRes, csRes] = await Promise.all([
      fetchJsonEndpoint<unknown>(urls.apiNowShowing, "now-showing-catalogue", fetcher),
      fetchJsonEndpoint<unknown>(urls.apiComingSoon, "coming-soon-catalogue", fetcher),
    ]);
    responseTimes.push(nsRes.responseTimeMs, csRes.responseTimeMs);

    const nsMovies = parseMovieList(nsRes.data, "now-showing-catalogue");
    const csMovies = parseMovieList(csRes.data, "coming-soon-catalogue");

    const foundInNs = findMovieInCatalogue(nsMovies, opts.targetSlug, opts.targetTitle, movieId);
    const foundInCs = findMovieInCatalogue(csMovies, opts.targetSlug, opts.targetTitle, movieId);

    inNowShowingCatalogue = Boolean(foundInNs);
    inComingSoonCatalogue = Boolean(foundInCs);
    disappearedFromComingSoon = !foundInCs && !foundInNs;
    if (foundInNs && foundInNs.id !== movieId) {
      alternateOnSaleMovie = foundInNs;
    }
  }

  let rawShowsCombined: unknown[] = Array.isArray(showsRes.data) ? [...showsRes.data] : [];
  let targetShowMovieIds = [movieId];

  // Safeguard: if Star Cineplex creates a duplicate on-sale movie record (e.g. "avengers-doomsday-3d"),
  // also fetch its shows so tickets can never slip past us.
  if (alternateOnSaleMovie) {
    const altShowsUrl = buildUrls(opts.orgId, alternateOnSaleMovie.slug, alternateOnSaleMovie.id).apiMovieShows;
    if (altShowsUrl) {
      try {
        const altShowsRes = await fetchJsonEndpoint<unknown>(altShowsUrl, "movie-shows-alt", fetcher);
        responseTimes.push(altShowsRes.responseTimeMs);
        if (Array.isArray(altShowsRes.data)) {
          rawShowsCombined = [...rawShowsCombined, ...altShowsRes.data];
          targetShowMovieIds.push(alternateOnSaleMovie.id);
        }
      } catch {
        // Keep primary scan intact even if alternate fetch fails
      }
    }
  }

  const parseCombinedShows = (venues: Map<string, string>, halls: Map<string, string>) => {
    const dedup = new Map<string, ShowtimeInfo>();
    for (const id of targetShowMovieIds) {
      for (const show of parseActiveShows(rawShowsCombined, id, venues, halls, todayYmd, opts.orgId)) {
        dedup.set(show.id, show);
      }
    }
    return Array.from(dedup.values()).sort((a, b) =>
      `${a.date} ${a.time} ${a.branchName} ${a.id}`.localeCompare(
        `${b.date} ${b.time} ${b.branchName} ${b.id}`
      )
    );
  };

  let activeShowtimes = parseCombinedShows(opts.venueLookup.venues, opts.venueLookup.halls);

  // If we found active showtimes with unresolved branch names, signal caller to refresh venues.
  const needsVenueRefresh =
    activeShowtimes.length > 0 &&
    activeShowtimes.some((s) => s.branchName.startsWith("Branch "));

  if (needsVenueRefresh) {
    try {
      const fresh = await fetchVenueAndHallLookup(opts.orgId, fetcher);
      activeShowtimes = parseCombinedShows(fresh.venues, fresh.halls);
      for (const [k, v] of fresh.venues) opts.venueLookup.venues.set(k, v);
      for (const [k, v] of fresh.halls) opts.venueLookup.halls.set(k, v);
    } catch {
      // Keep fallback branch names rather than failing the scan
    }
  }

  const effectiveMovie = alternateOnSaleMovie ?? movie;
  const effectiveSourceUrl = buildUrls(opts.orgId, effectiveMovie.slug).siteMoviePage;

  const observation: MovieObservation = {
    movieId: effectiveMovie.id,
    slug: opts.targetSlug,
    title: pickLocalized(effectiveMovie.title, opts.targetTitle),
    inNowShowingCatalogue,
    inComingSoonCatalogue,
    isNowShowingFlag: Boolean(movie.isNowShowing || alternateOnSaleMovie?.isNowShowing),
    isUpcomingFlag: Boolean(movie.isUpcoming && !alternateOnSaleMovie),
    bdReleaseMode: effectiveMovie.bdReleaseMode ?? movie.bdReleaseMode ?? null,
    bdReleaseDate:
      resolveVerifiedBdReleaseDate(effectiveMovie) ?? resolveVerifiedBdReleaseDate(movie),
    internationalReleaseDate: effectiveMovie.releaseDate ?? movie.releaseDate ?? null,
    releaseClassification: effectiveMovie.releaseClassification ?? movie.releaseClassification ?? null,
    formats: Array.isArray(effectiveMovie.formats) ? effectiveMovie.formats : [],
    activeShowtimes,
    sourceUrl: effectiveSourceUrl,
    observedAt,
  };

  const avgResponseTimeMs = Math.round(
    responseTimes.reduce((a, b) => a + b, 0) / Math.max(1, responseTimes.length)
  );

  return {
    observation,
    avgResponseTimeMs,
    disappearedFromComingSoon,
    needsVenueRefresh,
  };
}

/**
 * Phase 2 connectivity test: probes both Star Cineplex HTML pages and verified public JSON APIs
 * from inside the Cloudflare Workers runtime.
 */
export async function runConnectivityProbe(
  orgId: string,
  targetSlug: string,
  fetcher: FetchLike = fetch
): Promise<{ ok: boolean; probedAt: string; results: ConnectivityProbeItem[] }> {
  const urls = buildUrls(orgId, targetSlug);
  const targets = [
    { name: "html-now-showing", url: urls.siteNowShowing, expectJson: false },
    { name: "html-movie-details", url: urls.siteMoviePage, expectJson: false },
    { name: "api-listing-ids", url: urls.apiListingIds, expectJson: true },
    { name: "api-now-showing", url: urls.apiNowShowing, expectJson: true },
    { name: "api-movie-details", url: urls.apiMovieDetails, expectJson: true },
  ];

  const results: ConnectivityProbeItem[] = [];

  for (const t of targets) {
    const start = Date.now();
    try {
      const res = await fetcher(t.url, {
        headers: {
          "User-Agent": USER_AGENT,
          Accept: t.expectJson ? "application/json" : "text/html,application/xhtml+xml",
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const text = await res.text();
      const responseTimeMs = Date.now() - start;
      const contentType = res.headers.get("content-type") ?? "";
      const blocked = res.status === 403 || isChallengeOrBlockPage(text, contentType);

      let movieDataVerified = false;
      let jsRenderingRequired = false;
      let notes = "";

      if (t.expectJson) {
        try {
          const json = JSON.parse(text);
          if (t.name === "api-listing-ids") {
            const parsed = parseListingMovieIds(json);
            movieDataVerified = parsed.onSaleMovieIds.length > 0;
            notes = `onSale=${parsed.onSaleMovieIds.length}, comingSoon=${parsed.comingSoonMovieIds.length}`;
          } else if (t.name === "api-now-showing") {
            const list = parseMovieList(json, t.name);
            movieDataVerified = list.length > 0;
            notes = `Verified ${list.length} Now Showing movies`;
          } else if (t.name === "api-movie-details") {
            const details = parseMovieDetails(json);
            movieDataVerified = normalizeText(details.slug) === normalizeText(targetSlug);
            notes = `slug=${details.slug}, isNowShowing=${details.isNowShowing}, bdReleaseMode=${details.bdReleaseMode}`;
          }
        } catch (e) {
          notes = `JSON validation failed: ${e instanceof Error ? e.message : String(e)}`;
        }
      } else {
        const htmlCheck = inspectHtmlPageSafety(text, targetSlug);
        jsRenderingRequired = htmlCheck.isClientRenderedShell;
        movieDataVerified = htmlCheck.isValidHtml && !htmlCheck.isBlocked;
        notes = htmlCheck.isClientRenderedShell
          ? "Valid HTML shell (client-side Next.js hydration; structured data served via api.kichole.com)"
          : "Valid HTML response";
      }

      results.push({
        name: t.name,
        url: t.url,
        ok: res.ok && !blocked && movieDataVerified,
        httpStatus: res.status,
        contentType,
        sizeBytes: text.length,
        responseTimeMs,
        cacheControl: res.headers.get("cache-control"),
        cfCacheStatus: res.headers.get("cf-cache-status"),
        blocked,
        jsRenderingRequired,
        movieDataVerified,
        notes,
      });
    } catch (err) {
      results.push({
        name: t.name,
        url: t.url,
        ok: false,
        httpStatus: 0,
        contentType: "",
        sizeBytes: 0,
        responseTimeMs: Date.now() - start,
        cacheControl: null,
        cfCacheStatus: null,
        blocked: false,
        jsRenderingRequired: false,
        movieDataVerified: false,
        notes: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const apiOk = results.filter((r) => r.name.startsWith("api-")).every((r) => r.ok);
  return { ok: apiOk, probedAt: new Date().toISOString(), results };
}
