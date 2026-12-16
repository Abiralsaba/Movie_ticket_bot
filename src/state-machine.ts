import { CENTREPOINT_VENUE_ID } from "./config.ts";
import type {
  BookingStatus,
  DetectedEvent,
  MovieObservation,
  MovieSnapshot,
  MovieStateCode,
  ReleaseStatus,
  ShowtimeInfo,
} from "./types.ts";
import { getDhakaTodayYmd, normalizeText, sha256Hex } from "./utils.ts";

export interface DerivedState {
  releaseStatus: ReleaseStatus;
  bookingStatus: BookingStatus;
  primaryState: MovieStateCode;
}

/**
 * Derives independent release status and booking availability status from a verified observation.
 * Handles non-exclusive states:
 * - A movie can be Coming Soon / ComingSoon classification while Advance Booking is open (e.g. Dune: Part Three).
 * - A movie can be Now Showing while all current screenings are Sold Out.
 */
export function deriveMovieState(obs: MovieObservation, nowMs: number = Date.now()): DerivedState {
  const todayYmd = getDhakaTodayYmd(nowMs);
  const activeShows = obs.activeShowtimes;
  const bookableShows = activeShows.filter((s) => s.bookableOnline);
  const soldOutShows = activeShows.filter((s) => {
    const st = normalizeText(s.status);
    return st === "soldout" || st === "sold_out" || (st === "selling" && s.availableSeats <= 0);
  });

  // 1. Release status
  let releaseStatus: ReleaseStatus;
  if (obs.inNowShowingCatalogue || (obs.isNowShowingFlag && !obs.isUpcomingFlag)) {
    releaseStatus = "NOW_SHOWING";
  } else if (obs.bdReleaseDate) {
    releaseStatus = "RELEASE_DATE_ANNOUNCED";
  } else if (obs.inComingSoonCatalogue || obs.isUpcomingFlag) {
    releaseStatus = "COMING_SOON";
  } else {
    releaseStatus = "UNKNOWN";
  }

  // 2. Booking status (independent of release status)
  let bookingStatus: BookingStatus;
  const isBeforeRelease =
    normalizeText(obs.releaseClassification) === "comingsoon" ||
    Boolean(obs.bdReleaseDate && obs.bdReleaseDate > todayYmd) ||
    Boolean(obs.internationalReleaseDate && obs.internationalReleaseDate > todayYmd);

  if (bookableShows.length > 0) {
    bookingStatus =
      isBeforeRelease || !obs.isNowShowingFlag
        ? "ADVANCE_BOOKING_OPEN"
        : "BOOKING_AVAILABLE";
  } else if (soldOutShows.length > 0) {
    // Active Selling/SoldOut shows exist, with zero bookable seats remaining
    bookingStatus = "SOLD_OUT";
  } else if (activeShows.length > 0) {
    // Published, Scheduled, or counter-only shows exist — tickets are NOT live online yet
    bookingStatus = "SHOWTIMES_PUBLISHED";
  } else {
    bookingStatus = "UNAVAILABLE";
  }

  // 3. Primary summary state (highest-priority actionable state)
  let primaryState: MovieStateCode;
  if (bookingStatus === "ADVANCE_BOOKING_OPEN") {
    primaryState = "ADVANCE_BOOKING_OPEN";
  } else if (bookingStatus === "BOOKING_AVAILABLE") {
    primaryState = "BOOKING_AVAILABLE";
  } else if (bookingStatus === "SOLD_OUT") {
    primaryState = "SOLD_OUT";
  } else if (releaseStatus === "NOW_SHOWING") {
    primaryState = "NOW_SHOWING";
  } else if (bookingStatus === "SHOWTIMES_PUBLISHED") {
    primaryState = "SHOWTIMES_PUBLISHED";
  } else if (releaseStatus === "RELEASE_DATE_ANNOUNCED") {
    primaryState = "RELEASE_DATE_ANNOUNCED";
  } else if (releaseStatus === "COMING_SOON") {
    primaryState = "COMING_SOON";
  } else {
    primaryState = "UNKNOWN";
  }

  return { releaseStatus, bookingStatus, primaryState };
}

export function buildMovieSnapshot(
  obs: MovieObservation,
  previous: MovieSnapshot | null,
  nowMs: number = Date.now()
): MovieSnapshot {
  const derived = deriveMovieState(obs, nowMs);
  const statusChanged =
    !previous ||
    previous.primaryState !== derived.primaryState ||
    previous.releaseStatus !== derived.releaseStatus ||
    previous.bookingStatus !== derived.bookingStatus ||
    previous.bdReleaseDate !== obs.bdReleaseDate;

  const branches = Array.from(new Set(obs.activeShowtimes.map((s) => s.branchName))).sort();
  const bookingLinks = Array.from(
    new Set(obs.activeShowtimes.filter((s) => s.bookableOnline).map((s) => s.bookingUrl))
  );

  return {
    movieId: obs.movieId,
    slug: obs.slug,
    title: obs.title,
    primaryState: derived.primaryState,
    releaseStatus: derived.releaseStatus,
    bookingStatus: derived.bookingStatus,
    inNowShowingCatalogue: obs.inNowShowingCatalogue,
    inComingSoonCatalogue: obs.inComingSoonCatalogue,
    bdReleaseMode: obs.bdReleaseMode,
    bdReleaseDate: obs.bdReleaseDate,
    internationalReleaseDate: obs.internationalReleaseDate,
    formats: [...obs.formats].sort(),
    branches,
    activeShowtimes: obs.activeShowtimes,
    bookingLinks,
    sourceUrl: obs.sourceUrl,
    lastSuccessfulCheckAt: obs.observedAt,
    lastStatusChangeAt: statusChanged
      ? obs.observedAt
      : previous?.lastStatusChangeAt ?? obs.observedAt,
    detectedAt: obs.observedAt,
  };
}

/**
 * Checks whether the core movie state meaningfully changed (used to avoid redundant SQLite writes).
 */
export function hasSnapshotMateriallyChanged(
  prev: MovieSnapshot | null,
  next: MovieSnapshot
): boolean {
  if (!prev) return true;
  if (
    prev.movieId !== next.movieId ||
    prev.primaryState !== next.primaryState ||
    prev.releaseStatus !== next.releaseStatus ||
    prev.bookingStatus !== next.bookingStatus ||
    prev.inNowShowingCatalogue !== next.inNowShowingCatalogue ||
    prev.inComingSoonCatalogue !== next.inComingSoonCatalogue ||
    prev.bdReleaseMode !== next.bdReleaseMode ||
    prev.bdReleaseDate !== next.bdReleaseDate ||
    prev.internationalReleaseDate !== next.internationalReleaseDate
  ) {
    return true;
  }
  if (prev.formats.join(",") !== next.formats.join(",")) return true;
  if (prev.activeShowtimes.length !== next.activeShowtimes.length) return true;
  const prevIds = prev.activeShowtimes.map((s) => `${s.id}:${s.status}:${s.bookableOnline}`).join("|");
  const nextIds = next.activeShowtimes.map((s) => `${s.id}:${s.status}:${s.bookableOnline}`).join("|");
  return prevIds !== nextIds;
}

/**
 * Compares previous verified snapshot against the new snapshot and generates
 * uniquely fingerprinted logical events (zero duplicates across repeated checks).
 */
export async function detectEvents(
  previous: MovieSnapshot | null,
  current: MovieSnapshot,
  options: { isInitialScan: boolean; isTest?: boolean }
): Promise<DetectedEvent[]> {
  const events: DetectedEvent[] = [];
  const testPrefix = options.isTest ? "test:" : "";

  // 1. Initial startup status notification
  if (options.isInitialScan && !options.isTest) {
    const fp = await sha256Hex(`${testPrefix}startup:${current.slug}`);
    events.push({
      fingerprint: fp,
      movieSlug: current.slug,
      eventType: "STARTUP",
      summary: `Initial status verified: ${current.primaryState}`,
      payload: {
        title: current.title,
        releaseStatus: current.releaseStatus,
        bookingStatus: current.bookingStatus,
        bdReleaseDate: current.bdReleaseDate,
        internationalReleaseDate: current.internationalReleaseDate,
        sourceUrl: current.sourceUrl,
      },
      detectedAt: current.detectedAt,
    });
  }

  // 2. Now Showing detected (Monitor A / B)
  const becameNowShowing =
    current.releaseStatus === "NOW_SHOWING" &&
    (!previous || previous.releaseStatus !== "NOW_SHOWING");

  if (becameNowShowing) {
    const prevLabel = previous ? formatStatusLabel(previous.releaseStatus) : "Coming Soon";
    const fp = await sha256Hex(
      `${testPrefix}now_showing:${current.slug}:${current.releaseStatus}`
    );
    events.push({
      fingerprint: fp,
      movieSlug: current.slug,
      eventType: "NOW_SHOWING",
      summary: `${current.title} appeared in Now Showing`,
      payload: {
        title: current.title,
        previousStatus: prevLabel,
        currentStatus: "Now Showing",
        sourceUrl: current.sourceUrl,
      },
      detectedAt: current.detectedAt,
    });
  }

  // 3. Bangladesh release date announced (Monitor B)
  const bdDateChanged =
    current.bdReleaseDate !== null &&
    (!previous || previous.bdReleaseDate !== current.bdReleaseDate);

  // Only emit release-announced event when transitioning from Coming Soon / null or changing date
  // (skip on initial scan if already NOW_SHOWING to avoid noisy double alerts)
  if (bdDateChanged && !(options.isInitialScan && current.releaseStatus === "NOW_SHOWING")) {
    const fp = await sha256Hex(
      `${testPrefix}bd_release:${current.slug}:${current.bdReleaseDate}`
    );
    events.push({
      fingerprint: fp,
      movieSlug: current.slug,
      eventType: "BD_RELEASE_ANNOUNCED",
      summary: `Bangladesh release date announced: ${current.bdReleaseDate}`,
      payload: {
        title: current.title,
        previousStatus: previous?.bdReleaseDate ?? "Coming Soon",
        bdReleaseDate: current.bdReleaseDate,
        sourceUrl: current.sourceUrl,
      },
      detectedAt: current.detectedAt,
    });
  }

  // 4. Advance booking / booking available (Monitor B / D)
  const bookableShows = current.activeShowtimes.filter((s) => s.bookableOnline);
  const wasBookable =
    previous !== null &&
    (previous.bookingStatus === "ADVANCE_BOOKING_OPEN" ||
      previous.bookingStatus === "BOOKING_AVAILABLE");
  const isNowBookable =
    current.bookingStatus === "ADVANCE_BOOKING_OPEN" ||
    current.bookingStatus === "BOOKING_AVAILABLE";

  if (isNowBookable && bookableShows.length > 0 && !wasBookable) {
    // Prioritize Centrepoint, Uttara when available so preferred branch shows up first!
    const prioritizedShows = [...bookableShows].sort((a, b) => {
      const aCpu = a.branchId === CENTREPOINT_VENUE_ID || /centrepoint/i.test(a.branchName) ? 0 : 1;
      const bCpu = b.branchId === CENTREPOINT_VENUE_ID || /centrepoint/i.test(b.branchName) ? 0 : 1;
      return aCpu - bCpu;
    });
    const firstShow = prioritizedShows[0]!;
    const isAdvance = current.bookingStatus === "ADVANCE_BOOKING_OPEN";
    const eventType = isAdvance ? "ADVANCE_BOOKING" : "BOOKING_AVAILABLE";
    const fp = await sha256Hex(
      `${testPrefix}booking_live:${current.slug}:${eventType}:${firstShow.id}:${firstShow.date}:${firstShow.time}:${firstShow.branchId}`
    );
    events.push({
      fingerprint: fp,
      movieSlug: current.slug,
      eventType,
      summary: `${current.title} tickets are live (${bookableShows.length} showtime(s))`,
      payload: {
        title: current.title,
        bookingStatusLabel: isAdvance ? "Advance Booking" : "Booking Available",
        showCount: bookableShows.length,
        featuredShow: firstShow,
        shows: prioritizedShows.slice(0, 8),
        branches: current.branches,
        sourceUrl: current.sourceUrl,
      },
      detectedAt: current.detectedAt,
    });
  }

  // 5. New screenings published (Monitor D)
  // Fires when new active showtimes appear that weren't in previous snapshot
  // (avoid duplicating the exact initial batch if we already fired ADVANCE_BOOKING / BOOKING_AVAILABLE above)
  const prevShowIds = new Set((previous?.activeShowtimes ?? []).map((s) => s.id));
  const newlyAddedShows: ShowtimeInfo[] = current.activeShowtimes
    .filter((s) => !prevShowIds.has(s.id))
    .sort((a, b) => {
      const aCpu = a.branchId === CENTREPOINT_VENUE_ID || /centrepoint/i.test(a.branchName) ? 0 : 1;
      const bCpu = b.branchId === CENTREPOINT_VENUE_ID || /centrepoint/i.test(b.branchName) ? 0 : 1;
      return aCpu - bCpu;
    });
  const alreadyNotifiedBooking = events.some(
    (e) => e.eventType === "ADVANCE_BOOKING" || e.eventType === "BOOKING_AVAILABLE"
  );

  if (newlyAddedShows.length > 0 && !alreadyNotifiedBooking) {
    const showKey = newlyAddedShows
      .map((s) => `${s.id}:${s.date}:${s.time}:${s.branchId}:${s.format}`)
      .sort()
      .join("|");
    const fp = await sha256Hex(`${testPrefix}new_showtimes:${current.slug}:${showKey}`);
    events.push({
      fingerprint: fp,
      movieSlug: current.slug,
      eventType: "NEW_SHOWTIMES",
      summary: `${newlyAddedShows.length} new showtime(s) published`,
      payload: {
        title: current.title,
        shows: newlyAddedShows.slice(0, 10),
        totalNewShows: newlyAddedShows.length,
        sourceUrl: current.sourceUrl,
      },
      detectedAt: current.detectedAt,
    });
  }

  return events;
}

export function formatStatusLabel(status: ReleaseStatus | BookingStatus | MovieStateCode): string {
  switch (status) {
    case "COMING_SOON":
      return "Coming Soon";
    case "RELEASE_DATE_ANNOUNCED":
      return "Release Date Announced";
    case "NOW_SHOWING":
      return "Now Showing";
    case "SHOWTIMES_PUBLISHED":
      return "Showtimes Published";
    case "ADVANCE_BOOKING_OPEN":
      return "Advance Booking Open";
    case "BOOKING_AVAILABLE":
      return "Booking Available";
    case "SOLD_OUT":
      return "Sold Out";
    case "UNAVAILABLE":
      return "Unavailable";
    case "SOURCE_UNAVAILABLE":
      return "Source Unavailable";
    default:
      return "Unknown";
  }
}
