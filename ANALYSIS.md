# Star Cineplex Website Investigation (`ANALYSIS.md`)

**Investigation Date:** December 16, 2026 (`Asia/Dhaka`, UTC+6)
**Target Website:** `https://starcineplex.com/`
**Target Movie:** `Avengers: Doomsday` (slug: `avengers-doomsday`)

---

## 1. Verified Website Architecture

Live HTTP inspection of `starcineplex.com` and its Next.js client bundles confirmed:

- **Frontend Framework:** Next.js App Router (Turbopack) behind Cloudflare (`server: cloudflare`, `cf-cache-status: DYNAMIC`).
- **Rendering Model:** **Client-side rendered (SPA hydration)** for movie catalogues and showtimes.
  - `GET https://starcineplex.com/movies?status=now-showing` (51,947 bytes) and `GET https://starcineplex.com/movies?status=coming-soon` (51,947 bytes) return a client shell (`MoviesPageClient`) showing `"Currently filtered 0 films"` in SSR HTML — zero movie titles or slugs exist in the raw HTML.
  - `GET https://starcineplex.com/showtimes` (46,938 bytes) returns a client shell (`ShowtimesPageClient`) with zero showtime records in SSR HTML.
  - `GET https://starcineplex.com/movies/avengers-doomsday` (55,811 bytes) returns SEO `<meta>` tags and TMDB credits (`initialCredits` in RSC `__next_f` payload), while live release status, Bangladesh release date, formats, and showtimes are fetched client-side.
- **Ticketing Backend (Verified):** Star Cineplex's storefront is powered by the **Kichole** ticketing API gateway at `https://api.kichole.com`.
- **Verified Tenant Identifier:** Star Cineplex's `orgId` (embedded in `starcineplex.com` HTML):
  `0ab00001-0000-0000-0000-000000000001`
- **Verified Target Movie UUID:** `644a3bb9-0dca-4b45-87b4-f86c90936dc5` (`avengers-doomsday`, TMDB ID `1003596`).

---

## 2. Observed Public Endpoints

All endpoints below are public `GET` JSON endpoints called directly by the Star Cineplex browser frontend without authentication, session cookies, CAPTCHA, or Turnstile challenges:

| Purpose | Method & URL | Observed Status | Observed Size | Content-Type |
| :--- | :--- | :--- | :--- | :--- |
| **Fast Listing IDs (Now Showing & Coming Soon)** | `GET https://api.kichole.com/inventory/api/shows/listing-movie-ids?orgId=0ab00001-0000-0000-0000-000000000001` | `200 OK` | ~518 bytes | `application/json; charset=utf-8` |
| **Now Showing Catalogue** | `GET https://api.kichole.com/catalog/api/movies?orgId=0ab00001-0000-0000-0000-000000000001&listing=on-sale` | `200 OK` | ~26.9 KB (11 movies) | `application/json; charset=utf-8` |
| **Coming Soon Catalogue** | `GET https://api.kichole.com/catalog/api/movies?orgId=0ab00001-0000-0000-0000-000000000001&listing=coming-soon` | `200 OK` | ~11.5 KB (6 movies) | `application/json; charset=utf-8` |
| **Movie Details (`avengers-doomsday`)** | `GET https://api.kichole.com/catalog/api/movies/avengers-doomsday` | `200 OK` | ~5.9 KB | `application/json; charset=utf-8` |
| **Movie Showtimes / Inventory** | `GET https://api.kichole.com/inventory/api/shows?orgId=0ab00001-0000-0000-0000-000000000001&movieId=644a3bb9-0dca-4b45-87b4-f86c90936dc5` | `200 OK` | ~3.4 KB | `application/json; charset=utf-8` |
| **Branches (Venues)** | `GET https://api.kichole.com/catalog/api/venues` | `200 OK` | ~6.7 KB (9 active branches) | `application/json; charset=utf-8` |
| **Halls** | `GET https://api.kichole.com/catalog/api/halls` | `200 OK` | ~12.2 KB (27 halls) | `application/json; charset=utf-8` |

### Cache & Conditional Request Headers Observed
- `starcineplex.com` HTML pages: `cache-control: private, no-cache, no-store, max-age=0, must-revalidate`, `cf-cache-status: DYNAMIC`, no `ETag`, no `Last-Modified`.
- `api.kichole.com` catalog & inventory endpoints: no `ETag`, no `Last-Modified`; `listing-movie-ids` returns `cache-control: no-store, no-cache, must-revalidate`. Responses are live and uncached, meaning changes become visible immediately without cache-busting query strings.

### Robots & Access Policy Review
- `https://starcineplex.com/robots.txt`:
  - `User-agent: *` → `Allow: /`, `Disallow: /api/`, `/checkout`, `/payment/`, `/confirmation/`, `/shows/`, `/tickets`, `/profile`, `/login`, `/pay-back/`, `/e/`, `/t/`.
  - Blocks AI training crawlers (`GPTBot`, `ClaudeBot`, `CCBot`, etc.).
- `https://api.kichole.com/robots.txt`: HTTP `404` (no robots file on API host).
- **Operational policy:** Cineplex Sentinel only performs lightweight read-only `GET` requests for public movie catalog and showtime listings, never touches checkout/seat-locking endpoints, never solves or bypasses CAPTCHA/Turnstile, sends an honest `User-Agent`, and halts polling upon HTTP `403`, CAPTCHA, or block responses.

---

## 3. Verified Response Structures & Live Comparison

### A. `Avengers: Doomsday` (Coming Soon — Observed Dec 16, 2026)
From `GET /catalog/api/movies/avengers-doomsday`:
```json
{
  "id": "644a3bb9-0dca-4b45-87b4-f86c90936dc5",
  "title": { "en": "Avengers: Doomsday", "bn": "Avengers: Doomsday" },
  "slug": "avengers-doomsday",
  "duration": 149,
  "releaseDate": "2026-12-18",
  "localReleaseDate": "2026-12-18",
  "bdReleaseMode": "coming-soon",
  "releaseClassification": "ComingSoon",
  "language": "en",
  "genres": ["action"],
  "certificate": "U",
  "isNowShowing": false,
  "isUpcoming": true,
  "formats": ["2D", "3D"],
  "approvalStatus": "Approved",
  "tmdbId": 1003596
}
```

### B. `Dune: Part Three` (Advance Booking / Now Showing — Observed Dec 16, 2026)
From `GET /catalog/api/movies?orgId=...&listing=on-sale`:
```json
{
  "id": "ca2a0022-5a8f-404c-af68-1e7e0fa601c0",
  "title": { "en": "Dune: Part Three", "bn": "ডিউন ৩" },
  "slug": "dune-part-three",
  "releaseDate": "2026-12-18",
  "localReleaseDate": "2026-12-17",
  "bdReleaseMode": "date",
  "releaseClassification": "ComingSoon",
  "isNowShowing": true,
  "isUpcoming": false
}
```
And `GET /inventory/api/shows?orgId=...&movieId=ca2a0022-5a8f-404c-af68-1e7e0fa601c0` returned **53 shows**, each with:
```json
{
  "id": "616c3b00-4f80-4af5-b881-3bb238d4ce30",
  "movieId": "ca2a0022-5a8f-404c-af68-1e7e0fa601c0",
  "venueId": "c4671ef9-2d06-4d4a-b0aa-d7754aad7e4c",
  "hallId": "55de79d1-018f-5c8e-b819-38bb9efac677",
  "date": "2026-12-17",
  "time": "10:50",
  "language": "en",
  "format": "2D",
  "status": "Selling",
  "totalSeats": 183,
  "availableSeats": 134,
  "effectiveSalesChannel": "Both",
  "priceRange": { "minPaisa": 35000, "maxPaisa": 35000 }
}
```

### C. Verified Official URLs
- Movie details page: `https://starcineplex.com/movies/avengers-doomsday`
- Showtimes page: `https://starcineplex.com/showtimes`
- Show-specific booking URL (verified from `starcineplex.com` frontend `ownDomainFlow` router):
  `https://starcineplex.com/shows/{showId}/seats`

---

## 4. Verified Movie Status Detection Logic

Directly verified from Star Cineplex's live frontend JS (`1c97slki41w0o.js` and `26hk2r8ksffi3.js`):

1. **Catalogue Membership (Monitor A & Monitor C):**
   - `onSaleMovieIds` (from `/inventory/api/shows/listing-movie-ids`) and `GET /catalog/api/movies?listing=on-sale` define **Now Showing / On Sale**. Match strictly by normalized `slug === "avengers-doomsday"` or `id === "644a3bb9-0dca-4b45-87b4-f86c90936dc5"`.
   - `GET /catalog/api/movies?listing=coming-soon` defines **Coming Soon**. Disappearance from Coming Soon triggers an immediate verification against Now Showing, movie details, and showtimes — it never emits a release alert on its own.
2. **Release Status Badge (Monitor B):**
   - Frontend rule: `movie.isUpcoming && !movie.isNowShowing` → `"Coming Soon"`, otherwise `"Now Showing"`.
3. **Bangladesh Release Date (Monitor B):**
   - Frontend rule: `bdReleaseMode === "coming-soon"` renders `"Coming soon"` **even when `localReleaseDate` contains a placeholder date (`"2026-12-18"`)**.
   - Only when `bdReleaseMode === "date"` (or `bdReleaseMode === null` with a concrete `localReleaseDate` and active release) is a specific Bangladesh release date officially announced.
4. **Showtimes & Advance Booking (Monitor D):**
   - Frontend active-show filter (module `35684`): only shows whose `status` is `"Selling"`, `"Published"`, or `"Scheduled"` (case-insensitive) are active.
   - Additionally filter to shows with `date >= today (Asia/Dhaka)` so past or `"Cancelled"` records never trigger alerts.
   - **Bookable online:** `status === "Selling"` AND `availableSeats > 0` AND `effectiveSalesChannel !== "CounterOnly"`.
   - **Advance Booking:** Active `Selling` shows exist while `releaseClassification === "ComingSoon"` OR before `localReleaseDate` / `releaseDate` (exact pattern verified live on `dune-part-three`!).
   - **Sold Out:** Active `Selling` shows exist for the movie, but all have `availableSeats === 0` (or `status === "SoldOut"`).

---

## 5. False-Positive Conditions Identified & Prevented

1. **CRITICAL LIVE FINDING — Cancelled Test Shows on Doomsday:**
   `GET /inventory/api/shows?orgId=...&movieId=644a3bb9-0dca-4b45-87b4-f86c90936dc5` currently returns **3 historical shows dated `2026-10-16` with `status: "Cancelled"`**. Treating `shows.length > 0` as showtimes available would cause an immediate false positive. Filtering strictly by active status (`Selling`/`Published`/`Scheduled`) and `date >= today` eliminates this completely.
2. **Placeholder `localReleaseDate` while `bdReleaseMode === "coming-soon"`:**
   `avengers-doomsday` currently returns `localReleaseDate: "2026-12-18"` alongside `bdReleaseMode: "coming-soon"`. Checking `bdReleaseMode === "date"` prevents falsely claiming a Bangladesh release date was announced.
3. **Global Navigation "BUY TICKETS" Button:**
   `starcineplex.com` HTML always includes a global `BUY TICKETS` link in `<header>`. Because our primary monitoring uses structured API fields tied strictly to `avengers-doomsday` (`slug`/`id`), global navigation markup can never trigger false positives.
4. **HTML Preloaded / Hydration Data:**
   Searching raw HTML for `"Doomsday"` would match `<title>`, `<meta>`, or preloaded `initialCredits` even while the film is Coming Soon. We never do naive substring matching on HTML.
5. **Cloudflare/WAF Block Pages Returning 200 or 403:**
   Responses are validated for `application/json` content-type, schema shape (array/object with expected fields), and checked for HTML/CAPTCHA/Turnstile challenge markers (`cf-challenge`, `Just a moment`, `g-recaptcha`, `turnstile`).

---

## 6. Recommended Production Monitoring Strategy

Using a tiered Durable Object Alarm schedule (default base tick: **30 seconds**):

- **Every 30 seconds (Tier 1 — Lightweight ~518 B + ~5.9 KB + ~3.4 KB):**
  - Fetch `GET /inventory/api/shows/listing-movie-ids` (~518 bytes) to detect instant movement into `onSaleMovieIds` (Monitor A).
  - Fetch `GET /catalog/api/movies/avengers-doomsday` (~5.9 KB) to detect `isNowShowing`, `bdReleaseMode`, `localReleaseDate`, `formats` changes (Monitor B).
  - Fetch `GET /inventory/api/shows?orgId=...&movieId=<id>` (~3.4 KB) to detect active `Selling`/`Published`/`Scheduled` showtimes and advance booking (Monitor D).
- **Every 120 seconds (Tier 2 — Catalogue cross-check):**
  - Fetch `GET /catalog/api/movies?orgId=...&listing=on-sale` (Now Showing full verification) and `listing=coming-soon` (Monitor C).
  - If the movie disappears from `coming-soon` OR appears in `onSaleMovieIds`, immediately run full verification (Now Showing + movie details + shows + venue/hall lookup).
- **Venues & Halls cache:**
  - Fetched lazily (only when active showtimes exist, or refreshed every 6 hours) so branch/hall names are resolved cleanly without extra per-cycle HTTP calls.

**Total bandwidth per normal 30-second cycle:** ~10 KB (3 small JSON requests, zero HTML/CSS/JS/images).

---

## 7. Cloudflare Connectivity Test Results

Executed inside the Cloudflare Workers runtime (`wrangler dev` / `workerd`) via `POST /api/connectivity-test` on **2026-12-16T10:57:12Z**:

| Endpoint | HTTP | Content-Type | Size | Time | Cache Headers | JS Required | Blocked | Verified |
| :--- | :---: | :--- | :---: | :---: | :--- | :---: | :---: | :---: |
| `html-now-showing` | `200` | `text/html; charset=utf-8` | 51,423 B | 149 ms | `private, no-cache, no-store` (`DYNAMIC`) | Yes | No | Valid SPA shell |
| `html-movie-details` | `200` | `text/html; charset=utf-8` | 55,288 B | 86 ms | `private, no-cache, no-store` (`DYNAMIC`) | Yes | No | Valid SPA shell |
| `api-listing-ids` | `200` | `application/json; charset=utf-8` | 511 B | 125 ms | `no-store, no-cache, must-revalidate` | **No** | No | `onSale=11, comingSoon=1` |
| `api-now-showing` | `200` | `application/json; charset=utf-8` | 21,555 B | 40 ms | none | **No** | No | 11 Now Showing movies |
| `api-movie-details` | `200` | `application/json; charset=utf-8` | 5,883 B | 85 ms | none | **No** | No | `avengers-doomsday` (`isNowShowing=false`, `bdReleaseMode=coming-soon`) |

**Conclusion:** Direct Cloudflare Workers `fetch()` connectivity to Star Cineplex's public Kichole API succeeds cleanly in ~40–125 ms per endpoint with zero CAPTCHA, zero bot challenges, and zero headless browser requirement.

---

## 8. Known Limitations & Assumptions

- **Verified:** All endpoints, response fields, `orgId`, `movieId`, active show statuses, and `bdReleaseMode` behavior were verified against live `starcineplex.com` and `api.kichole.com` on 2026-12-16.
- **Assumption / Risk:** Star Cineplex could update its Kichole API schema, change `orgId`, introduce `X-KC-Read` token enforcement, or enable Cloudflare WAF challenges on `api.kichole.com`. Cineplex Sentinel detects schema mismatches, HTTP 401/403/429, and challenge pages explicitly, suspends polling on access blocks without bypassing them, and alerts the operator on Telegram.
- **Best-effort Scheduling:** Cloudflare Durable Object Alarms are best-effort and cannot guarantee exact hard real-time 30.000-second cadence under platform load or restarts.
