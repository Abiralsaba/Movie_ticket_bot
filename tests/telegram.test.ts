import { describe, expect, it } from "vitest";
import {
  isAuthorizedChat,
  renderEventNotification,
  sendTelegramMessage,
  verifyWebhookSecret,
} from "../src/telegram.ts";
import type { DetectedEvent } from "../src/types.ts";

describe("Telegram formatting, auth & delivery handling", () => {
  it("verifies webhook secret and authorized chat ID strictly", () => {
    expect(verifyWebhookSecret("secret-123", "secret-123")).toBe(true);
    expect(verifyWebhookSecret("wrong", "secret-123")).toBe(false);
    expect(verifyWebhookSecret(null, "secret-123")).toBe(false);

    expect(isAuthorizedChat(999999999, "999999999")).toBe(true);
    expect(isAuthorizedChat(111111111, "999999999")).toBe(false);
    expect(isAuthorizedChat(undefined, "999999999")).toBe(false);
  });

  it("renders Notification A (Now Showing) with official URL buttons and TEST prefix in simulation", () => {
    const event: DetectedEvent = {
      fingerprint: "fp-1",
      movieSlug: "avengers-doomsday",
      eventType: "NOW_SHOWING",
      summary: "Now showing",
      payload: {
        title: "Avengers: Doomsday",
        previousStatus: "Coming Soon",
        sourceUrl: "https://starcineplex.com/movies/avengers-doomsday",
      },
      detectedAt: "2026-12-16T10:00:00Z",
    };

    const prod = renderEventNotification(event);
    expect(prod.text).toContain("DOOMSDAY IS NOW SHOWING!");
    expect(prod.text).toContain("https://starcineplex.com/movies/avengers-doomsday");
    expect(prod.text).toContain("https://starcineplex.com/branches/centrepoint-uttara");
    expect(prod.text).not.toMatch(/^<b>TEST<\/b>/);
    expect(prod.buttons.map((b) => b.text)).toEqual([
      "View Movie",
      "Centrepoint, Uttara",
      "View Showtimes",
    ]);

    const sim = renderEventNotification(event, { isTest: true });
    expect(sim.text.startsWith("<b>TEST</b>")).toBe(true);
  });

  it("13. handles Telegram API failure and retry_after cleanly", async () => {
    const rateLimitedFetch = async () =>
      new Response(
        JSON.stringify({
          ok: false,
          description: "Too Many Requests: retry after 42",
          parameters: { retry_after: 42 },
        }),
        { status: 429, headers: { "Content-Type": "application/json" } }
      );

    const res = await sendTelegramMessage("token", "123", "hello", [], rateLimitedFetch);
    expect(res.ok).toBe(false);
    expect(res.retryAfterSeconds).toBe(42);
    expect(res.error).toContain("Too Many Requests");
  });
});
