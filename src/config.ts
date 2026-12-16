import type { Env } from "./types.ts";

export const SITE_BASE_URL = "https://starcineplex.com";
export const API_BASE_URL = "https://api.kichole.com";

export const DEFAULT_ORG_ID = "0ab00001-0000-0000-0000-000000000001";
export const DEFAULT_MOVIE_SLUG = "avengers-doomsday";
export const DEFAULT_MOVIE_TITLE = "Avengers: Doomsday";
export const DEFAULT_MOVIE_ID = "644a3bb9-0dca-4b45-87b4-f86c90936dc5";
export const CENTREPOINT_VENUE_ID = "1ab63a71-af64-444f-85aa-d682bfd2609c";
export const CENTREPOINT_BRANCH_URL = `${SITE_BASE_URL}/branches/centrepoint-uttara`;

export const DEFAULT_PRIMARY_INTERVAL_SEC = 30;
export const DEFAULT_CATALOGUE_INTERVAL_SEC = 120;
export const DEFAULT_FAILURE_ALERT_THRESHOLD = 3;

export const MIN_PRIMARY_INTERVAL_SEC = 15;
export const MAX_PRIMARY_INTERVAL_SEC = 300;
export const MIN_CATALOGUE_INTERVAL_SEC = 60;
export const MAX_CATALOGUE_INTERVAL_SEC = 600;

export const REQUEST_TIMEOUT_MS = 10_000;
export const MAX_RESPONSE_BYTES = 1_048_576; // 1 MB safety cap
export const MANUAL_CHECK_COOLDOWN_MS = 10_000;
export const VENUE_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
export const MAX_OUTBOX_ATTEMPTS = 8;

export const USER_AGENT = "CineplexSentinel/1.0 (+https://starcineplex.com/ movie-release-monitor)";

export function buildUrls(orgId: string, slug: string, movieId?: string | null) {
  const qOrg = encodeURIComponent(orgId);
  const qSlug = encodeURIComponent(slug);
  return {
    siteMoviePage: `${SITE_BASE_URL}/movies/${qSlug}`,
    siteNowShowing: `${SITE_BASE_URL}/movies?status=now-showing`,
    siteComingSoon: `${SITE_BASE_URL}/movies?status=coming-soon`,
    siteShowtimes: `${SITE_BASE_URL}/showtimes`,
    siteCentrepoint: CENTREPOINT_BRANCH_URL,
    siteBookShow: (showId: string) => `${SITE_BASE_URL}/shows/${encodeURIComponent(showId)}/seats`,

    apiListingIds: `${API_BASE_URL}/inventory/api/shows/listing-movie-ids?orgId=${qOrg}`,
    apiNowShowing: `${API_BASE_URL}/catalog/api/movies?orgId=${qOrg}&listing=on-sale`,
    apiComingSoon: `${API_BASE_URL}/catalog/api/movies?orgId=${qOrg}&listing=coming-soon`,
    apiMovieDetails: `${API_BASE_URL}/catalog/api/movies/${qSlug}`,
    apiMovieShows: movieId
      ? `${API_BASE_URL}/inventory/api/shows?orgId=${qOrg}&movieId=${encodeURIComponent(movieId)}`
      : null,
    apiVenues: `${API_BASE_URL}/catalog/api/venues`,
    apiHalls: `${API_BASE_URL}/catalog/api/halls`,
  };
}

export function getRuntimeSettings(env: Env) {
  const primary = clampInt(
    Number(env.PRIMARY_INTERVAL_SECONDS ?? DEFAULT_PRIMARY_INTERVAL_SEC),
    MIN_PRIMARY_INTERVAL_SEC,
    MAX_PRIMARY_INTERVAL_SEC,
    DEFAULT_PRIMARY_INTERVAL_SEC
  );
  const catalogue = clampInt(
    Number(env.CATALOGUE_INTERVAL_SECONDS ?? DEFAULT_CATALOGUE_INTERVAL_SEC),
    MIN_CATALOGUE_INTERVAL_SEC,
    MAX_CATALOGUE_INTERVAL_SEC,
    DEFAULT_CATALOGUE_INTERVAL_SEC
  );
  const failureThreshold = clampInt(
    Number(env.FAILURE_ALERT_THRESHOLD ?? DEFAULT_FAILURE_ALERT_THRESHOLD),
    1,
    20,
    DEFAULT_FAILURE_ALERT_THRESHOLD
  );
  const urgentAlertBurstCount = clampInt(
    Number(env.URGENT_ALERT_BURST_COUNT ?? 4),
    1,
    5,
    4
  );
  const urgentAlertBurstDelayMs = clampInt(
    Number(env.URGENT_ALERT_BURST_DELAY_MS ?? 2000),
    0,
    5000,
    2000
  );
  return {
    appVersion: env.APP_VERSION || "1.0.0",
    orgId: env.STARCINEPLEX_ORG_ID || DEFAULT_ORG_ID,
    movieSlug: (env.TARGET_MOVIE_SLUG || DEFAULT_MOVIE_SLUG).trim().toLowerCase(),
    movieTitle: env.TARGET_MOVIE_TITLE || DEFAULT_MOVIE_TITLE,
    primaryIntervalSec: primary,
    catalogueIntervalSec: catalogue,
    failureAlertThreshold: failureThreshold,
    urgentAlertBurstCount,
    urgentAlertBurstDelayMs,
  };
}

export function clampInt(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}
