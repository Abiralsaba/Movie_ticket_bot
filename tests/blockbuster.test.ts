import { describe, expect, it } from "vitest";
import {
  parseBlockbusterHomepageNowShowing,
  parseBlockbusterScheduleHtml,
} from "../src/blockbuster.ts";
import { renderEventNotification } from "../src/telegram.ts";
import liveSched17 from "./fixtures/live-blockbuster-sched17.html?raw";
import liveSched18 from "./fixtures/live-blockbuster-sched18.html?raw";

const SYNTHETIC_DOOMSDAY_SCHED = `
<!DOCTYPE html>
<html>
<body>
  <div class="show-grid show-grid-movie">
    <div class="show show-media">
      <div class="show-info">
        <a class="show-title" href="/Movies/Details/00999">Avengers: Doomsday</a>
        <div class="sch-meta">3D &#xB7; Action, Sci-Fi</div>
        <div class="th-row">
          <div class="th">&#x2605; CLUB ROYALE</div>
          <div class="times">
            <span class="time rl closed" title="Booking closed">11:30 am</span>
            <a class="time rl" href="/Booking/Classic/00999">6:50 pm</a>
          </div>
        </div>
        <div class="th-row">
          <div class="th">&#x25C6; EXPOSURE</div>
          <div class="times">
            <a class="time" href="/Booking/Classic/00999">2:30 pm</a>
            <a class="time" href="/Booking/Classic/00999">8:40 pm</a>
          </div>
        </div>
      </div>
    </div>
  </div>
</body>
</html>
`;

describe("Blockbuster Cinemas parser and alerts", () => {
  it("ignores Avengers Endgame Encore on real Dec 17 and Dec 18 schedule snapshots", () => {
    const r17 = parseBlockbusterScheduleHtml(liveSched17, "2026-12-17", "Avengers: Doomsday");
    expect(r17.totalMoviesOnPage).toBeGreaterThan(5);
    expect(r17.matchedMovieId).toBeNull();
    expect(r17.showtimes).toHaveLength(0);

    const r18 = parseBlockbusterScheduleHtml(liveSched18, "2026-12-18", "Avengers: Doomsday");
    expect(r18.totalMoviesOnPage).toBeGreaterThan(0);
    expect(r18.matchedMovieId).toBeNull();
    expect(r18.showtimes).toHaveLength(0);
  });

  it("extracts bookable halls and times while skipping closed spans", () => {
    const parsed = parseBlockbusterScheduleHtml(
      SYNTHETIC_DOOMSDAY_SCHED,
      "2026-12-18",
      "Avengers: Doomsday"
    );
    expect(parsed.matchedMovieId).toBe("00999");
    expect(parsed.formats).toEqual(["3D"]);
    expect(parsed.showtimes).toHaveLength(3);
    expect(parsed.showtimes.map((s) => `${s.hallName}:${s.time}`)).toEqual([
      "CLUB ROYALE:6:50 pm",
      "EXPOSURE:2:30 pm",
      "EXPOSURE:8:40 pm",
    ]);
    expect(parsed.showtimes[0]?.bookingUrl).toBe("https://blockbusterbd.com/Booking/Classic/00999");
    expect(parsed.showtimes[0]?.bookableOnline).toBe(true);
  });

  it("detects Doomsday on homepage Now Showing without false matching Endgame", () => {
    const miss = parseBlockbusterHomepageNowShowing(
      `<html><body><a href="/Movies/Details/00922">Avengers End game encore</a></body></html>`,
      "Avengers: Doomsday"
    );
    expect(miss.foundInNowShowing).toBe(false);

    const hit = parseBlockbusterHomepageNowShowing(
      `<html><body><a href="/Movies/Details/00999">Avengers: Doomsday</a><a href="/Booking/Classic/00999">Buy tickets</a></body></html>`,
      "Avengers: Doomsday"
    );
    expect(hit.foundInNowShowing).toBe(true);
    expect(hit.movieId).toBe("00999");
    expect(hit.bookingUrl).toBe("https://blockbusterbd.com/Booking/Classic/00999");
  });

  it("renders Blockbuster Cinemas alerts with official blockbusterbd.com links", () => {
    const rendered = renderEventNotification({
      fingerprint: "bb-fp-1",
      movieSlug: "blockbuster:avengers-doomsday",
      eventType: "BOOKING_AVAILABLE",
      summary: "Blockbuster tickets live",
      payload: {
        title: "Avengers: Doomsday (Blockbuster Cinemas)",
        bookingStatusLabel: "Booking Available",
        showCount: 3,
        featuredShow: {
          id: "bb:00999:2026-12-18:club-royale:6:50pm",
          date: "2026-12-18",
          time: "6:50 pm",
          branchId: "blockbuster-jfp",
          branchName: "Blockbuster Cinemas, Jamuna Future Park",
          hallId: "club-royale",
          hallName: "CLUB ROYALE",
          format: "3D",
          language: "en",
          status: "Selling",
          availableSeats: 1,
          totalSeats: 0,
          bookableOnline: true,
          bookingUrl: "https://blockbusterbd.com/Booking/Classic/00999",
        },
        sourceUrl: "https://blockbusterbd.com/Movies/Details/00999",
      },
      detectedAt: "2026-12-17T07:00:00Z",
    });

    expect(rendered.text).toContain("BLOCKBUSTER CINEMAS");
    expect(rendered.text).toContain("CLUB ROYALE");
    expect(rendered.text).toContain("https://blockbusterbd.com/Booking/Classic/00999");
    expect(rendered.buttons.map((b) => b.text)).toContain("Blockbuster Home");
  });
});
