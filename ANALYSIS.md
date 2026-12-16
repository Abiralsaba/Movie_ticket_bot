# Star Cineplex Site Notes

Checked: Dec 16, 2026 (`Asia/Dhaka`)
Target: `https://starcineplex.com/` (`avengers-doomsday`)

## How the site loads data

`starcineplex.com` is a Next.js App Router app behind Cloudflare. The SSR HTML for `/movies` and `/showtimes` is a client shell (`0 films` in raw HTML). Live catalog and showtime data comes from Star Cineplex's Kichole API at `https://api.kichole.com` (`orgId=0ab00001-0000-0000-0000-000000000001`).

Target movie ID: `644a3bb9-0dca-4b45-87b4-f86c90936dc5` (`avengers-doomsday`).

## Public GET endpoints

- `GET https://api.kichole.com/inventory/api/shows/listing-movie-ids?orgId=0ab00001-0000-0000-0000-000000000001` (~511 B)
- `GET https://api.kichole.com/catalog/api/movies?orgId=0ab00001-0000-0000-0000-000000000001&listing=on-sale` (~21.5 KB)
- `GET https://api.kichole.com/catalog/api/movies?orgId=0ab00001-0000-0000-0000-000000000001&listing=coming-soon` (~11.5 KB)
- `GET https://api.kichole.com/catalog/api/movies/avengers-doomsday` (~5.9 KB)
- `GET https://api.kichole.com/inventory/api/shows?orgId=0ab00001-0000-0000-0000-000000000001&movieId=644a3bb9-0dca-4b45-87b4-f86c90936dc5` (~3.4 KB)
- `GET https://api.kichole.com/catalog/api/venues` (~6.7 KB, 9 branches)
- `GET https://api.kichole.com/catalog/api/halls` (~12.2 KB, 27 halls)

Booking URL format: `https://starcineplex.com/shows/{showId}/seats`
Centrepoint, Uttara branch page: `https://starcineplex.com/branches/centrepoint-uttara`

## Edge cases found during live inspection

1. `inventory/api/shows` for `avengers-doomsday` returns 3 old `Cancelled` shows dated `2026-10-16`. Shows must be filtered by active status (`Selling`, `Published`, `Scheduled`, `SoldOut`) and `date >= today` (`Asia/Dhaka`).
2. `avengers-doomsday` has `localReleaseDate: "2026-12-18"` while `bdReleaseMode` is `"coming-soon"`. Bangladesh release dates are only live when `bdReleaseMode === "date"`.
3. `Published` and `Scheduled` shows are not bookable yet. Tickets are only bookable when `status === "Selling"`, `availableSeats > 0`, and `effectiveSalesChannel !== "CounterOnly"`.
4. `Avengers Endgame: Encore` is in Now Showing, so title/slug matching must require both `avengers` and `doomsday`.

## Worker connectivity check

Tested from Cloudflare Workers (`wrangler dev` and production edge): all API endpoints return HTTP 200 JSON in ~80-300 ms with no auth, cookies, or CAPTCHA.
