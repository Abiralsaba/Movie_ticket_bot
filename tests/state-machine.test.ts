import { describe, expect, it } from "vitest";
import { buildMovieSnapshot, deriveMovieState, detectEvents } from "../src/state-machine.ts";
import type { MovieObservation, ShowtimeInfo } from "../src/types.ts";

const NOW_MS = Date.parse("2026-12-16T10:00:00Z");

function makeBaseObs(overrides: Partial<MovieObservation> = {}): MovieObservation {
  return {
    movieId: "644a3bb9-0dca-4b45-87b4-f86c90936dc5",
    slug: "avengers-doomsday",
    title: "Avengers: Doomsday",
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
    sourceUrl: "https://starcineplex.com/movies/avengers-doomsday",
    observedAt: new Date(NOW_MS).toISOString(),
    ...overrides,
  };
}

function makeShow(overrides: Partial<ShowtimeInfo> = {}): ShowtimeInfo {
  const id = overrides.id ?? "show-1";
  return {
    id,
    date: "2026-12-18",
    time: "19:30",
    branchId: "branch-bsc",
    branchName: "Bashundhara City Shopping Mall, Panthapath",
    hallId: "hall-1",
    hallName: "Hall 1",
    format: "3D",
    language: "en",
    status: "Selling",
    availableSeats: 120,
    totalSeats: 200,
    bookableOnline: true,
    bookingUrl: `https://starcineplex.com/shows/${id}/seats`,
    ...overrides,
  };
}

describe("Movie state machine & change detection", () => {
  it("1. stays COMING_SOON / UNAVAILABLE when only in Coming Soon", async () => {
    const snap = buildMovieSnapshot(makeBaseObs(), null, NOW_MS);
    expect(snap.releaseStatus).toBe("COMING_SOON");
    expect(snap.bookingStatus).toBe("UNAVAILABLE");
    expect(snap.primaryState).toBe("COMING_SOON");

    const events = await detectEvents(snap, snap, { isInitialScan: false });
    expect(events).toHaveLength(0);
  });

  it("2. detects Now Showing transition cleanly", async () => {
    const before = buildMovieSnapshot(makeBaseObs(), null, NOW_MS);
    const after = buildMovieSnapshot(
      makeBaseObs({
        inNowShowingCatalogue: true,
        inComingSoonCatalogue: false,
        isNowShowingFlag: true,
        isUpcomingFlag: false,
      }),
      before,
      NOW_MS + 30_000
    );

    expect(after.releaseStatus).toBe("NOW_SHOWING");
    const events = await detectEvents(before, after, { isInitialScan: false });
    expect(events.map((e) => e.eventType)).toEqual(["NOW_SHOWING"]);
  });

  it("3. does NOT emit release alert if movie disappears from Coming Soon without entering Now Showing", async () => {
    const before = buildMovieSnapshot(makeBaseObs(), null, NOW_MS);
    const after = buildMovieSnapshot(
      makeBaseObs({
        inComingSoonCatalogue: false,
        inNowShowingCatalogue: false,
        isUpcomingFlag: false,
        isNowShowingFlag: false,
      }),
      before,
      NOW_MS + 30_000
    );

    expect(after.releaseStatus).toBe("UNKNOWN");
    const events = await detectEvents(before, after, { isInitialScan: false });
    expect(events).toHaveLength(0);
  });

  it("7. detects Bangladesh release date announcement", async () => {
    const before = buildMovieSnapshot(makeBaseObs(), null, NOW_MS);
    const after = buildMovieSnapshot(
      makeBaseObs({
        bdReleaseMode: "date",
        bdReleaseDate: "2026-12-18",
      }),
      before,
      NOW_MS + 30_000
    );

    expect(after.releaseStatus).toBe("RELEASE_DATE_ANNOUNCED");
    const events = await detectEvents(before, after, { isInitialScan: false });
    expect(events.map((e) => e.eventType)).toEqual(["BD_RELEASE_ANNOUNCED"]);
  });

  it("8. detects Advance Booking before official release while still classified ComingSoon", async () => {
    const before = buildMovieSnapshot(makeBaseObs(), null, NOW_MS);
    const after = buildMovieSnapshot(
      makeBaseObs({
        activeShowtimes: [makeShow({ id: "adv-1", date: "2026-12-18" })],
      }),
      before,
      NOW_MS + 30_000
    );

    expect(after.releaseStatus).toBe("COMING_SOON");
    expect(after.bookingStatus).toBe("ADVANCE_BOOKING_OPEN");
    expect(after.primaryState).toBe("ADVANCE_BOOKING_OPEN");

    const events = await detectEvents(before, after, { isInitialScan: false });
    expect(events.map((e) => e.eventType)).toEqual(["ADVANCE_BOOKING"]);
  });

  it("2. never reports tickets available for Published or Scheduled shows, and alerts only when Selling opens", async () => {
    const publishedShow = makeShow({
      id: "show-pub-1",
      status: "Published",
      bookableOnline: false,
      availableSeats: 180,
    });
    const scheduledShow = makeShow({
      id: "show-sched-1",
      status: "Scheduled",
      bookableOnline: false,
      availableSeats: 0,
    });

    const baseline = buildMovieSnapshot(makeBaseObs(), null, NOW_MS);
    const withPublished = buildMovieSnapshot(
      makeBaseObs({ activeShowtimes: [publishedShow, scheduledShow] }),
      baseline,
      NOW_MS + 30_000
    );

    expect(withPublished.bookingStatus).toBe("SHOWTIMES_PUBLISHED");
    expect(withPublished.primaryState).toBe("SHOWTIMES_PUBLISHED");

    const pubEvents = await detectEvents(baseline, withPublished, { isInitialScan: false });
    expect(pubEvents.map((e) => e.eventType)).toEqual(["NEW_SHOWTIMES"]);
    expect(pubEvents.some((e) => e.eventType === "ADVANCE_BOOKING" || e.eventType === "BOOKING_AVAILABLE")).toBe(false);

    const nowSelling = buildMovieSnapshot(
      makeBaseObs({
        activeShowtimes: [{ ...publishedShow, status: "Selling", bookableOnline: true }],
      }),
      withPublished,
      NOW_MS + 60_000
    );
    expect(nowSelling.bookingStatus).toBe("ADVANCE_BOOKING_OPEN");
    const sellingEvents = await detectEvents(withPublished, nowSelling, { isInitialScan: false });
    expect(sellingEvents.map((e) => e.eventType)).toEqual(["ADVANCE_BOOKING"]);
  });

  it("prioritizes Centrepoint, Uttara first in ticket alerts when multiple branches open", async () => {
    const baliShow = makeShow({
      id: "show-bali",
      branchId: "429925b0-b1a5-42bd-b109-4d189c608797",
      branchName: "Bali Arcade, Chattogram",
      time: "11:00",
    });
    const cpuShow = makeShow({
      id: "show-cpu",
      branchId: "1ab63a71-af64-444f-85aa-d682bfd2609c",
      branchName: "Centrepoint, Uttara",
      time: "14:00",
    });

    const before = buildMovieSnapshot(makeBaseObs(), null, NOW_MS);
    const after = buildMovieSnapshot(
      makeBaseObs({ activeShowtimes: [baliShow, cpuShow] }),
      before,
      NOW_MS + 30_000
    );

    const events = await detectEvents(before, after, { isInitialScan: false });
    expect(events).toHaveLength(1);
    const featured = events[0]!.payload.featuredShow as ShowtimeInfo;
    expect(featured.branchName).toBe("Centrepoint, Uttara");
    expect(featured.bookingUrl).toBe("https://starcineplex.com/shows/show-cpu/seats");
  });

  it("detects Dec 19 drops and Published-to-Selling flips even while Dec 18 shows are already selling", async () => {
    const dec18Show = makeShow({ id: "dec18-1", date: "2026-12-18", branchName: "Bali Arcade, Chattogram" });
    const dec19Pub = makeShow({
      id: "dec19-cpu-1",
      date: "2026-12-19",
      branchId: "1ab63a71-af64-444f-85aa-d682bfd2609c",
      branchName: "Centrepoint, Uttara",
      status: "Published",
      bookableOnline: false,
    });
    const dec19Dhaka = makeShow({
      id: "dec19-bsc-1",
      date: "2026-12-19",
      branchName: "Bashundhara City Shopping Mall, Panthapath",
      status: "Selling",
      bookableOnline: true,
    });
    const dec19Ctg = makeShow({
      id: "dec19-ctg-1",
      date: "2026-12-19",
      branchName: "Bali Arcade, Chattogram",
      status: "Selling",
      bookableOnline: true,
    });

    const snap1 = buildMovieSnapshot(
      makeBaseObs({ inNowShowingCatalogue: true, isNowShowingFlag: true, isUpcomingFlag: false, activeShowtimes: [dec18Show] }),
      null,
      NOW_MS
    );

    const snap2 = buildMovieSnapshot(
      makeBaseObs({
        inNowShowingCatalogue: true,
        isNowShowingFlag: true,
        isUpcomingFlag: false,
        activeShowtimes: [dec18Show, dec19Ctg, dec19Dhaka, dec19Pub],
      }),
      snap1,
      NOW_MS + 30_000
    );
    const ev2 = await detectEvents(snap1, snap2, { isInitialScan: false });
    expect(ev2.map((e) => e.eventType)).toEqual(["NEW_SHOWTIMES"]);
    const ordered = (ev2[0]!.payload.shows as ShowtimeInfo[]).map((s) => s.branchName);
    expect(ordered).toEqual([
      "Centrepoint, Uttara",
      "Bashundhara City Shopping Mall, Panthapath",
      "Bali Arcade, Chattogram",
    ]);

    const snap3 = buildMovieSnapshot(
      makeBaseObs({
        inNowShowingCatalogue: true,
        isNowShowingFlag: true,
        isUpcomingFlag: false,
        activeShowtimes: [
          dec18Show,
          dec19Ctg,
          dec19Dhaka,
          { ...dec19Pub, status: "Selling", bookableOnline: true },
        ],
      }),
      snap2,
      NOW_MS + 60_000
    );
    const ev3 = await detectEvents(snap2, snap3, { isInitialScan: false });
    expect(ev3.map((e) => e.eventType)).toEqual(["NEW_SHOWTIMES"]);
    expect((ev3[0]!.payload.shows as ShowtimeInfo[])[0]?.id).toBe("dec19-cpu-1");
  });

  it("supports Now Showing + Sold Out as independent non-exclusive states", () => {
    const derived = deriveMovieState(
      makeBaseObs({
        inNowShowingCatalogue: true,
        isNowShowingFlag: true,
        isUpcomingFlag: false,
        activeShowtimes: [makeShow({ availableSeats: 0, bookableOnline: false, status: "Selling" })],
      }),
      NOW_MS
    );
    expect(derived.releaseStatus).toBe("NOW_SHOWING");
    expect(derived.bookingStatus).toBe("SOLD_OUT");
    expect(derived.primaryState).toBe("SOLD_OUT");
  });

  it("9 & 10. detects new screenings and deduplicates unchanged screenings", async () => {
    const s1 = makeShow({ id: "show-1", time: "14:00" });
    const s2 = makeShow({ id: "show-2", time: "19:30" });

    const before = buildMovieSnapshot(
      makeBaseObs({
        inNowShowingCatalogue: true,
        isNowShowingFlag: true,
        isUpcomingFlag: false,
        activeShowtimes: [s1],
      }),
      null,
      NOW_MS
    );

    const sameEvents = await detectEvents(before, before, { isInitialScan: false });
    expect(sameEvents).toHaveLength(0);

    const withSecond = buildMovieSnapshot(
      makeBaseObs({
        inNowShowingCatalogue: true,
        isNowShowingFlag: true,
        isUpcomingFlag: false,
        activeShowtimes: [s1, s2],
      }),
      before,
      NOW_MS + 30_000
    );
    const addedEvents = await detectEvents(before, withSecond, { isInitialScan: false });
    expect(addedEvents.map((e) => e.eventType)).toEqual(["NEW_SHOWTIMES"]);

    const repeatEvents = await detectEvents(withSecond, withSecond, { isInitialScan: false });
    expect(repeatEvents).toHaveLength(0);
  });

  it("11. produces zero events when same status persists across multiple checks", async () => {
    const snap = buildMovieSnapshot(makeBaseObs(), null, NOW_MS);
    for (let i = 0; i < 5; i++) {
      const next = buildMovieSnapshot(makeBaseObs({ observedAt: new Date(NOW_MS + i * 30_000).toISOString() }), snap, NOW_MS + i * 30_000);
      const events = await detectEvents(snap, next, { isInitialScan: false });
      expect(events).toHaveLength(0);
    }
  });

  it("23. immediately emits availability alert when booking is already live during initialization", async () => {
    const initialLive = buildMovieSnapshot(
      makeBaseObs({
        inNowShowingCatalogue: true,
        inComingSoonCatalogue: false,
        isNowShowingFlag: true,
        isUpcomingFlag: false,
        activeShowtimes: [makeShow({ id: "live-1" })],
      }),
      null,
      NOW_MS
    );

    const events = await detectEvents(null, initialLive, { isInitialScan: true });
    const types = events.map((e) => e.eventType);
    expect(types).toContain("STARTUP");
    expect(types).toContain("NOW_SHOWING");
    expect(types).toContain("ADVANCE_BOOKING");
  });

  it("never re-triggers ADVANCE_BOOKING when SOLD_OUT flickers back to 1 seat, and only sends NEW_SHOWTIMES for new shows", async () => {
    const soldOutShow = makeShow({
      id: "existing-1",
      availableSeats: 0,
      bookableOnline: false,
      status: "SoldOut",
    });
    const reopenedShow = makeShow({
      id: "existing-1",
      availableSeats: 1,
      bookableOnline: true,
      status: "Selling",
    });
    const brandNewShow = makeShow({
      id: "new-dec20-1",
      date: "2026-12-20",
      time: "18:00",
      availableSeats: 100,
      bookableOnline: true,
      status: "Selling",
    });

    const soldOutSnap = buildMovieSnapshot(
      makeBaseObs({
        inNowShowingCatalogue: true,
        inComingSoonCatalogue: false,
        isNowShowingFlag: true,
        isUpcomingFlag: false,
        activeShowtimes: [soldOutShow],
      }),
      null,
      NOW_MS
    );
    expect(soldOutSnap.bookingStatus).toBe("SOLD_OUT");

    const flickerSnap = buildMovieSnapshot(
      makeBaseObs({
        inNowShowingCatalogue: true,
        inComingSoonCatalogue: false,
        isNowShowingFlag: true,
        isUpcomingFlag: false,
        activeShowtimes: [reopenedShow],
      }),
      soldOutSnap,
      NOW_MS + 60_000
    );
    const flickerEvents = await detectEvents(soldOutSnap, flickerSnap, {
      isInitialScan: false,
      alreadyAlertedBookingLive: true,
    });
    expect(flickerEvents).toHaveLength(0);

    const newShowSnap = buildMovieSnapshot(
      makeBaseObs({
        inNowShowingCatalogue: true,
        inComingSoonCatalogue: false,
        isNowShowingFlag: true,
        isUpcomingFlag: false,
        activeShowtimes: [soldOutShow, brandNewShow],
      }),
      soldOutSnap,
      NOW_MS + 120_000
    );
    const newShowEvents = await detectEvents(soldOutSnap, newShowSnap, {
      isInitialScan: false,
      alreadyAlertedBookingLive: true,
    });
    expect(newShowEvents.map((e) => e.eventType)).toEqual(["NEW_SHOWTIMES"]);
    expect((newShowEvents[0]!.payload.shows as ShowtimeInfo[]).map((s) => s.id)).toEqual(["new-dec20-1"]);
  });
});
