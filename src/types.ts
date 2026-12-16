export type MovieStateCode =
  | "UNKNOWN"
  | "COMING_SOON"
  | "RELEASE_DATE_ANNOUNCED"
  | "SHOWTIMES_PUBLISHED"
  | "ADVANCE_BOOKING_OPEN"
  | "NOW_SHOWING"
  | "BOOKING_AVAILABLE"
  | "SOLD_OUT"
  | "SOURCE_UNAVAILABLE";

export type ReleaseStatus =
  | "UNKNOWN"
  | "COMING_SOON"
  | "RELEASE_DATE_ANNOUNCED"
  | "NOW_SHOWING"
  | "SOURCE_UNAVAILABLE";

export type BookingStatus =
  | "UNKNOWN"
  | "UNAVAILABLE"
  | "SHOWTIMES_PUBLISHED"
  | "ADVANCE_BOOKING_OPEN"
  | "BOOKING_AVAILABLE"
  | "SOLD_OUT";

export type MonitorEventType =
  | "STARTUP"
  | "NOW_SHOWING"
  | "ADVANCE_BOOKING"
  | "BOOKING_AVAILABLE"
  | "BD_RELEASE_ANNOUNCED"
  | "NEW_SHOWTIMES"
  | "SYSTEM_FAILURE"
  | "SYSTEM_RECOVERY";

export type SourceStatus = "HEALTHY" | "DEGRADED" | "RATE_LIMITED" | "BLOCKED" | "ERROR";

export interface Env {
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

export interface LocalizedText {
  en?: string | null;
  bn?: string | null;
}

export interface RawKicholeMovie {
  id: string;
  title: LocalizedText | string;
  slug: string;
  duration?: number | null;
  releaseDate?: string | null;
  localReleaseDate?: string | null;
  bdReleaseMode?: string | null;
  releaseClassification?: string | null;
  language?: string | null;
  isNowShowing?: boolean;
  isUpcoming?: boolean;
  formats?: string[] | null;
  approvalStatus?: string | null;
}

export interface RawKicholeShow {
  id: string;
  movieId: string;
  venueId: string;
  hallId?: string | null;
  date: string;
  time: string;
  language?: string | null;
  format?: string | null;
  status?: string | null;
  totalSeats?: number | null;
  availableSeats?: number | null;
  effectiveSalesChannel?: string | null;
}

export interface RawKicholeVenue {
  id: string;
  ownerOrgId?: string | null;
  name: LocalizedText | string;
  shortCode?: string | null;
  isActive?: boolean;
}

export interface RawKicholeHall {
  id: string;
  venueId: string;
  name: LocalizedText | string;
  tier?: string | null;
}

export interface ListingMovieIdsResponse {
  onSaleMovieIds: string[];
  comingSoonMovieIds: string[];
}

export interface ShowtimeInfo {
  id: string;
  date: string;
  time: string;
  branchId: string;
  branchName: string;
  hallId: string | null;
  hallName: string | null;
  format: string;
  language: string;
  status: string;
  availableSeats: number;
  totalSeats: number;
  bookableOnline: boolean;
  bookingUrl: string;
}

export interface MovieObservation {
  movieId: string | null;
  slug: string;
  title: string;
  inNowShowingCatalogue: boolean;
  inComingSoonCatalogue: boolean;
  isNowShowingFlag: boolean;
  isUpcomingFlag: boolean;
  bdReleaseMode: string | null;
  bdReleaseDate: string | null;
  internationalReleaseDate: string | null;
  releaseClassification: string | null;
  formats: string[];
  activeShowtimes: ShowtimeInfo[];
  sourceUrl: string;
  observedAt: string;
}

export interface MovieSnapshot {
  movieId: string | null;
  slug: string;
  title: string;
  primaryState: MovieStateCode;
  releaseStatus: ReleaseStatus;
  bookingStatus: BookingStatus;
  inNowShowingCatalogue: boolean;
  inComingSoonCatalogue: boolean;
  bdReleaseMode: string | null;
  bdReleaseDate: string | null;
  internationalReleaseDate: string | null;
  formats: string[];
  branches: string[];
  activeShowtimes: ShowtimeInfo[];
  bookingLinks: string[];
  sourceUrl: string;
  lastSuccessfulCheckAt: string;
  lastStatusChangeAt: string;
  detectedAt: string;
}

export interface DetectedEvent {
  fingerprint: string;
  movieSlug: string;
  eventType: MonitorEventType;
  summary: string;
  payload: Record<string, unknown>;
  detectedAt: string;
}

export interface OutboxRecord {
  id: number;
  fingerprint: string;
  eventType: MonitorEventType;
  text: string;
  buttonsJson: string | null;
  status: "PENDING" | "SENT" | "FAILED";
  attempts: number;
  nextAttemptAt: number;
  lastError: string | null;
  createdAt: string;
  sentAt: string | null;
}

export interface SourceHealth {
  sourceName: string;
  status: SourceStatus;
  consecutiveFailures: number;
  lastSuccessAt: string | null;
  lastErrorAt: string | null;
  lastErrorMessage: string | null;
  nextRetryAt: string | null;
  alertSent: boolean;
  suspended: boolean;
}

export interface MonitorConfig {
  enabled: boolean;
  initialized: boolean;
  primaryIntervalSec: number;
  catalogueIntervalSec: number;
  failureAlertThreshold: number;
  lastCatalogueCheckAt: number;
  lastManualCheckAt: number;
  lastVenueRefreshAt: number;
}

export interface HealthMetrics {
  totalChecks: number;
  successfulChecks: number;
  failedChecks: number;
  consecutiveFailures: number;
  avgResponseTimeMs: number;
  lastCheckAt: string | null;
  lastSuccessAt: string | null;
  nextCheckAt: string | null;
  lastNotificationStatus: string | null;
}

export interface InlineButton {
  text: string;
  url: string;
}

export interface ConnectivityProbeItem {
  name: string;
  url: string;
  ok: boolean;
  httpStatus: number;
  contentType: string;
  sizeBytes: number;
  responseTimeMs: number;
  cacheControl: string | null;
  cfCacheStatus: string | null;
  blocked: boolean;
  jsRenderingRequired: boolean;
  movieDataVerified: boolean;
  notes: string;
}

export interface MonitoredMovieConfig {
  slug: string;
  title: string;
  movieId: string | null;
  enabled: boolean;
}
