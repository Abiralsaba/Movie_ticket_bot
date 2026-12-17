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

export function deriveMovieState(obs: MovieObservation, nowMs: number = Date.now()): DerivedState {
  const todayYmd = getDhakaTodayYmd(nowMs);
  const activeShows = obs.activeShowtimes;
  const bookableShows = activeShows.filter((s) => s.bookableOnline);
  const soldOutShows = activeShows.filter((s) => {
    const st = normalizeText(s.status);
    return st === "soldout" || st === "sold_out" || (st === "selling" && s.availableSeats <= 0);
  });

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

    bookingStatus = "SOLD_OUT";
  } else if (activeShows.length > 0) {

    bookingStatus = "SHOWTIMES_PUBLISHED";
  } else {
    bookingStatus = "UNAVAILABLE";
  }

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

export async function detectEvents(
  previous: MovieSnapshot | null,
  current: MovieSnapshot,
  options: { isInitialScan: boolean; isTest?: boolean; alreadyAlertedBookingLive?: boolean }
): Promise<DetectedEvent[]> {
  const events: DetectedEvent[] = [];
  const testPrefix = options.isTest ? "test:" : "";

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

  const bdDateChanged =
    current.bdReleaseDate !== null &&
    (!previous || previous.bdReleaseDate !== current.bdReleaseDate);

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

  const bookableShows = current.activeShowtimes.filter((s) => s.bookableOnline);
  const wasBookable =
    Boolean(options.alreadyAlertedBookingLive) ||
    (previous !== null &&
      (previous.bookingStatus === "ADVANCE_BOOKING_OPEN" ||
        previous.bookingStatus === "BOOKING_AVAILABLE" ||
        previous.bookingStatus === "SOLD_OUT"));
  const isNowBookable =
    current.bookingStatus === "ADVANCE_BOOKING_OPEN" ||
    current.bookingStatus === "BOOKING_AVAILABLE";

  const rankBranch = (s: ShowtimeInfo): number => {
    if (s.branchId === CENTREPOINT_VENUE_ID || /centrepoint/i.test(s.branchName)) return 0;
    if (/chattogram|narayanganj/i.test(s.branchName)) return 2;
    return 1;
  };
  const sortByPriority = (a: ShowtimeInfo, b: ShowtimeInfo): number => {
    const r = rankBranch(a) - rankBranch(b);
    if (r !== 0) return r;
    return `${a.date} ${a.time} ${a.branchName} ${a.id}`.localeCompare(
      `${b.date} ${b.time} ${b.branchName} ${b.id}`
    );
  };

  if (isNowBookable && bookableShows.length > 0 && !wasBookable) {
    const prioritizedShows = [...bookableShows].sort(sortByPriority);
    const firstShow = prioritizedShows[0]!;
    const isAdvance = current.bookingStatus === "ADVANCE_BOOKING_OPEN";
    const eventType = isAdvance ? "ADVANCE_BOOKING" : "BOOKING_AVAILABLE";
    const fp = await sha256Hex(`${testPrefix}booking_live:${current.slug}`);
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
        shows: prioritizedShows.slice(0, 10),
        branches: current.branches,
        sourceUrl: current.sourceUrl,
      },
      detectedAt: current.detectedAt,
    });
  }

  const prevShowById = new Map((previous?.activeShowtimes ?? []).map((s) => [s.id, s]));
  const newlyAddedShows: ShowtimeInfo[] = current.activeShowtimes
    .filter((s) => {
      const prev = prevShowById.get(s.id);
      if (!prev) return true;
      const prevSt = normalizeText(prev.status);
      return s.bookableOnline && (prevSt === "published" || prevSt === "scheduled");
    })
    .sort(sortByPriority);
  const alreadyNotifiedBooking = events.some(
    (e) => e.eventType === "ADVANCE_BOOKING" || e.eventType === "BOOKING_AVAILABLE"
  );

  if (newlyAddedShows.length > 0 && !alreadyNotifiedBooking) {
    const showKey = newlyAddedShows
      .map((s) => `${s.id}:${s.date}:${s.time}:${s.branchId}:${s.format}:${normalizeText(s.status)}`)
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
        shows: newlyAddedShows.slice(0, 12),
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
