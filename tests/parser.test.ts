import { describe, expect, it } from "vitest";
import { DEFAULT_ORG_ID } from "../src/config.ts";
import {
  fetchJsonEndpoint,
  findMovieInCatalogue,
  inspectHtmlPageSafety,
  parseActiveShows,
  parseListingMovieIds,
  parseMovieDetails,
  parseMovieList,
  resolveVerifiedBdReleaseDate,
  SourceFetchError,
} from "../src/starcineplex.ts";
import liveComingSoon from "./fixtures/live-coming-soon.json";
import liveDoomsdayDetails from "./fixtures/live-doomsday-details.json";
import liveDoomsdayCancelledShows from "./fixtures/live-doomsday-shows-cancelled.json";
import liveDuneShows from "./fixtures/live-dune-advance-shows.json";
import liveHalls from "./fixtures/live-halls.json";
import liveNowShowing from "./fixtures/live-now-showing.json";
import liveVenues from "./fixtures/live-venues.json";
import htmlBookable from "./fixtures/synthetic-html-bookable.html?raw";
import htmlChallenge from "./fixtures/synthetic-html-challenge.html?raw";
import htmlGlobalNav from "./fixtures/synthetic-html-global-nav.html?raw";
import htmlInvalid from "./fixtures/synthetic-invalid-response.html?raw";

const venuesMap = new Map(
  liveVenues.map((v) => [v.id, typeof v.name === "string" ? v.name : v.name.en])
);
const hallsMap = new Map(
  liveHalls.map((h) => [h.id, typeof h.name === "string" ? h.name : h.name.en])
);

describe("Star Cineplex parser & safety checks (live + synthetic fixtures)", () => {
  it("1. identifies Avengers: Doomsday only in Coming Soon from real snapshots", () => {
    const ns = parseMovieList(liveNowShowing, "now-showing");
    const cs = parseMovieList(liveComingSoon, "coming-soon");
    const dd = parseMovieDetails(liveDoomsdayDetails);

    expect(ns).toHaveLength(11);
    expect(findMovieInCatalogue(ns, "avengers-doomsday", "Avengers: Doomsday", dd.id)).toBeNull();
    expect(findMovieInCatalogue(cs, "avengers-doomsday", "Avengers: Doomsday", dd.id)?.slug).toBe(
      "avengers-doomsday"
    );
    expect(dd.isNowShowing).toBe(false);
    expect(dd.isUpcoming).toBe(true);
    // Crucial real-data check: bdReleaseMode="coming-soon" suppresses placeholder localReleaseDate
    expect(resolveVerifiedBdReleaseDate(dd)).toBeNull();
  });

  it("2. distinguishes Selling, Published, Scheduled, SoldOut, CounterOnly, and Cancelled strictly", () => {
    const movieId = liveDoomsdayDetails.id;
    const venueId = liveVenues[0]!.id;
    const rawShows = [
      { id: "s-selling", movieId, venueId, date: "2026-12-18", time: "14:00", format: "3D", status: "Selling", totalSeats: 100, availableSeats: 50, effectiveSalesChannel: "Both" },
      { id: "s-published", movieId, venueId, date: "2026-12-18", time: "16:00", format: "3D", status: "Published", totalSeats: 100, availableSeats: 100, effectiveSalesChannel: "Both" },
      { id: "s-scheduled", movieId, venueId, date: "2026-12-18", time: "18:00", format: "3D", status: "Scheduled", totalSeats: 100, availableSeats: 100, effectiveSalesChannel: "Both" },
      { id: "s-soldout", movieId, venueId, date: "2026-12-18", time: "20:00", format: "3D", status: "SoldOut", totalSeats: 100, availableSeats: 0, effectiveSalesChannel: "Both" },
      { id: "s-zero-seats", movieId, venueId, date: "2026-12-18", time: "21:00", format: "3D", status: "Selling", totalSeats: 100, availableSeats: 0, effectiveSalesChannel: "Both" },
      { id: "s-counter-only", movieId, venueId, date: "2026-12-18", time: "22:00", format: "3D", status: "Selling", totalSeats: 100, availableSeats: 40, effectiveSalesChannel: "CounterOnly" },
      { id: "s-cancelled", movieId, venueId, date: "2026-12-18", time: "23:00", format: "3D", status: "Cancelled", totalSeats: 100, availableSeats: 100, effectiveSalesChannel: "Both" },
      { id: "s-past", movieId, venueId, date: "2026-12-15", time: "14:00", format: "3D", status: "Selling", totalSeats: 100, availableSeats: 50, effectiveSalesChannel: "Both" },
    ];

    const parsed = parseActiveShows(rawShows, movieId, venuesMap, hallsMap, "2026-12-16", DEFAULT_ORG_ID);
    const byId = new Map(parsed.map((s) => [s.id, s]));

    expect(byId.get("s-selling")?.bookableOnline).toBe(true);
    expect(byId.get("s-published")?.bookableOnline).toBe(false);
    expect(byId.get("s-scheduled")?.bookableOnline).toBe(false);
    expect(byId.get("s-soldout")?.bookableOnline).toBe(false);
    expect(byId.get("s-zero-seats")?.bookableOnline).toBe(false);
    expect(byId.get("s-counter-only")?.bookableOnline).toBe(false);
    expect(byId.has("s-cancelled")).toBe(false);
    expect(byId.has("s-past")).toBe(false);
  });

  it("matches alternate suffixed Doomsday records without matching Avengers Endgame Encore", () => {
    const endgame = findMovieInCatalogue(liveNowShowing, "avengers-doomsday", "Avengers: Doomsday");
    expect(endgame).toBeNull();

    const syntheticCatalog = [
      ...liveNowShowing,
      {
        ...liveDoomsdayDetails,
        id: "alt-doomsday-3d-id",
        slug: "avengers-doomsday-3d",
        title: { en: "Avengers Doomsday (3D)" },
        isNowShowing: true,
        isUpcoming: false,
      },
    ];
    const matched = findMovieInCatalogue(syntheticCatalog, "avengers-doomsday", "Avengers: Doomsday");
    expect(matched?.id).toBe("alt-doomsday-3d-id");
  });

  it("ignores historical Cancelled test shows on Doomsday (real live snapshot)", () => {
    const active = parseActiveShows(
      liveDoomsdayCancelledShows,
      liveDoomsdayDetails.id,
      venuesMap,
      hallsMap,
      "2026-12-16",
      DEFAULT_ORG_ID
    );
    expect(active).toHaveLength(0);
  });

  it("parses real live Dune: Part Three advance booking shows accurately", () => {
    const dune = findMovieInCatalogue(liveNowShowing, "dune-part-three", "Dune: Part Three");
    expect(dune).not.toBeNull();
    expect(resolveVerifiedBdReleaseDate(dune!)).toBe("2026-12-17");

    const active = parseActiveShows(
      liveDuneShows,
      dune!.id,
      venuesMap,
      hallsMap,
      "2026-12-16",
      DEFAULT_ORG_ID
    );
    expect(active.length).toBeGreaterThan(0);
    expect(active[0]!.bookableOnline).toBe(true);
    expect(active[0]!.bookingUrl).toBe(`https://starcineplex.com/shows/${active[0]!.id}/seats`);
    expect(active[0]!.branchName).not.toMatch(/^Branch /);
  });

  it("4 & 5. ignores movie title in hidden preloaded script and global BUY TICKETS nav button", () => {
    const check = inspectHtmlPageSafety(htmlGlobalNav, "avengers-doomsday");
    expect(check.isValidHtml).toBe(true);
    expect(check.isBlocked).toBe(false);
    expect(check.hasVisibleMovieCardLink).toBe(false);
    expect(check.hasMovieSpecificBookingControl).toBe(false);
  });

  it("6. detects movie-specific booking control in main content", () => {
    const check = inspectHtmlPageSafety(htmlBookable, "avengers-doomsday");
    expect(check.isValidHtml).toBe(true);
    expect(check.hasVisibleMovieCardLink).toBe(true);
    expect(check.hasMovieSpecificBookingControl).toBe(true);
  });

  it("14. handles HTTP 429 and extracts Retry-After", async () => {
    const fakeFetch = async () =>
      new Response("Too Many Requests", {
        status: 429,
        headers: { "Retry-After": "90" },
      });

    await expect(fetchJsonEndpoint("https://example.test/api", "test", fakeFetch)).rejects.toMatchObject({
      kind: "RATE_LIMITED",
      httpStatus: 429,
      retryAfterSeconds: 90,
    });
  });

  it("15. detects HTTP 403 and CAPTCHA challenge pages as BLOCKED", async () => {
    const fake403 = async () => new Response("Forbidden", { status: 403 });
    await expect(fetchJsonEndpoint("https://example.test/api", "test", fake403)).rejects.toMatchObject({
      kind: "BLOCKED",
      httpStatus: 403,
    });

    const fakeCaptcha200 = async () =>
      new Response(htmlChallenge, {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    await expect(
      fetchJsonEndpoint("https://example.test/api", "test", fakeCaptcha200)
    ).rejects.toMatchObject({
      kind: "BLOCKED",
    });
  });

  it("16. rejects invalid HTML and invalid/empty JSON responses", async () => {
    expect(inspectHtmlPageSafety(htmlInvalid, "avengers-doomsday").isValidHtml).toBe(false);

    const fakeInvalidJson = async () =>
      new Response("<html>oops</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    await expect(
      fetchJsonEndpoint("https://example.test/api", "test", fakeInvalidJson)
    ).rejects.toMatchObject({
      kind: "INVALID_RESPONSE",
    });

    const fakeEmpty = async () => new Response("", { status: 200 });
    await expect(fetchJsonEndpoint("https://example.test/api", "test", fakeEmpty)).rejects.toMatchObject({
      kind: "INVALID_RESPONSE",
    });
  });

  it("17. detects API schema changes cleanly", () => {
    expect(() => parseListingMovieIds({ unexpected: true })).toThrowError(SourceFetchError);
    expect(() => parseMovieList({ notAnArray: true }, "now-showing")).toThrowError(SourceFetchError);
    expect(() => parseMovieDetails({ id: 123 })).toThrowError(SourceFetchError);
  });

  it("18. classifies network timeouts distinctly", async () => {
    const timeoutFetch = async () => {
      const err = new Error("The operation timed out");
      err.name = "TimeoutError";
      throw err;
    };
    await expect(
      fetchJsonEndpoint("https://example.test/api", "test", timeoutFetch)
    ).rejects.toMatchObject({
      kind: "TIMEOUT",
    });
  });
});
