/**
 * Connectivity verification script against a running Cineplex Sentinel Worker
 * (local `wrangler dev` or deployed production Worker).
 *
 * Usage:
 *   WORKER_URL=http://127.0.0.1:8787 ADMIN_API_TOKEN=your-secret npm run test:connectivity
 */

const WORKER_URL = (process.env.WORKER_URL ?? "http://127.0.0.1:8787").replace(/\/+$/, "");
const ADMIN_TOKEN = process.env.ADMIN_API_TOKEN ?? "";

async function main() {
  console.log(`Testing Worker connectivity at ${WORKER_URL} ...`);

  const healthRes = await fetch(`${WORKER_URL}/health`);
  console.log("GET /health ->", healthRes.status, await healthRes.text());

  const headers: Record<string, string> = {};
  if (ADMIN_TOKEN) headers["Authorization"] = `Bearer ${ADMIN_TOKEN}`;

  const probeRes = await fetch(`${WORKER_URL}/api/connectivity-test`, {
    method: "POST",
    headers,
  });
  const body = await probeRes.text();
  console.log("POST /api/connectivity-test ->", probeRes.status);
  try {
    console.log(JSON.stringify(JSON.parse(body), null, 2));
  } catch {
    console.log(body);
  }
  if (!probeRes.ok) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
