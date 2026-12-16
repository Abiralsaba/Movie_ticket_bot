/**
 * Live website & API inspection utility for Star Cineplex Bangladesh.
 * Usage: npm run investigate
 */

const ORG_ID = "0ab00001-0000-0000-0000-000000000001";
const SLUG = "avengers-doomsday";
const UA = "CineplexSentinel/1.0 (+https://starcineplex.com/ monitoring)";

async function probe(label: string, url: string) {
  const start = Date.now();
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "application/json,text/html,*/*" },
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  const ms = Date.now() - start;
  console.log(`\n[${label}] ${url}`);
  console.log(`  Status: ${res.status} | Time: ${ms}ms | Size: ${text.length} bytes`);
  console.log(`  Content-Type: ${res.headers.get("content-type") ?? "none"}`);
  console.log(`  Cache-Control: ${res.headers.get("cache-control") ?? "none"}`);
  console.log(`  ETag: ${res.headers.get("etag") ?? "none"} | CF-Cache: ${res.headers.get("cf-cache-status") ?? "none"}`);
  return { status: res.status, text, ms };
}

async function main() {
  await probe("HTML Now Showing", "https://starcineplex.com/movies?status=now-showing");
  await probe("HTML Doomsday", `https://starcineplex.com/movies/${SLUG}`);
  const ids = await probe(
    "API Listing IDs",
    `https://api.kichole.com/inventory/api/shows/listing-movie-ids?orgId=${ORG_ID}`
  );
  const movie = await probe(
    "API Movie Details",
    `https://api.kichole.com/catalog/api/movies/${SLUG}`
  );
  const nowShowing = await probe(
    "API Now Showing",
    `https://api.kichole.com/catalog/api/movies?orgId=${ORG_ID}&listing=on-sale`
  );
  const comingSoon = await probe(
    "API Coming Soon",
    `https://api.kichole.com/catalog/api/movies?orgId=${ORG_ID}&listing=coming-soon`
  );

  try {
    const parsedMovie = JSON.parse(movie.text) as {
      id: string;
      slug: string;
      isNowShowing: boolean;
      isUpcoming: boolean;
      bdReleaseMode: string | null;
      localReleaseDate: string | null;
      releaseClassification: string;
      formats: string[];
    };
    console.log("\n--- Parsed Target Movie Summary ---");
    console.log({
      id: parsedMovie.id,
      slug: parsedMovie.slug,
      isNowShowing: parsedMovie.isNowShowing,
      isUpcoming: parsedMovie.isUpcoming,
      bdReleaseMode: parsedMovie.bdReleaseMode,
      localReleaseDate: parsedMovie.localReleaseDate,
      releaseClassification: parsedMovie.releaseClassification,
      formats: parsedMovie.formats,
    });

    const shows = await probe(
      "API Movie Shows",
      `https://api.kichole.com/inventory/api/shows?orgId=${ORG_ID}&movieId=${parsedMovie.id}`
    );
    const parsedShows = JSON.parse(shows.text) as Array<{ id: string; date: string; time: string; status: string }>;
    console.log(
      "  Show statuses:",
      parsedShows.map((s) => `${s.date} ${s.time} (${s.status})`)
    );
    console.log("  Now Showing count:", JSON.parse(nowShowing.text).length);
    console.log("  Coming Soon count:", JSON.parse(comingSoon.text).length);
    console.log("  Listing IDs:", JSON.parse(ids.text));
  } catch (err) {
    console.error("Failed parsing JSON:", err);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
