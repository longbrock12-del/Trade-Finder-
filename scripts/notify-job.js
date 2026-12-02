// Trade Finder - the hourly check (new callouts, phone alerts, trailing stops, exits, Tracking) run on GitHub Actions
// instead of Vercel. The site's scans run in this process and are saved to the database, which the site then shows.
// Run by .github/workflows/notify.yml. Needs KV_REST_API_URL and KV_REST_API_TOKEN (GitHub secrets).
process.env.TF_JOB = "1";
const path = require("path");
const handler = require(path.join(__dirname, "../api/notify.js"));
const res = { statusCode: 200, setHeader() {}, end(b) { console.log(b); const o = JSON.parse(b); process.exit(o.error ? 1 : 0); } };
// The host is used for the alert sender's contact address and for links, as when the site runs it.
handler({ method: "GET", url: "/api/notify", headers: { host: "trade-finder-blond.vercel.app" } }, res);
