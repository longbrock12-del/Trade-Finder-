// Trade Finder - works out the 2-year numbers (stocks and futures) on GitHub Actions instead of Vercel, and saves
// them to the site's database, where the site reads them (api/scan.js ?stats=1 and api/trades.js ?stats=1).
// Run by .github/workflows/stats.yml weekly and on demand. Needs KV_REST_API_URL and KV_REST_API_TOKEN (GitHub secrets).
const path = require("path");
const ST = require(path.join(__dirname, "../api/_store.js"));

// Call a site function the way Vercel does, without a host header, so it does all the work in this process.
const call = (file, url) => new Promise((resolve) => {
  const res = { statusCode: 200, setHeader() {}, end(b) { resolve({ status: res.statusCode, body: JSON.parse(b) }); } };
  require(path.join(__dirname, "../api", file))({ method: "GET", url, headers: {} }, res);
});

(async () => {
  if (!ST.config()) { console.error("Missing KV_REST_API_URL / KV_REST_API_TOKEN secrets."); process.exit(1); }
  // Check the database answers (and is the one the site uses: it holds the site's live record).
  const live = await ST.one("HLEN", "tf:live");
  console.log("database ok, live record has", live, "trades");
  // Clear the saved numbers so they're worked out fresh, then let the site's own code work them out and save them.
  const keys = (await ST.one("KEYS", "tf:cache:stats2y:*")).concat(await ST.one("KEYS", "tf:cache:fut2y:*"));
  if (keys.length) await ST.one("DEL", ...keys);
  const t0 = Date.now();
  const s = await call("scan.js", "/api/scan?stats=1");
  console.log("stocks:", s.status, s.body.scanned, "scanned,", (s.body.failed || []).length, "failed,", s.body.record ? s.body.record.trades + " trades, " + s.body.record.totalR + "R" : "no record", "-", Math.round((Date.now() - t0) / 1000) + "s");
  const t1 = Date.now();
  const f = await call("trades.js", "/api/trades?stats=1");
  console.log("futures:", f.status, (f.body.markets || []).map((m) => m.sym + " " + (m.record ? m.record.trades + "/" + m.record.totalR + "R" : m.error)).join(", "), "-", Math.round((Date.now() - t1) / 1000) + "s");
  const saved = (await ST.one("KEYS", "tf:cache:stats2y:*")).concat(await ST.one("KEYS", "tf:cache:fut2y:*"));
  console.log("saved:", saved.join(", "));
  if (!saved.length || s.status !== 200 || f.status !== 200) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
