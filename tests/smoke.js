// The page and feature tests below were built on the old line drawing (any wick under a line redraws it); the
// fixtures' watch lines depend on it. The live rule (a small wick dip leaves the line alone) has its own checks.
process.env.TF_WICK = "0";
// Trade Finder - smoke test. Run before pushing:  node tests/smoke.js
// Uses saved Yahoo data in tests/fixtures, so no live prices are fetched:
//   yahoo_<X>.json        6 months of hourly bars to Nov 9 2026 (gold, crude, Dow, platinum futures; AAPL; AMZN to Nov 10;
//                         "TEST" = the Dow cut to stock hours)
//   yahoo_daily_<X>.json  10 years of daily bars for the same markets (TEST uses the Dow's)
//   cboe_AAPL.json        a Cboe AAPL options chain, trimmed to 120 days and strikes within 20%
// Checks the scanner follows the strategy rules, then loads the page in a headless browser.
// Needs Playwright with Chromium (npm i -g playwright && npx playwright install chromium). Exits 1 on failure.
const path = require("path"), fs = require("fs"), { spawn } = require("child_process");
const ROOT = path.join(__dirname, ".."), FX = path.join(__dirname, "fixtures"), PORT = ((p) => (p === 3659 ? 3660 : p))(3000 + Math.floor(Math.random() * 900) + 50); // 3659 is a port browsers refuse
let chromium;
try { ({ chromium } = require("playwright")); } catch (e) { console.error("Playwright is not installed: npm i -g playwright && npx playwright install chromium"); process.exit(2); }

// Most checks below test the line and setup mechanics on specific past trades, so they run without her two
// filters (top-down trend, one attempt per line). The "Her filters" checks run with them on, like the live site.
const TLM = require(path.join(ROOT, "api/_trendlines.js")), scanLive = TLM.scan;
TLM.scan = (h, d, o = {}) => scanLive(h, d, { ...o, rules: { trend: false, once: false, setups: null, ...(o.rules || {}) } });

let failed = 0;
const ok = (cond, what, extra) => { console.log((cond ? "  pass  " : "  FAIL  ") + what + (extra != null && !cond ? "  (" + extra + ")" : "")); if (!cond) failed++; };
const fx = (f) => path.join(FX, f);
const load = (f) => JSON.parse(fs.readFileSync(fx(f)));
const NOW = 1794264531;
const AMZN_NOW = 1794340000;
let lookBody = null; // AAPL looked up, for the page test
let amzWChart = null; // AMZN with watch-line charts, for the page test
const EARN = { earnings: { AMZN: { date: "2026-11-12", when: "after close" } } }; // AMZN reports the day after the saved data
let NEWS = { events: [] }; // filled by the news check, then served to the page tests // the AMZN data was saved later (Nov 10 2026) // when the saved data was taken (Nov 9 2026, 5:48 PM New York), so the forming candle stays forming

const YF = { "PL=F": "PL", "CL=F": "CL", "GC=F": "GC", "YM=F": "YM", TEST: "TEST", AAPL: "AAPL", "MGC=F": "GC", "MCL=F": "CL", "SI=F": "PL", "HG=F": "YM" }; // no silver/copper data saved: platinum and Dow stand in (the micros fall back to these full-size names) // micros trade at the full-size price
// A fake Yahoo: hourly or daily saved bars for the symbols above, 404 for anything else.
function fakeYahoo(map) {
  return async (u) => {
    u = decodeURIComponent(String(u));
    const s = u.match(/chart\/([^?]+)/)[1], f = map(s);
    if (!f) return { ok: false, status: 404 };
    return { ok: true, status: 200, json: async () => load((/interval=1d/.test(u) ? "yahoo_daily_" : "yahoo_") + f + ".json") };
  };
}
async function call(file, url, fetcher, now = NOW * 1000) {
  const saved = global.fetch, realNow = Date.now;
  global.fetch = fetcher; Date.now = () => now;
  const handler = require(path.join(ROOT, file));
  const out = await new Promise((r) => { const res = { statusCode: 200, setHeader() {}, end(b) { r({ status: res.statusCode, body: JSON.parse(b) }); } }; handler({ method: "GET", url }, res); });
  global.fetch = saved; Date.now = realNow;
  return out;
}
const tradesApi = (url) => call("api/trades.js", url, fakeYahoo((s) => YF[s]));

async function scannerTests() {
  console.log("Scanner");
  const { hourly, fourHour, oneHour, chain, scan } = require(path.join(ROOT, "api/_trendlines.js"));
  const etH = (t) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(t * 1000)).replace(/^24/, "00");
  const fut = fourHour(hourly(load("yahoo_GC.json")).bars, true, 2e9);
  ok(fut.every((b) => ["18:00", "22:00", "02:00", "06:00", "10:00", "14:00"].includes(etH(b.t))), "futures 4H candles start 6 PM, 10 PM, 2 AM, 6 AM, 10 AM, 2 PM New York", etH(fut[0].t));
  const stk = fourHour(hourly(load("yahoo_AAPL.json")).bars, false, 2e9);
  ok(stk.length > 200 && stk.every((b) => ["09:30", "13:30"].includes(etH(b.t))), "stock 4H candles start 9:30 and 1:30", stk.length + " " + etH(stk[0].t));
  const h1 = oneHour(hourly(load("yahoo_AAPL.json")).bars, false, 2e9);
  ok(h1.length > 800 && h1.every((b) => { const [h, m] = etH(b.t).split(":").map(Number); return h * 60 + m >= 570 && h * 60 + m < 960; }), "stock 1H candles are regular hours only");

  // Her line rules on 10 years of real gold lows and highs: start at the extreme, each line steeper than the
  // last (point B becomes point A), and no candle pokes through any line.
  const gd = hourly(load("yahoo_daily_GC.json")).bars;
  [["l", true], ["h", false]].forEach(([k, up]) => {
    const pts = gd.map((b, i) => ({ x: i, p: b[k], t: b.t })), c = chain(pts, up), ext = up ? Math.min(...pts.map((q) => q.p)) : Math.max(...pts.map((q) => q.p));
    const sl = c.slice(1).map((q, i) => (q.p - c[i].p) / (q.x - c[i].x));
    const poke = c.slice(1).some((q, i) => pts.some((r) => r.x >= c[i].x && (up ? r.p < c[i].p + sl[i] * (r.x - c[i].x) - 1e-6 : r.p > c[i].p + sl[i] * (r.x - c[i].x) - -1e-6)));
    ok(c[0].p === ext && sl.every((s, i) => !i || (up ? s > sl[i - 1] : s < sl[i - 1])) && !poke,
      (up ? "rising" : "falling") + " chain: starts at the " + (up ? "lowest" : "highest") + " point, each line " + (up ? "steeper" : "steeper down") + ", nothing pokes through (" + (c.length - 1) + " lines)");
  });

  const api = await tradesApi("/api/trades?s=PL=F,CL=F,GC=F,YM=F,TEST,ZZZ,bad%20sym,MGC=F&tf=both");
  const M = api.body.markets;
  ok(api.status === 200 && M.length === 7, "API scans each valid symbol and drops junk ones", M.map((m) => m.sym).join(","));
  ok(M.find((m) => m.sym === "ZZZ").error === "unknown symbol", "unknown symbol comes back as an error, not a crash");
  const good = M.filter((m) => !m.error), sigs = [], watch = [];
  ok(good.length === 6 && good.every((m) => m.price > 0 && m.dailyBars > 2000), "every market has a price and 10 years of daily candles");
  // Rule checks run on every callout the scanner finds (all: true), not just the newest one per market.
  const full = {};
  good.forEach((m) => {
    full[m.sym] = scan(load("yahoo_" + YF[m.sym] + ".json"), load("yahoo_daily_" + YF[m.sym] + ".json"), { sym: m.sym, all: true, now: NOW });
    full[m.sym].signals.forEach((s) => sigs.push({ m: full[m.sym], s })); m.watch.forEach((w) => watch.push({ m, w }));
  });
  ok(good.every((m) => m.signals.length <= 1), "only one callout per market", good.map((m) => m.sym + ":" + m.signals.length).join(" "));
  const fit = (sym) => full[sym].signals.filter((x) => x.passed >= 3 && x.checks.taps && x.days >= 7);
  ok(good.every((m) => m.signals.every((x) => x.passed >= 3 && x.checks.taps && x.taps >= 3 && x.days >= 7)), "only callouts passing 3 of 4 checklist rules, always with 3+ taps and 1+ week of history, are listed");
  ok(sigs.some(({ s }) => s.passed >= 3 && s.checks.taps && s.days < 7), "lines under a week old are found but filtered out");
  ok(sigs.some(({ s }) => s.passed >= 3 && !s.checks.taps), "3-of-4 lines with only 2 taps are found but filtered out");
  ok(sigs.some(({ s }) => s.passed < 3) && sigs.every(({ s }) => s.passed === Object.values(s.checks).filter(Boolean).length && (s.grade === "A+") === (s.passed === 4)), "weaker lines are found but filtered out; A+ = 4/4, B = 3/4");
  ok(good.filter((m) => m.signals.length).every((m) => m.signals[0].t === Math.max(...fit(m.sym).map((x) => x.t))), "the callout shown is the newest one that passes");
  ok(good.filter((m) => m.signals.length).every((m) => (m.signals[0].replaced || 0) === fit(m.sym).length - 1), "it says how many older passing callouts it replaced");
  ok(sigs.length >= 20, "saved data produces callouts", sigs.length);
  ok(["4H", "1H"].every((tf) => sigs.some((x) => x.s.tf === tf)) && sigs.some((x) => x.s.setup === "3-touch break") && sigs.some((x) => x.s.setup === "bounce"), "finds breaks and bounces on both 4-hour and 1-hour charts");
  ok(sigs.every(({ s }) => s.t >= NOW - 9 * 86400), "callouts are from the last 5 trading days");
  ok(sigs.every(({ s }) => ["Monthly", "Weekly", "Daily", "4-hour", "1-hour"].includes(s.lineTF)) && sigs.some(({ s }) => ["Weekly", "Daily"].includes(s.lineTF)), "lines are labeled with the chart they come from, including higher timeframes");
  ok(sigs.every(({ s }) => s.grade !== "A+" || (s.checks.taps && s.checks.angle && s.checks.history && s.taps >= 3 && s.angle < 45 && s.days >= 21)), "A+ means 3+ taps, under 45 degrees and 3+ weeks");
  ok(sigs.every(({ s }) => s.chart.line && (s.setup === "bounce" ? s.chart.line.slope * (s.dir === "long" ? 1 : -1) > 0 : s.chart.line.slope * (s.dir === "long" ? -1 : 1) > 0)), "long breaks are of falling lines, short breaks of rising lines; bounces off the matching line");
  const priced = sigs.filter(({ s }) => s.stop0 != null);
  ok(priced.length >= 10 && priced.every(({ s }) => (s.dir === "long" ? s.stop0 < s.entry : s.stop0 > s.entry) && s.risk > 0), "the starting stop sits on the losing side of entry");
  ok(priced.filter(({ s }) => s.setup !== "bounce").every(({ s }) => s.chart.safety && s.chart.safety.slope * (s.dir === "long" ? 1 : -1) > 0), "break stops sit on the opposite chain's line (the safety line)");
  ok(priced.every(({ s }) => (s.dir === "long" ? s.stop >= s.stop0 : s.stop <= s.stop0)), "the trailing stop only ever tightens");
  const closed = priced.filter(({ s }) => s.status === "closed");
  ok(closed.length >= 3 && closed.every(({ s }) => s.exitR != null && (s.exitHow === "stop order" ? (s.dir === "long" ? s.exitPx <= s.stop + 1e-9 : s.exitPx >= s.stop - 1e-9) : s.exitHow === "take profit" ? (s.dir === "long" ? s.exitPx > s.entry : s.exitPx < s.entry) : s.exitHow === "close through the line" && (s.dir === "long" ? s.exitPx < s.line : s.exitPx > s.line))), "trades close on the stop order, a candle closing through the safety line, or (futures) at the bigger-timeframe target line");
  ok(priced.every(({ s }) => (s.dir === "long" ? s.stop < s.line : s.stop > s.line)), "the stop order sits past the safety line, never on it (her rule)");
  ok(closed.filter(({ s }) => s.exitHow === "stop order").length >= 1, "some trades are stopped out by the stop order (it's a real stop, not just a line)");
  const badT = sigs.filter(({ s }) => !(s.target == null || (s.status === "open" && s.target.price > 0 && ["Daily", "Weekly", "Monthly", "S/R"].includes(s.target.tf)))).map(({ s }) => s.status + " " + JSON.stringify(s.target));
  ok(sigs.every(({ s }) => ["open", "closed", "too-far", "no-safety"].includes(s.status) && (s.target == null || (s.status === "open" && s.target.price > 0 && ["Daily", "Weekly", "Monthly", "S/R"].includes(s.target.tf)))), "every callout has a known status; only open trades carry a target (a bigger-timeframe line or, for futures, an S/R level)", badT.slice(0, 3).join(" | "));
  const aw = scan(load("yahoo_AMZN.json"), load("yahoo_daily_AMZN.json"), { sym: "AMZN", now: AMZN_NOW }).watch;
  ok(aw.length >= 1 && watch.concat(aw.map((w) => ({ w }))).every(({ w }) => w.dist <= 1.5 && w.lineNow > 0 && ["4H", "1H"].includes(w.tf) && w.passed >= 3 && w.checks.taps && w.days >= 7), "watch list only holds callout-quality lines near price (AMZN has one): 3 of 4, 3+ taps, 1+ week; newest lines near price (AAPL has one)");
  ok(sigs.filter(({ s }) => s.mixed).every(({ m, s }) => m.signals.some((y) => y.t === s.t && y.dir !== s.dir)), "mixed-signal flag only where callouts disagree on a candle");
  const gc = full["GC=F"].signals.find((s) => s.tf === "4H" && s.setup === "3-touch break" && s.dir === "long" && s.grade === "A+");
  ok(gc && gc.lineTF === "Daily" && gc.entry === 4057 && gc.status !== "too-far", "gold: 4H close above a falling Daily line on Nov 4 (A+): taken (her rules have no risk cap)", gc && [gc.lineTF, gc.entry, gc.status].join("/"));
  const cl = full["CL=F"].signals.find((s) => s.tf === "1H" && s.dir === "short" && s.lineTF === "Weekly");
  ok(cl && cl.entry === 85.94 && cl.stop0 === 90.43 && cl.status !== "too-far", "crude: 1H close below a rising Weekly line, stop order past the safety line (90.43): taken (her rules have no risk cap)", cl && [cl.entry, cl.stop0, cl.stop, cl.status].join("/"));
  const allLines = sigs.map(({ s }) => ({ s, ls: s.chart.lines }));
  ok(allLines.every(({ s, ls }) => s.tf !== "4H" || (s.lineTF !== "1-hour" && ls.every((l) => l.tf !== "1-hour"))), "lines found on a 4-hour chart are never called 1-hour");
  const dl = full["GC=F"].signals[0].chart.lines;
  ok(dl.every((l) => (l.t1 - l.t0) / 86400 >= 21 || l.tf !== "Monthly"), "labels still follow line length above the chart's own size");
  ok(sigs.every(({ s }) => s.chart.lines.some((l) => l.action) && (s.setup === "bounce" || !s.chart.safety || s.chart.lines.some((l) => l.safety))), "every callout's line list includes its action and safety lines");
  ok(sigs.every(({ s }) => s.chart.lines.every((l) => ["Monthly", "Weekly", "Daily", "4-hour", "1-hour"].includes(l.tf) && Math.abs(l.P0 + l.slopeX * 0 - l.P0) === 0 && l.now > 0)) && sigs.some(({ s }) => s.chart.lines.some((l) => l.tf === "Monthly")), "line lists go from Monthly lines down to the entry chart");
  ok(sigs.every(({ s }) => s.chart.zoom.length >= 400), "zoomed-out chart gets about 2 years of daily candles");
  ok(sigs.every(({ s }) => { const M2 = s.chart.mid, d = (M2.bars[M2.bars.length - 1][0] - M2.bars[0][0]) / 86400; return M2.bars.length >= 60 && d > 80 && d < 95 && M2.dX > 0; }), "3-month view gets about 3 months of 4-hour candles");
  // Lines line up across views: a 1-hour callout's action line, mapped into the 3-month 4-hour view, passes through the same price at the same time.
  const c1h = sigs.find(({ s }) => s.tf === "1H" && s.chart.lines.some((l) => l.action)).s, al = c1h.chart.lines.find((l) => l.action), M3 = c1h.chart.mid;
  const lastK = M3.bars.length - 1, Xk = M3.X0 + lastK * M3.dX, vMid = al.P0 + al.slopeX * (Xk - al.X0);
  const near = c1h.chart.bars.findIndex((b) => b[0] >= M3.bars[lastK][0]), v1h = c1h.chart.line.p0 + c1h.chart.line.slope * (near - c1h.chart.line.i0);
  ok(Math.abs(vMid - v1h) / v1h < 0.003, "a line sits at the same price in the 1-hour and 3-month views", vMid.toFixed(2) + " vs " + v1h.toFixed(2));
  ok(sigs.every(({ s }) => s.chart.chains.every((e) => e.i1 - e.i0 >= 6)), "charts only draw real trendlines: no short pieces that would look curved");
  ok(sigs.every(({ s }) => s.chart.line.t0 < s.chart.line.t1 && (!s.chart.safety || s.chart.safety.t0 < s.chart.safety.t1)), "every line carries its point A and point B times (for TradingView)");
  // The fast, candle-by-candle lines are the same as rebuilding the chains from scratch.
  const T = require(path.join(ROOT, "api/_trendlines.js"));
  let mism = 0, nChk = 0;
  [["GC", true], ["AAPL", false]].forEach(([f, isF]) => ["4H", "1H"].forEach((tf) => {
    const hb = hourly(load("yahoo_" + f + ".json")).bars, d = hourly(load("yahoo_daily_" + f + ".json")).bars;
    const b = tf === "4H" ? fourHour(hb, isF, NOW) : oneHour(hb, isF, NOW), S = T.setup(d, b, isF, tf);
    for (let i = 0; i <= b.length; i += Math.max(1, Math.floor(b.length / 120))) {
      nChk++; const c = S.chainsBefore(i);
      ["up", "dn"].forEach((k) => { const A = T.active(c[k]), B = S.act[i][k]; if (!((!A && !B) || (A && B && A.a.x === B.a.x && A.b.x === B.b.x))) mism++; });
    }
  }));
  ok(nChk > 400 && mism === 0, "fast candle-by-candle lines match rebuilding the chains (" + nChk + " candles)", mism + " mismatches");

  // The live drawing (her lines): a later wick that dips just under a line and closes back above leaves it alone.
  T.setWick(true);
  try {
    let mm2 = 0, n2 = 0;
    [["GC", true], ["AAPL", false]].forEach(([f, isF]) => ["4H", "1H"].forEach((tf) => {
      const hb = hourly(load("yahoo_" + f + ".json")).bars, d = hourly(load("yahoo_daily_" + f + ".json")).bars;
      const b = tf === "4H" ? fourHour(hb, isF, NOW) : oneHour(hb, isF, NOW), S = T.setup(d, b, isF, tf);
      for (let i = 0; i <= b.length; i += Math.max(1, Math.floor(b.length / 120))) {
        n2++; const c = S.chainsBefore(i);
        ["up", "dn"].forEach((k) => { const A = T.active(c[k]), B = S.act[i][k]; if (!((!A && !B) || (A && B && A.a.x === B.a.x && A.b.x === B.b.x))) mm2++; });
      }
    }));
    ok(n2 > 400 && mm2 === 0, "live drawing: the fast candle-by-candle lines still match rebuilding the chains", mm2 + " mismatches");
    // A at 10, B at 20 (100 candles later); a candle 6 later dips 0.02 ATR under the line and closes above: A-B stays.
    // A deeper dip, or a close under the line, redraws it (the old rule).
    const P = (x, p, c, a = 1) => ({ x, p, c, a }), ab = [P(0, 10, 11), P(50, 16, 17), P(100, 20, 21)], v106 = 10 + 0.1 * 106;
    const keep = T.chain(ab.concat([P(106, v106 - 0.02, v106 + 1)]), true), deep = T.chain(ab.concat([P(106, v106 - 0.5, v106 + 1)]), true), shut = T.chain(ab.concat([P(106, v106 - 0.02, v106 - 0.01)]), true);
    ok(keep.length === 2 && keep[1].x === 100 && deep[deep.length - 1].x === 106 && shut[shut.length - 1].x === 106, "live drawing: a small wick dip under the line (closing back above) leaves points A and B where they are (BAC: B stays on Nov 3's 49.17)", JSON.stringify([keep.map((q) => q.x), deep.map((q) => q.x), shut.map((q) => q.x)]));
    const cl2 = scan(load("yahoo_CL.json"), load("yahoo_daily_CL.json"), { sym: "CL=F", now: NOW }).record;
    ok(cl2.trades === 62 && cl2.totalR === 13.28, "live drawing: crude's 6 months: 62 trades, +13.28R (her rules: every setup, safety line or take profit at a bigger-timeframe line / S/R level)", cl2.trades + " / " + cl2.totalR);
  } finally { T.setWick(false); }

  // Track record: the same rules replayed over the 6 months.
  const recs = good.map((m) => m.record);
  ok(recs.every((r) => r && r.trades >= 5 && r.wins <= r.trades && Math.abs(r.avgR * r.trades - r.totalR) < 0.02 * r.trades + 0.05 && r.worstR <= r.bestR && r.maxDrawdownR <= 0), "every market has a 6-month track record that adds up");
  ok(recs.every((r) => r.nWin + r.nLoss === r.trades && Math.abs(r.winSum - r.lossSum - r.totalR) < 0.05 && r.winHrs >= 0 && r.lossHrs >= 0), "wins and losses add up to the trades and the total R");
  ok(recs.every((r) => r.recent.every((x, k, a) => k === a.length - 1 || a[k + 1].out <= x.t)), "one position per market: each trade ends before the next begins");
  ok(recs.every((r) => r.recent.every((x) => ["safety line", "replaced", "target line"].includes(x.how))), "trades end on the safety line, the target line, or when a newer callout replaces them");
  const clr = M.find((m) => m.sym === "CL=F").record;
  ok(clr.trades === 56 && clr.totalR === 12.4, "crude's 6 months: 56 trades, +12.4R (taps must hold; her rules: every setup, safety line or take profit)", clr.trades + " / " + clr.totalR);
  { const TC = require(path.join(ROOT, "api/_trendlines.js")), cAll = TC.scan(load("yahoo_CL.json"), load("yahoo_daily_CL.json"), { sym: "MCL=F", now: NOW, tfs: ["4H"], all: true });
    const gAll2 = TC.scan(load("yahoo_GC.json"), load("yahoo_daily_GC.json"), { sym: "MGC=F", now: NOW, tfs: ["4H"], all: true });
    const dayOf = (t) => new Date((t + 6 * 3600) * 1000).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    ok(cAll.signals.length > 0 && cAll.signals.every((x) => x.setup !== "bounce") && gAll2.signals.some((x) => x.setup === "bounce"), "crude takes only breaks and break & retests (her crude trades); gold still takes bounces", cAll.signals.map((x) => x.setup).join(","));
    ok(cAll.signals.every((x) => !TC.nearCrudeRoll(dayOf(x.t))) && TC.crudeLastDay(2026, 10).toISOString().slice(0, 10) === "2026-11-20" && TC.nearCrudeRoll("2026-11-17") && !TC.nearCrudeRoll("2026-11-16") && !TC.nearCrudeRoll("2026-11-23"), "no new crude callouts in the 4 trading days up to the contract's last day (Nov 17-20, 2026)");
    const trailG = TC.scan(load("yahoo_GC.json"), load("yahoo_daily_GC.json"), { sym: "MGC=F", now: NOW, tfs: ["4H"], all: true, rules: { exit: null } });
    const stockR = TC.scan(load("yahoo_AMZN.json"), load("yahoo_daily_AMZN.json"), { sym: "AMZN", now: NOW, tfs: ["4H"], all: true, rules: { realLines: false } }); // (the saved stock data reaches no real target line, so this checks the stock exit with the older line rule)
    const rl = TC.scan(load("yahoo_GC.json"), load("yahoo_daily_GC.json"), { sym: "MGC=F", now: NOW, tfs: ["4H"], all: true, rules: { realLines: true } });
    const rlBad = rl.signals.filter((x) => x.exitTo && x.exitTo.kind === "line").filter((x) => !(x.exitTo.t1 - x.exitTo.t0 > 0));
    ok(rl.record && rl.record.trades > 0 && !rlBad.length, "real=1 test: target lines must be real trendlines (swing point to swing point)");
    const sm0 = TC.scan(load("yahoo_GC.json"), load("yahoo_daily_GC.json"), { sym: "MGC=F", now: NOW, tfs: ["4H"], all: true }), sm1 = TC.scan(load("yahoo_GC.json"), load("yahoo_daily_GC.json"), { sym: "MGC=F", now: NOW, tfs: ["4H"], all: true, rules: { srMin: 1 } });
    const srClose = (r) => r.signals.filter((x) => x.exitTo && x.exitTo.kind === "sr" && Math.abs(x.exitTo.price - x.entry) < (x.risk || 0) * 0.999).length;
    ok(srClose(sm0) >= 0 && sm0.signals.every((x) => !(x.exitTo && x.exitTo.kind === "sr") || Math.abs(x.exitTo.price - x.entry) >= 0.5 * (x.risk || 0) - 1e-6), "live rule: no S/R take-profit closer than 0.5R to the entry");
    ok(srClose(sm1) === 0, "srmin=1 test: a trade never takes profit at an S/R level closer than 1R to its entry", srClose(sm0) + " -> " + srClose(sm1));
    const f3 = TC.scan(load("yahoo_GC.json"), load("yahoo_daily_GC.json"), { sym: "MGC=F", now: NOW, tfs: ["4H"], all: true }), f1 = TC.scan(load("yahoo_GC.json"), load("yahoo_daily_GC.json"), { sym: "MGC=F", now: NOW, tfs: ["4H"], all: true, rules: { far: 1 } });
    ok(f1.signals.filter((x) => x.status === "too-far").length >= f3.signals.filter((x) => x.status === "too-far").length && f1.signals.every((x) => x.status !== "open" || x.risk <= x.risk), "far= test: her low-risk rule, skip trades whose stop is more than that many ATR away");
    const hs = TC.scan(load("yahoo_GC.json"), load("yahoo_daily_GC.json"), { sym: "MGC=F", now: NOW, tfs: ["4H"], all: true, rules: { exit: "htfsr" } });
    const tpx = hs.signals.filter((x) => x.exitHow === "take profit");
    ok(tpx.length && tpx.every((x) => x.exitTo && (x.exitTo.kind === "sr" ? x.exitTo.touches >= 4 : ["Daily", "Weekly", "Monthly"].includes(x.exitTo.tf) && x.exitTo.t0 && x.exitTo.t1)), "take-profit exits say which target they hit: the trendline (chart and points) or the S/R level", JSON.stringify(tpx.map((x) => x.exitTo)).slice(0, 200));
    ok(hs.record && hs.record.trades > 0 && hs.signals.some((x) => x.exitHow === "take profit") && JSON.stringify(hs.record) !== JSON.stringify(trailG.record), "exit=htfsr test: take profit at the target line or an S/R level, whichever comes first");
    const far1 = TC.scan(load("yahoo_GC.json"), load("yahoo_daily_GC.json"), { sym: "MGC=F", now: NOW, tfs: ["4H"], all: true, rules: { tmin: 1, exit: "htfsr" } });
    const tpR = (r) => r.signals.filter((x) => x.exitHow === "take profit").map((x) => x.exitR);
    ok(tpR(far1).every((r) => r >= 0.99) && tpR(hs).some((r) => r < 1), "tmin=1 test: target lines closer than 1R are skipped", tpR(far1).join(",") + " vs " + tpR(hs).join(","));
    ok(gAll2.signals.some((x) => x.exitHow === "take profit") && stockR.signals.some((x) => x.exitHow === "take profit") && gAll2.signals.concat(stockR.signals).every((x) => !x.tp) && gAll2.signals.concat(stockR.signals).filter((x) => x.target).every((x) => x.status === "open" && x.target.price > 0), "her exits (live, futures and stocks): the safety line, or take profit at a bigger-timeframe trendline / S/R level; open trades carry the target");
    { const tg2 = gAll2.signals.concat(stockR.signals).filter((x) => x.target); ok(tg2.length > 0 && tg2.every((x) => (x.target.line || x.target.sr) && [x.target.line, x.target.sr].filter(Boolean).some((q) => q.price === x.target.price)), "open trades carry both take-profits: the higher timeframe trendline (2.0) and the S/R level (3.0); the nearer one is the target", JSON.stringify(tg2.map((x) => x.target)).slice(0, 300)); } }
  ok(recs.every((r) => Object.values(r.bySetup).reduce((a, b) => a + b.trades, 0) === r.trades) && recs.some((r) => r.bySetup.retest), "track record splits trades by setup (break, break & retest, bounce)");
  // Break & retest: found after a break, same line, entered later on a candle that touched the line from the other side.
  const rt = sigs.filter(({ s }) => s.setup === "break & retest");
  ok(rt.length >= 1 && rt.every(({ s }) => s.chart.line && s.chart.line.slope * (s.dir === "long" ? -1 : 1) > 0), "break & retest setups are found, on the line that was broken");
  // Her optional take-profit: past both entry and price, in the trade's direction, at a level with 2+ touches.
  const tps = [];
  good.forEach((m) => full[m.sym].signals.filter((x) => x.status === "open" && x.tp).forEach((x) => tps.push({ m: full[m.sym], s: x })));
  ok(tps.every(({ m, s }) => s.tp.touches >= 2 && s.tp.r > 0 && (s.dir === "long" ? s.tp.price > s.entry && s.tp.price > m.price : s.tp.price < s.entry && s.tp.price < m.price)), "optional take-profit sits past entry and price, at a level price turned at 2+ times", JSON.stringify(tps.map((x) => x.s.tp)));
  const def = await tradesApi("/api/trades");
  // Chart setting: 4-hour by default; ?tf=1H or both changes it.
  const d4 = def.body.markets[0], dB = (await tradesApi("/api/trades?tf=both")).body.markets[0], d1 = (await tradesApi("/api/trades?tf=1H")).body.markets[0];
  const r4 = T.scan(load("yahoo_GC.json"), load("yahoo_daily_GC.json"), { sym: "MGC=F", all: true, now: NOW, tfs: ["4H"] });
  ok(d4.signals.every((x) => x.tf === "4H") && d4.watch.every((w) => w.tf === "4H") && r4.signals.every((x) => x.tf === "4H"), "by default everything comes from the 4-hour chart");
  const amzW = (await call("api/trades.js", "/api/trades?s=AMZN&tf=both&wchart=1", fakeYahoo((s) => (s === "AMZN" ? "AMZN" : null)), AMZN_NOW * 1000)).body.markets[0];
  const amzN = (await call("api/trades.js", "/api/trades?s=AMZN&tf=both", fakeYahoo((s) => (s === "AMZN" ? "AMZN" : null)), AMZN_NOW * 1000)).body.markets[0];
  amzWChart = amzW;
  const wc = amzW.watch[0] && amzW.watch[0].chart;
  ok(wc && wc.bars.length > 50 && wc.line && wc.line.t0 === amzW.watch[0].line.t0 && Array.isArray(wc.lines) && wc.lines.some((l) => l.action) && wc.zoom.length > 100 && wc.mid.bars.length > 50, "?wchart=1: a watch line gets the same chart a callout gets (its line thick, every line, zoom views)", amzW.watch.length);
  ok(amzN.watch.length && amzN.watch.every((w) => !w.chart && !w._ln), "no watch charts unless asked (the page stays small)");
  const gSig = T.scan(load("yahoo_GC.json"), load("yahoo_daily_GC.json"), { sym: "MGC=F", now: NOW, all: true, tfs: ["4H"] }).signals.slice(-1)[0];
  const ctM = (await tradesApi("/api/trades?s=MGC=F&tf=4H&ct=" + gSig.t + "&cd=" + gSig.dir)).body.markets[0];
  ok(ctM.trade && ctM.trade.t === gSig.t && ctM.trade.entry === gSig.entry && ctM.trade.chart && ctM.trade.chart.bars.length > 50 && ctM.trade.chart.line, "?ct=&cd=: an earlier callout comes back with its own chart (for the tracking box)");
  ok(!(await tradesApi("/api/trades?s=MGC=F&tf=4H&ct=123&cd=long")).body.markets[0].trade, "an unknown callout gives no chart (the page says so)");
  const futM = (await tradesApi("/api/trades?tf=4H")).body.markets;
  ok(futM.every((m) => m.look && m.look.lineNow > 0 && m.look.chart === null) && amzN.look === undefined, "futures always carry their nearest line (no chart: small); stocks don't");
  const lk = (await call("api/trades.js", "/api/trades?s=AAPL&tf=4H&look=1", fakeYahoo((s) => (s === "AAPL" ? "AAPL" : null)))).body.markets[0];
  ok(lk.look && lk.look.chart && lk.look.chart.bars.length > 50 && lk.look.chart.lines.length >= 2 && lk.look.chart.taps.length === lk.look.taps && lk.look.lineNow > 0 && amzN.look === undefined, "?look=1: any symbol gets a 4-hour chart around its nearest line, with every line and its taps", lk.look && JSON.stringify({ ...lk.look, chart: 0 }));
  lookBody = lk;
  // Taps: every one the line's count includes is in the chart data (older ones too), and each is a real touch:
  // the candle's low (rising line) or high (falling line) within 0.3 ATR of the line.
  let tapN = 0, tapBad = 0, tapMis = 0, tapNear = 0, tapNearBad = 0;
  [["MGC=F", "GC", NOW, true], ["MCL=F", "CL", NOW, true], ["PL=F", "PL", NOW, true], ["AAPL", "AAPL", NOW, false], ["AMZN", "AMZN", AMZN_NOW, false]].forEach(([sym, f, now, fut]) => {
    const mk = T.scan(load("yahoo_" + f + ".json"), load("yahoo_daily_" + f + ".json"), { sym, now, all: true, watchCharts: true, tfs: ["4H"] });
    const dl = T.hourly(load("yahoo_daily_" + f + ".json")).bars, b4 = T.fourHour(T.hourly(load("yahoo_" + f + ".json")).bars, fut, now), dA = T.atr(dl), A4 = T.atr(b4);
    mk.signals.filter((x) => x.chart).map((x) => [x, x.chart]).concat(mk.watch.map((w) => [w, w.chart])).forEach(([x, c]) => {
      if (c.taps.length !== x.taps) tapMis++;
      c.taps.forEach((q) => {
        tapN++;
        let i = b4.findIndex((b) => b.t === q.t), bar = b4[i], a = A4[i];
        if (i < 0) { i = dl.findIndex((b) => b.t === q.t); bar = dl[i]; a = dA[i]; }
        if (!bar || Math.abs((c.line.slope > 0 ? bar.l : bar.h) - q.p) / a > 0.3001) tapBad++;
        const short = c.line.slope > 0 ? bar.l - q.p : q.p - bar.h; // > 0: the wick stopped short of the line
        if (q.near !== short > 0.1 * a + 0.006) { if (Math.abs(short - 0.1 * a) > 0.02) tapNearBad++; }
        if (q.near) tapNear++;
      });
    });
  });
  ok(tapN > 30 && !tapBad && !tapMis, "every tap counted is in the chart (older ones too) and really touches the line", tapN + " taps, " + tapBad + " off, " + tapMis + " count mismatches");
  const gcAll = T.scan(load("yahoo_GC.json"), load("yahoo_daily_GC.json"), { sym: "MGC=F", now: NOW, all: true, tfs: ["4H"] });
  ok(gcAll.signals.length && gcAll.signals.every((x) => x.real != null && x.real <= x.taps && x.real === x.chart.taps.filter((q) => !q.near).length), "each line carries its real touches (wicks that reached the line), matching the chart's solid dots");
  ok(gcAll.signals.every((x) => !x.chart.safety || (x.chart.safetyTouches.length && x.chart.lineTouches.length >= x.chart.taps.length)) && gcAll.signals.every((x) => x.chart.lines.every((l) => Array.isArray(l.taps))),
    "every trendline on the chart, the action and safety lines included, carries a dot for each candle that touched it");
  // Taps must hold: the 2 candles after a tap don't close through the line (a touch the break starts from isn't a tap).
  let holdBad = 0, holdN = 0;
  gcAll.signals.concat(T.scan(load("yahoo_CL.json"), load("yahoo_daily_CL.json"), { sym: "MCL=F", now: NOW, all: true, tfs: ["4H"] }).signals).forEach((x) => {
    const c = x.chart, L0 = c.line, up = L0.slope > 0, lv = (i) => L0.p0 + L0.slope * (i - L0.i0);
    c.tapIdx.forEach((i) => { if (i + 2 >= c.bars.length) return; holdN++; for (let j = i + 1; j <= i + 2; j++) if (up ? c.bars[j][4] < lv(j) - 1e-6 : c.bars[j][4] > lv(j) + 1e-6) holdBad++; });
  });
  const noHold = T.scan(load("yahoo_CL.json"), load("yahoo_daily_CL.json"), { sym: "MCL=F", now: NOW, tfs: ["4H"], rules: { hold: 0 } }).record.trades;
  const withHold = T.scan(load("yahoo_CL.json"), load("yahoo_daily_CL.json"), { sym: "MCL=F", now: NOW, tfs: ["4H"] }).record.trades;
  ok(holdN > 10 && !holdBad, "a tap only counts if the next 2 candles hold the line (crude 4-hour: " + noHold + " trades without the rule, " + withHold + " with)", holdN + " taps, " + holdBad + " broke right after");
  ok(!tapNearBad && tapNear > 0 && tapNear < tapN, "taps are marked near miss only when the wick stopped more than 0.1 ATR short of the line", tapNear + " near of " + tapN + ", " + tapNearBad + " wrong");
  ok(d1.signals.every((x) => x.tf === "1H") && d1.record.trades !== d4.record.trades && dB.record.trades === M.find((m) => m.sym === "MGC=F").record.trades, "?tf=1H and ?tf=both switch the chart (and the track record)", [d4.record.trades, d1.record.trades, dB.record.trades].join("/"));
  ok(def.body.markets.map((m) => m.sym).join() === "MGC=F,MCL=F,MHG=F" && def.body.markets.every((m) => m.kind === "futures" && !m.error), "default futures are Micro Gold, Crude and Copper (no silver) (falling back to the full-size prices if Yahoo has no micro data)", def.body.markets.map((m) => m.sym + (m.error ? " " + m.error : "")).join());
  { // Yahoo sends micro crude just 1 daily candle: the daily comes from full-size crude (same price, years of history).
    const fy = fakeYahoo((x) => YF[x]), oneDay = async (u) => {
      const d = decodeURIComponent(String(u));
      if (/chart\/MCL=F/.test(d) && /interval=1d/.test(d)) { const j = load("yahoo_daily_CL.json"), r = j.chart.result[0], q = r.indicators.quote[0], k = r.timestamp.length - 1; r.timestamp = r.timestamp.slice(k); Object.keys(q).forEach((f) => { q[f] = q[f].slice(k); }); return { ok: true, status: 200, json: async () => j }; }
      if (/chart\/MHG=F/.test(d) && /interval=1d/.test(d)) { const j = load("yahoo_daily_CL.json"), r = j.chart.result[0], q = r.indicators.quote[0], k = r.timestamp.length - 1; Object.keys(q).forEach((f) => { q[f] = q[f].map((v, i) => (i < k ? null : v)); }); return { ok: true, status: 200, json: async () => j }; } // years of dates, prices blank
      return fy(u);
    };
    const [mcl, mhg] = (await call("api/trades.js", "/api/trades?s=MCL=F,MHG=F", oneDay)).body.markets;
    ok(mcl.dailyBars > 2000 && !mcl.error && mhg.dailyBars > 2000 && !mhg.error, "a micro that Yahoo sends almost no daily candles for (or only blank ones) uses its full-size contract's daily history", mcl.dailyBars + " / " + mhg.dailyBars);
  }
  ok(def.body.markets.map((m) => m.pointValue).join() === "10,100,2500", "micro contract values: gold $10, crude $100, copper $2,500 per 1.00", def.body.markets.map((m) => m.pointValue).join());
  ok(JSON.stringify(M.find((m) => m.sym === "MGC=F").signals.map((x) => x.t)) === JSON.stringify(M.find((m) => m.sym === "GC=F").signals.map((x) => x.t)), "Micro Gold callouts match gold's chart");
  const t0 = Date.now(), a1 = scan(load("yahoo_GC.json"), load("yahoo_daily_GC.json"), { now: NOW }), ms = Date.now() - t0;
  ok(JSON.stringify(a1.signals) === JSON.stringify(scan(load("yahoo_GC.json"), load("yahoo_daily_GC.json"), { now: NOW }).signals), "same data gives the same callouts");
  ok(ms < 3000, "one futures market scans in under 3 seconds", ms + "ms");
  // The page test also gets AMZN, a real stock with a callout-quality line near price.
  const amzn = { ...scan(load("yahoo_AMZN.json"), load("yahoo_daily_AMZN.json"), { sym: "AMZN", now: AMZN_NOW }), sym: "AMZN" };
  return { ...api.body, markets: api.body.markets.concat([amzn]) };
}

function full_aapl_record() {
  return require(path.join(ROOT, "api/_trendlines.js")).scan(load("yahoo_AMZN.json"), load("yahoo_daily_AMZN.json"), { sym: "AMZN", now: AMZN_NOW, tfs: ["4H", "1H"] }).record;
}

async function scanTests() {
  console.log("Stock scan");
  const U = require(path.join(ROOT, "api/scan.js")).UNIVERSE;
  // Every stock gets AMZN's saved charts except two that fail, like a delisted ticker would.
  const t0 = Date.now(), r = await call("api/scan.js", "/api/scan?tf=both", fakeYahoo((s) => (["NIO", "PDD"].includes(s) ? null : "AMZN")), AMZN_NOW * 1000), ms = Date.now() - t0;
  const B = r.body;
  ok(U.length >= 100 && new Set(U).size === U.length, "scan list has 100+ different stocks and ETFs", U.length);
  ok(r.status === 200 && B.scanned === U.length - 2 && B.failed.sort().join() === "NIO,PDD", "scan counts what it scanned and names what failed", B.scanned + " " + B.failed);
  ok(B.markets.length === U.length - 2 && B.markets.every((m) => m.kind === "stocks" && U.includes(m.sym) && m.signals.length + m.watch.length > 0 && m.signals.length <= 1), "scan returns only stocks with a setup, one callout each, under their own symbols");
  ok(ms < 30000, "full scan runs in under 30 seconds of work", ms + "ms");
  // Test-only rule settings: change the replay, never the normal scan.
  const TL = require(path.join(ROOT, "api/_trendlines.js")), gcArgs = () => [load("yahoo_GC.json"), load("yahoo_daily_GC.json")];
  const base = TL.scan(...gcArgs(), { sym: "MGC=F", now: NOW, tfs: ["4H"] }).record, tight = TL.scan(...gcArgs(), { sym: "MGC=F", now: NOW, tfs: ["4H"], rules: { touch: 0.1 } }).record, after = TL.scan(...gcArgs(), { sym: "MGC=F", now: NOW, tfs: ["4H"] }).record;
  ok(tight.trades < base.trades && after.trades === base.trades && after.totalR === base.totalR, "test settings (?touch=0.1) change the replay, and the normal scan is untouched afterwards", base.trades + " → " + tight.trades + " → " + after.trades);
  const rt = await call("api/scan.js", "/api/scan?touch=0.15&gap=5", fakeYahoo((s) => (["NIO", "PDD"].includes(s) ? null : "AMZN")), AMZN_NOW * 1000);
  ok(rt.status === 200 && rt.body.test.touch === 0.15 && rt.body.test.gap === 5 && rt.body.record && !rt.body.markets && rt.body.scanned === U.length - 2, "/api/scan?touch=&gap= answers with just the test record of every stock", JSON.stringify(rt.body.test));
  ok((await call("api/scan.js", "/api/scan?touch=5", fakeYahoo(() => "AMZN"), AMZN_NOW * 1000)).status === 400, "out-of-range test settings are refused");
  const asked2 = [], fy = fakeYahoo(() => "AMZN"), spy = async (u) => { asked2.push(decodeURIComponent(String(u))); return fy(u); };
  const r2y = await call("api/scan.js", "/api/scan?years=2", spy, AMZN_NOW * 1000);
  ok(r2y.status === 200 && r2y.body.years === 2 && r2y.body.market === "stocks" && asked2.some((u) => /interval=60m&range=2y/.test(u)) && r2y.body.record && !r2y.body.markets, "the test replays 2 years of hourly candles (?years=2, the default in test mode)", asked2.find((u) => /60m/.test(u)));
  const rF = await call("api/scan.js", "/api/scan?market=futures", fakeYahoo(() => "GC"), NOW * 1000);
  ok(rF.status === 200 && rF.body.market === "futures" && rF.body.scanned === 12 && rF.body.test.setups === "all", "?market=futures tests a basket of 12 futures with her full strategy", JSON.stringify({ s: rF.body.scanned, t: rF.body.test }));
  ok((await call("api/scan.js", "/api/scan?years=3", fy, AMZN_NOW * 1000)).status === 400, "only 0.5, 1 or 2 years");
  const lvAll = TL.scan(...gcArgs(), { sym: "MGC=F", now: NOW, tfs: ["4H"], all: true }), lvs = lvAll.signals.slice(-1)[0].chart.levels, gp = lvAll.price;
  { // A micro with only a few years of its own daily candles takes its levels from the full-size contract.
    const shortD = load("yahoo_daily_GC.json"), r = shortD.chart.result[0], q = r.indicators.quote[0], k = r.timestamp.length - 300;
    r.timestamp = r.timestamp.slice(k); Object.keys(q).forEach((f) => { q[f] = q[f].slice(k); });
    const own = TL.scan(load("yahoo_GC.json"), shortD, { sym: "MGC=F", now: NOW, tfs: ["4H"], all: true }).signals.slice(-1)[0].chart.levels;
    const full = TL.scan(load("yahoo_GC.json"), shortD, { sym: "MGC=F", now: NOW, tfs: ["4H"], all: true, levelDaily: load("yahoo_daily_GC.json") }).signals.slice(-1)[0].chart.levels;
    ok(JSON.stringify(full) === JSON.stringify(lvs) && own.length <= full.length, "micros with short history use the full-size contract's daily candles for S/R levels", own.length + " vs " + full.length);
  }
  ok(lvs.length >= 2 && lvs.every((v) => v.n >= 4 && (v.side === "R" ? v.p >= gp : v.p < gp)) && lvs.filter((v) => v.side === "R").length <= 2 && lvs.filter((v) => v.side === "S").length <= 2, "charts carry only the S/R levels a trade would hit: 4+ turns, the 2 nearest above and 2 nearest below price", JSON.stringify(lvs));
  const pv2 = TL.scan(...gcArgs(), { sym: "MGC=F", now: NOW, tfs: ["4H"], rules: { pivot: 2 } }).record, pv3 = TL.scan(...gcArgs(), { sym: "MGC=F", now: NOW, tfs: ["4H"] }).record;
  const rp = await call("api/scan.js", "/api/scan?pivot=2&market=futures", fakeYahoo(() => "GC"), NOW * 1000);
  ok(pv2.trades !== pv3.trades && rp.status === 200 && rp.body.test.pivot === 2 && TL.scan(...gcArgs(), { sym: "MGC=F", now: NOW, tfs: ["4H"] }).record.trades === pv3.trades, "?pivot=2 (a swing confirmed after 2 candles, not 3) is a test setting; the live scan is unchanged", pv3.trades + " → " + pv2.trades);
  const asked3 = [], spy3 = async (u) => { asked3.push(decodeURIComponent(String(u))); return fy(u); };
  const rk2 = await call("api/scan.js", "/api/scan?ranks=1", spy3, AMZN_NOW * 1000);
  ok(rk2.status === 200 && rk2.body.years === 2 && Array.isArray(rk2.body.ranks) && !rk2.body.markets && asked3.some((u) => /interval=60m&range=2y/.test(u)), "?ranks=1: the Respects trendlines list from 2 years of the live rules", JSON.stringify({ y: rk2.body.years, n: (rk2.body.ranks || []).length }));
  const st2 = await call("api/scan.js", "/api/scan?stats=1", fy, AMZN_NOW * 1000), pt1 = await call("api/scan.js", "/api/scan?stats=1&part=1", fy, AMZN_NOW * 1000);
  ok(st2.status === 200 && st2.body.years === 2 && st2.body.scanned === U.length && st2.body.record && st2.body.record.stocks >= 1 && Array.isArray(st2.body.ranks), "?stats=1: the stocks' 2-year track record and ranking, all 4 parts added up", JSON.stringify({ s: st2.body.scanned, n: st2.body.record && st2.body.record.stocks }));
  ok(pt1.status === 200 && pt1.body.part === 1 && pt1.body.scanned === Math.ceil(U.length / 4) && Array.isArray(pt1.body.recs), "?stats=1&part=1: a quarter of the stocks (so each run finishes in time)", pt1.body.scanned);
  ok((await call("api/scan.js", "/api/scan?stats=1&part=9", fy, AMZN_NOW * 1000)).status === 400, "parts only 0-3");
  const askedF = [], fg = fakeYahoo((x) => YF[x]), spyF = async (u) => { askedF.push(decodeURIComponent(String(u))); return fg(u); };
  const fs2 = await call("api/trades.js", "/api/trades?stats=1", spyF);
  ok(fs2.status === 200 && fs2.body.years === 2 && fs2.body.markets.length === 3 && fs2.body.markets.every((m) => m.record && !m.signals) && askedF.some((u) => /interval=60m&range=2y/.test(u)), "/api/trades?stats=1: each future's 2-year track record", fs2.body.markets.map((m) => m.sym).join());
  const pt = await call("api/scan.js", "/api/scan?pattern=1&setups=all&years=0.5", fakeYahoo((x) => YF[x] || "AAPL"), AMZN_NOW * 1000);
  ok(pt.status === 200 && pt.body.pattern && pt.body.pattern.all && pt.body.pattern.all.overall.n > 0 && pt.body.pattern.all.trend && !pt.body.list, "pattern=1: trades grouped by their entry details, per setup (pattern study)", JSON.stringify(pt.body.pattern && pt.body.pattern.all && pt.body.pattern.all.overall));
  const sx = await call("api/scan.js", "/api/scan?exit=htf&years=0.5", fakeYahoo((x) => YF[x] || "AAPL"), AMZN_NOW * 1000);
  ok(sx.status === 200 && sx.body.test.exit === "htf" && sx.body.record && sx.body.record.trades >= 0, "stocks test: ?exit=htf runs the stock scan with the bigger-timeframe target exit", JSON.stringify(sx.body.test || sx.body));
  { const TT = require(path.join(ROOT, "api/_trendlines.js")), cc = TT.scan(load("yahoo_GC.json"), load("yahoo_daily_GC.json"), { sym: "MGC=F", now: NOW, tfs: ["4H"], all: true }).signals.slice(-1)[0].chart;
    const others = cc.chains.filter((e) => !(e.t0 === cc.line.t0 && e.t1 === cc.line.t1)), withTaps = others.filter((e) => e.taps.length >= 2);
    ok(others.length && others.every((e) => Array.isArray(e.taps)) && withTaps.length && cc.lines.filter((l) => !l.action).every((l) => Array.isArray(l.taps)), "every line on the chart carries its own taps, not just the action line", withTaps.map((e) => e.taps.length).join(",")); }
  { const TL2 = require(path.join(ROOT, "api/_trendlines.js")), la = TL2.scan(load("yahoo_GC.json"), load("yahoo_daily_GC.json"), { sym: "MGC=F", now: NOW, tfs: ["4H"], tradeList: true }), lb = TL2.scan(load("yahoo_GC.json"), load("yahoo_daily_GC.json"), { sym: "MGC=F", now: NOW, tfs: ["4H"] });
    const L0 = la.record.list || [];
    ok(L0.length === la.record.trades && L0.every((x) => x.setup && x.r != null && ["with", "against", "none"].includes(x.trend) && x.riskAtr > 0 && x.hourET != null) && !lb.record.list && la.record.totalR === lb.record.totalR, "list=1 (pattern study): every trade with its entry details; normal results unchanged", JSON.stringify(L0[0])); }
  { const TQ = require(path.join(ROOT, "api/_trendlines.js")), a0 = TQ.scan(load("yahoo_GC.json"), load("yahoo_daily_GC.json"), { sym: "MGC=F", now: NOW, tfs: ["4H"], split: true });
    const a1 = TQ.scan(load("yahoo_GC.json"), load("yahoo_daily_GC.json"), { sym: "MGC=F", now: NOW, tfs: ["4H"], rules: { cost: 0.1 } }), a2 = TQ.scan(load("yahoo_GC.json"), load("yahoo_daily_GC.json"), { sym: "MGC=F", now: NOW, tfs: ["4H"] });
    ok(Math.abs(a1.record.totalR - (a2.record.totalR - 0.1 * a2.record.trades)) < 0.05 && a1.record.trades === a2.record.trades, "cost test: every trade gives up that much R", a1.record.totalR + " vs " + a2.record.totalR);
    ok(a0.split && a0.split.older.trades + a0.split.last12.trades === a0.record.trades && Math.abs(a0.split.older.totalR + a0.split.last12.totalR - a0.record.totalR) < 0.05 && JSON.stringify(a2.record) === JSON.stringify(TQ.scan(load("yahoo_GC.json"), load("yahoo_daily_GC.json"), { sym: "MGC=F", now: NOW, tfs: ["4H"] }).record), "split test: the older part and the last 12 months add up to the whole record; live record untouched", JSON.stringify([a0.split.older.trades, a0.split.last12.trades, a0.record.trades])); }
  const fsx = await call("api/trades.js", "/api/trades?stats=1&split=1&cost=0.05", fakeYahoo((x) => YF[x]));
  ok(fsx.status === 200 && fsx.body.test.split && fsx.body.test.cost === 0.05 && fsx.body.markets.every((m) => m.split && m.split.older && m.split.last12), "futures 2-year test: ?split=1 and ?cost= work", JSON.stringify(fsx.body.test));
  const ssx = await call("api/scan.js", "/api/scan?split=1&cost=0.1&years=0.5", fakeYahoo((x) => YF[x] || "AAPL"), AMZN_NOW * 1000);
  ok(ssx.status === 200 && ssx.body.split && ssx.body.split.last12 && ssx.body.test.cost === 0.1, "stocks test: ?split=1 and ?cost= work", JSON.stringify(ssx.body.test || ssx.body));
  const fs3 = await call("api/trades.js", "/api/trades?stats=1&roll=1&exit=tp", fakeYahoo((x) => YF[x]));
  const crude = fs3.body.markets.find((m) => m.sym === "MCL=F"), gold = fs3.body.markets.find((m) => m.sym === "MGC=F");
  ok(fs3.status === 200 && fs3.body.test.roll && fs3.body.test.exit === "tp" && crude.record && crude.rolls && crude.rolls.length > 20 && gold.record && !gold.rolls, "2-year test settings: roll=1 back-adjusts crude for contract switches, exit=tp takes profit at her S/R target", JSON.stringify({ rolls: crude.rolls && crude.rolls.length }));
  const T2 = require(path.join(ROOT, "api/_trendlines.js")), trail = T2.scan(load("yahoo_CL.json"), load("yahoo_daily_CL.json"), { sym: "MCL=F", now: NOW, tfs: ["4H"], all: true, rules: { exit: null } }), liveC = T2.scan(load("yahoo_CL.json"), load("yahoo_daily_CL.json"), { sym: "MCL=F", now: NOW, tfs: ["4H"], all: true });
  const tpRun = T2.scan(load("yahoo_CL.json"), load("yahoo_daily_CL.json"), { sym: "MCL=F", now: NOW, tfs: ["4H"], all: true, rules: { exit: "tp" } }), again = T2.scan(load("yahoo_CL.json"), load("yahoo_daily_CL.json"), { sym: "MCL=F", now: NOW, tfs: ["4H"], all: true });
  ok(tpRun.signals.some((x) => x.exitHow === "take profit") && !trail.signals.some((x) => x.exitHow === "take profit") && JSON.stringify(again.record) === JSON.stringify(liveC.record), "exit=tp only changes the test run (the live exit is untouched afterwards)");
  console.log("Her filters (on, like the live site)");
  const DAYs = 86400, mkDaily = (f) => Array.from({ length: 400 }, (_, i) => { const t = 1700000000 + i * DAYs, m = f(i); return { t, o: m, h: m + 1, l: m - 1, c: m }; });
  const upT = TLM.trendSeries(mkDaily((i) => 100 + i * 0.3 + 6 * Math.sin(i / 4)))(1700000000 + 399 * DAYs);
  const dnT = TLM.trendSeries(mkDaily((i) => 300 - i * 0.3 + 6 * Math.sin(i / 4)))(1700000000 + 399 * DAYs);
  const flT = TLM.trendSeries(mkDaily((i) => 100 + 6 * Math.sin(i / 4) + (i % 50 < 25 ? 3 : -3) * Math.sin(i / 9)))(1700000000 + 399 * DAYs);
  ok(upT.dir === "up" && dnT.dir === "down" && upT.from === "Weekly", "trend: higher highs + higher lows = up, lower highs + lower lows = down (Weekly first)", JSON.stringify([upT, dnT]));
  ok(TLM.trendSeries(mkDaily(() => 100))(1700000000 + 399 * DAYs).dir === null, "trend: no swings, no clear trend (no trades)", JSON.stringify(flT));
  let against = 0, fN = 0, bounces = 0, stockNonBreak = 0, futKinds = new Set();
  [["MGC=F", "GC", NOW], ["MCL=F", "CL", NOW], ["PL=F", "PL", NOW], ["AAPL", "AAPL", NOW], ["AMZN", "AMZN", AMZN_NOW]].forEach(([sym, f, now]) => {
    const tAt = TLM.trendSeries(TLM.hourly(load("yahoo_daily_" + f + ".json")).bars), mk = scanLive(load("yahoo_" + f + ".json"), load("yahoo_daily_" + f + ".json"), { sym, now, tfs: ["4H"], all: true });
    mk.signals.forEach((x) => {
      fN++;
      if (x.setup === "bounce") { bounces++; if (tAt(x.t).dir !== (x.dir === "long" ? "up" : "down")) against++; }
      if (/=F$/.test(sym)) futKinds.add(x.setup === "bounce" ? "bounce" : x.setup === "break & retest" ? "retest" : "break");
      else stockNonBreak += x.setup === "bounce" && tAt(x.t).dir !== (x.dir === "long" ? "up" : "down") ? 1 : 0; // stocks: her rules too (bounces only with the trend)
    });
    ok(mk.trend && "dir" in mk.trend, sym + ": the market says its trend now (" + (mk.trend.dir || "none") + (mk.trend.from ? ", " + mk.trend.from : "") + ")");
  });
  ok(fN > 0 && bounces > 0 && !against, "futures: every bounce goes with her top-down trend (none when it's choppy)", bounces + " bounces, " + against + " against");
  ok(futKinds.has("break") && futKinds.has("bounce"), "futures: all of her setups trade (breaks need no trend: they're reversals)", [...futKinds].join());
  ok(!stockNonBreak, "stocks: the same rules as futures (bounces only with the trend)", stockNonBreak + " against the trend");
  const once1 = scanLive(load("yahoo_GC.json"), load("yahoo_daily_GC.json"), { sym: "MGC=F", now: NOW, tfs: ["4H"], rules: { once: true } }).record, live1 = scanLive(load("yahoo_GC.json"), load("yahoo_daily_GC.json"), { sym: "MGC=F", now: NOW, tfs: ["4H"] }).record;
  ok(once1.trades <= live1.trades && scanLive(load("yahoo_GC.json"), load("yahoo_daily_GC.json"), { sym: "MGC=F", now: NOW, tfs: ["4H"] }).record.trades === live1.trades, "one attempt per trendline (not hers) is a test setting only", live1.trades + " / " + once1.trades);
  const must = TL.scan(...gcArgs(), { sym: "MGC=F", now: NOW, tfs: ["4H"], rules: { short: 0.05 } }).record;
  ok(must.trades < base.trades && TL.scan(...gcArgs(), { sym: "MGC=F", now: NOW, tfs: ["4H"] }).record.trades === base.trades, "?short=0.05 (taps must actually touch) is a test setting only: fewer trades, normal scan unchanged", base.trades + " → " + must.trades);
  const rk = require(path.join(ROOT, "api/scan.js")).ranks;
  const fakeRecs = Array.from({ length: 14 }, (_, i) => ({ sym: "S" + i, trades: i % 5 === 0 ? 2 : 4, wins: 2, totalR: 7 - i }));
  const top = rk(fakeRecs);
  ok(top.length === 5 && top.map((x) => x.sym).join() === "S1,S2,S3,S4,S6" && top.every((x) => x.trades >= 3 && x.totalR > 0), "respects-trendlines list: best total R first, 3+ trades and positive only, at most 10", top.map((x) => x.sym).join());
  ok(rk(Array.from({ length: 30 }, (_, i) => ({ sym: "T" + i, trades: 5, wins: 3, totalR: 30 - i }))).length === 10, "respects-trendlines list stops at 10");
  const amzRec = B.markets[0].record || {};
  ok(Array.isArray(B.ranks) && B.ranks.length === (amzRec.trades >= 3 && amzRec.totalR > 0 ? 10 : 0), "the scan sends the respects-trendlines list", (B.ranks || []).length + " " + amzRec.totalR);
  // News: big US events (High impact) plus the crude oil inventory report; other countries and holidays left out.
  const cal = load("ff_calendar.json"), nr = await call("api/news.js", "/api/news", async () => ({ ok: true, status: 200, json: async () => cal }));
  // Earnings (Nasdaq calendar): rows for the stocks we scan, with before open / after close.
  const E = require(path.join(ROOT, "api/earnings.js")), ecal = load("nasdaq_earnings.json");
  const ep = E.pick(ecal, "2026-11-12", new Set(["CSCO", "BN", "BNT", "ZZZ"]));
  ok(ep.length === 3 && ep.find((x) => x.sym === "CSCO").when === "after close" && ep.find((x) => x.sym === "BN").when === "before open" && ep.find((x) => x.sym === "BNT").when === "" && ep.every((x) => x.date === "2026-11-12"), "earnings calendar: only our stocks, with before open / after close", JSON.stringify(ep));
  ok(E.days(Date.UTC(2026, 10, 14, 15)).every((d) => ![0, 6].includes(new Date(d + "T12:00:00Z").getUTCDay())) && E.days(Date.UTC(2026, 10, 14, 15))[0] === "2026-11-16", "earnings: looks ahead 2 weeks of weekdays (New York dates)");
  ok(E.pick({}, "2026-11-12", new Set(["CSCO"])).length === 0, "earnings: a bad calendar day gives no rows (no crash)");
  ok(nr.status === 200 && nr.body.events.map((e) => e.title).join("|") === "Core CPI m/m|CPI m/m|Unemployment Claims|Crude Oil Inventories|PPI m/m" && nr.body.events.find((e) => e.crude).title === "Crude Oil Inventories" &&
    nr.body.events.find((e) => e.title === "CPI m/m").level === "big" && nr.body.events.find((e) => e.title === "Unemployment Claims").level === "moderate" && nr.body.events.find((e) => e.crude).level === "big",
    "news keeps big and moderate US releases (rated Big / Moderate) and the crude oil inventory report (crude-only, Big)", nr.body.events.map((e) => e.title).join("|"));
  const nf = await call("api/news.js", "/api/news", async () => ({ ok: false, status: 500 }));
  ok(nf.status === 200 && nf.body.events.length === 0, "if the calendar is down, the site just shows no news warnings");
  NEWS = nr.body;
  const ar = full_aapl_record();
  ok(B.record && B.record.stocks === U.length - 2 && B.record.trades === ar.trades * (U.length - 2) && Math.abs(B.record.totalR - ar.totalR * (U.length - 2)) < 0.01 && B.record.best.length === 5 && B.record.worst.length === 5 && Math.abs(B.record.winSum - ar.winSum * (U.length - 2)) < 0.05 && B.record.nWin === ar.nWin * (U.length - 2),
    "stock track record adds up every scanned stock (with best and worst 5)", JSON.stringify({ stocks: B.record.stocks, trades: B.record.trades, totalR: B.record.totalR }));
  return B;
}

const OPT_NOW = Date.UTC(2026, 10, 10, 1); // when the saved AAPL chain was taken
async function optionsTests() {
  console.log("Option contracts");
  const { pick } = require(path.join(ROOT, "api/_options.js"));
  const chain = JSON.parse(fs.readFileSync(fx("cboe_AAPL.json")));
  const L = pick(chain, { dir: "long", entry: 350, stop: 340, target: 375 }, OPT_NOW), S = pick(chain, { dir: "short", entry: 350, stop: 358, target: null }, OPT_NOW);
  ok(L.contracts.length === 1 && S.contracts.length === 1, "one contract (the best) for a long and for a short", L.contracts.length + "/" + S.contracts.length);
  ok(L.contracts.every((c) => c.type === "call" && c.delta > 0) && S.contracts.every((c) => c.type === "put" && c.delta < 0), "calls for longs, puts for shorts");
  const all = L.contracts.concat(S.contracts);
  ok(all.every((c) => c.dte >= 21 && c.dte <= 75), "21-75 days to expiry");
  ok(all.every((c) => Math.abs(c.delta) >= 0.45 && Math.abs(c.delta) <= 0.75), "delta 0.45-0.75");
  ok(all.every((c) => c.oi >= 100 && c.spreadPct <= 10 && c.bid > 0 && c.ask > c.bid), "open interest 100+, spread under 10%");
  ok(all.every((c) => typeof c.theta === "number" && c.theta < 0 && typeof c.volume === "number"), "contracts include theta (time decay per day) and volume");
  ok(all.every((c) => c.atTargetPct > 0 && c.atStopPct < 0 && c.cost === Math.round(c.mid * 100)), "gains at target, loses at stop, cost is 100 shares");
  { // Backup source: Nasdaq's chain (no greeks) turned into Cboe's shape, greeks worked out from each price.
    const O = require(path.join(ROOT, "api/_options.js")), nowN = Date.UTC(2026, 10, 25, 20);
    const ch = O.fromNasdaq(load("nasdaq_HOOD.json"), "HOOD", nowN), best = O.pick(ch, { dir: "short", entry: 67.54, stop: 71.38 }, nowN).contracts[0];
    ok(ch.data.current_price === 66.005 && ch.data.options.length === 6 && best && best.contract === "HOOD270115P00070000" && best.delta < -0.45 && best.delta > -0.75 && best.oi === 9233 && best.iv > 50, "option backup: Nasdaq's chain picks HOOD's Jan 15 $70 put with the same rules (greeks worked out)", JSON.stringify(best)); }
  ok(S.target === 334 && S.targetIsDefault, "no target on the callout: uses 2R");
  ok(L.contracts[0].contract === "AAPL261218C00350000", "AAPL long 350 to 375: best pick is the Dec 18 350 call", L.contracts[0].contract);
  const none = pick(chain, { dir: "long", entry: 350, stop: 340, target: 375 }, Date.UTC(2027, 5, 1));
  ok(none.contracts.length === 0 && /21-75 days/.test(none.note), "explains when nothing qualifies");

  const handler = require(path.join(ROOT, "api/options.js")), saved = global.fetch, realNow = Date.now;
  const call = (url) => new Promise((r) => { const res = { statusCode: 200, setHeader() {}, end(b) { r({ status: res.statusCode, body: JSON.parse(b) }); } }; handler({ method: "GET", url }, res); });
  global.fetch = async (u) => (String(u).includes("/AAPL.json") ? { ok: true, status: 200, json: async () => chain } : { ok: false, status: 403 });
  Date.now = () => OPT_NOW;
  const a = await call("/api/options?sym=AAPL&dir=long&entry=350&stop=340&target=375");
  const f = await call("/api/options?sym=GC%3DF&dir=long&entry=4000&stop=3900");
  const z = await call("/api/options?sym=ZZZZ&dir=long&entry=10&stop=9");
  global.fetch = saved; Date.now = realNow;
  ok(a.status === 200 && a.body.contracts.length === 1, "options API returns the best contract");
  ok(f.status === 400 && /futures/.test(f.body.error), "options API turns away futures");
  ok(z.status === 404 && /No listed options/.test(z.body.error), "options API explains a stock with no options");
  { // Saving CPU: the same option request within 15 minutes is answered from the database (no new chain).
    const kv = new Map(); let chains = 0;
    global.fetch = async (u, o) => { u = String(u);
      if (u.startsWith("https://kv.test/pipeline")) { const out = JSON.parse(o.body).map(([c, k, v]) => ({ result: c === "GET" ? (kv.has(k) ? kv.get(k) : null) : (kv.set(k, v), "OK") })); return { ok: true, status: 200, json: async () => out }; }
      chains++; if (/cboe/.test(u)) throw new Error("blocked"); return { ok: true, status: 200, json: async () => load("nasdaq_HOOD.json") }; };
    process.env.KV_REST_API_URL = "https://kv.test"; process.env.KV_REST_API_TOKEN = "t"; Date.now = () => Date.UTC(2026, 10, 25, 20);
    const c1 = await call("/api/options?sym=HOOD&dir=short&entry=67.54&stop=71.38"), n1 = chains, c2 = await call("/api/options?sym=HOOD&dir=short&entry=67.54&stop=71.38");
    delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN; global.fetch = saved; Date.now = realNow;
    ok(c1.status === 200 && c2.status === 200 && chains === n1 && c2.body.contracts[0].contract === c1.body.contracts[0].contract, "saving CPU: a repeat option lookup within 15 minutes comes from the database", "chain fetches " + n1 + " then " + chains); }
  { // Saving CPU: a repeat Look up of the same symbol comes from the database (no rescan).
    const kv = new Map(); let yahoo = 0;
    const TR = require(path.join(ROOT, "api/trades.js")), tcall = (url) => new Promise((r) => { const res = { statusCode: 200, setHeader() {}, end(b) { r({ status: res.statusCode, body: JSON.parse(b) }); } }; TR({ method: "GET", url }, res); });
    global.fetch = async (u, o) => { u = String(u);
      if (u.startsWith("https://kv.test/pipeline")) { const out = JSON.parse(o.body).map(([c, k, v]) => ({ result: c === "GET" ? (kv.has(k) ? kv.get(k) : null) : (kv.set(k, v), "OK") })); return { ok: true, status: 200, json: async () => out }; }
      yahoo++; return { ok: true, status: 200, json: async () => load(/interval=1d/.test(u) ? "yahoo_daily_AAPL.json" : "yahoo_AAPL.json") }; };
    process.env.KV_REST_API_URL = "https://kv.test"; process.env.KV_REST_API_TOKEN = "t";
    const l1 = await tcall("/api/trades?s=AAPL&tf=4H&look=1"), n1 = yahoo, l2 = await tcall("/api/trades?s=AAPL&tf=4H&look=1");
    delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN; global.fetch = saved;
    ok(l1.status === 200 && l2.status === 200 && n1 > 0 && yahoo === n1 && l2.body.markets[0].sym === "AAPL", "saving CPU: a repeat Look up comes from the database (no rescan)", "Yahoo fetches " + n1 + " then " + yahoo); }
  ok(!fs.existsSync(path.join(ROOT, ".github/workflows/stats.yml")) && !fs.existsSync(path.join(ROOT, "scripts/stats2y.js")), "nothing runs on GitHub Actions: the 2-year numbers are worked out on Vercel when the saved ones run out (kept a week)");
  { // Back on Vercel: no alert job on GitHub (GitHub's Actions terms), and saved scans are keyed by the last 4-hour candle close.
    const HRc = require(path.join(ROOT, "api/_hours.js")), at = (iso) => new Date(HRc.lastClose(false, Date.parse(iso)) * 1000).toISOString(), atF = (iso) => new Date(HRc.lastClose(true, Date.parse(iso)) * 1000).toISOString();
    ok(!fs.existsSync(path.join(ROOT, ".github/workflows/notify.yml")) && !fs.existsSync(path.join(ROOT, ".github/workflows/keepalive.yml")) && !fs.existsSync(path.join(ROOT, "scripts/notify-job.js")), "the alert check no longer runs on GitHub (no notify or keep-active workflow)");
    // Wed Dec 2 2026, New York is UTC-5: 1:30 PM = 18:30Z, 4:00 PM = 21:00Z.
    ok(at("2026-12-02T18:31:00Z") === "2026-12-01T21:00:00.000Z" && at("2026-12-02T18:33:00Z") === "2026-12-02T18:30:00.000Z" && at("2026-12-02T20:59:00Z") === "2026-12-02T18:30:00.000Z" && at("2026-12-02T21:05:00Z") === "2026-12-02T21:00:00.000Z" && at("2026-12-05T15:00:00Z") === "2026-12-04T21:00:00.000Z",
      "stocks: the last candle close is 1:30 or 4:00 PM New York, 2 minutes late; over the weekend it stays Friday's 4:00 PM", [at("2026-12-02T18:31:00Z"), at("2026-12-02T18:33:00Z"), at("2026-12-05T15:00:00Z")].join(" "));
    ok(atF("2026-12-03T03:05:00Z") === "2026-12-03T03:00:00.000Z" && atF("2026-12-02T22:30:00Z") === "2026-12-02T22:00:00.000Z" && atF("2026-12-02T19:10:00Z") === "2026-12-02T19:00:00.000Z" && atF("2026-12-05T15:00:00Z") === "2026-12-04T22:00:00.000Z",
      "futures: the last candle close is 10 PM, 2 AM, 6 AM, 10 AM, 2 PM or 5 PM New York; over the weekend it stays Friday's 5 PM", [atF("2026-12-03T03:05:00Z"), atF("2026-12-02T22:30:00Z"), atF("2026-12-05T15:00:00Z")].join(" "));
    const scSrc = fs.readFileSync(path.join(ROOT, "api/scan.js"), "utf8"), trSrc = fs.readFileSync(path.join(ROOT, "api/trades.js"), "utf8");
    ok(/"tf:cache:scan3:" \+ tfs\.join\(","\) \+ ":" \+ \(tfs\.includes\("1H"\) \? HRS\.closesKey\(tfs\) : HRS\.lastClose\(false\)\)/.test(scSrc) && /"tf:cache:t3:" \+ list\.join\(","\).*H\.closesKey\(tfs\)/.test(trSrc), "saving CPU: each market is scanned once per 4-hour candle (saved scans keyed by the last close)"); }
  { const vj = JSON.parse(fs.readFileSync(path.join(ROOT, "vercel.json"), "utf8"));
    ok(/git diff --quiet HEAD\^ HEAD/.test(vj.ignoreCommand || "") && /exclude\)tests/.test(vj.ignoreCommand) && vj.functions && vj.functions["api/scan.js"], "saving CPU: Vercel skips rebuilding when only tests or notes change (vercel.json kept)"); }
  { // Cboe down: the options API falls back to Nasdaq's chain.
    let asked = "";
    global.fetch = async (u) => { u = String(u); if (/cboe/.test(u)) throw new Error("blocked"); asked = u; return { ok: true, status: 200, json: async () => load("nasdaq_HOOD.json") }; };
    Date.now = () => Date.UTC(2026, 10, 25, 20);
    const h = await call("/api/options?sym=HOOD&dir=short&entry=67.54&stop=71.38");
    global.fetch = saved; Date.now = realNow;
    ok(h.status === 200 && h.body.contracts[0] && h.body.contracts[0].contract === "HOOD270115P00070000" && /api\.nasdaq\.com\/api\/quote\/HOOD\/option-chain/.test(asked), "options API: when Cboe's feed fails, Nasdaq's chain gives the best contract", JSON.stringify(h.body).slice(0, 200)); }
  return a.body;
}

// Opens the collapsed "Get In Now" list on the Callouts tab, if it's closed.
async function openFolds(page) {
  // Each click redraws the list, so click the first closed one until none are left.
  for (let n = 0; n < 5 && (await page.locator("[data-fold][aria-expanded=false]").count()); n++) await page.locator("[data-fold][aria-expanded=false]").first().click();
}

async function pageTests(browser, body, optBody, scanBody) {
  console.log("Page");
  // The saved futures have no live callout at that moment, so make Micro Gold's newest one live, fired an hour ago.
  body = JSON.parse(JSON.stringify(body));
  const T2 = require(path.join(ROOT, "api/_trendlines.js")), chartOf = (f, sym, sig, now) => T2.scan(load("yahoo_" + f + ".json"), load("yahoo_daily_" + f + ".json"), { sym, all: true, now }).signals.find((x) => x.t === sig.t && x.setup === sig.setup && x.tf === sig.tf).chart;
  const mgcSig0 = body.markets.find((m) => m.sym === "MGC=F").signals[0];
  ok(mgcSig0.status === "open" || mgcSig0.chart === null, "charts aren't sent for callouts the page can't show (smaller download)");
  // (charts are only sent for live callouts, so attach this one's chart before making it live)
  Object.assign(mgcSig0, { chart: chartOf("GC", "MGC=F", mgcSig0, NOW), status: "open", nowR: 0.1, liveThrough: false, t: NOW - 3600 });
  const page = await browser.newPage({ viewport: { width: 390, height: 900 } }), errors = [], asked = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/api/trades**", (r) => { asked.push(decodeURIComponent(r.request().url())); r.fulfill({ json: body }); });
  let scanJson = { at: Date.now(), scanned: 108, failed: ["NIO", "PDD"], markets: [] };
  await page.route("**/api/scan**", (r) => r.fulfill({ json: scanJson }));
  await page.route("**/api/news**", (r) => r.fulfill({ json: NEWS }));
  await page.route("**/api/earnings**", (r) => r.fulfill({ json: EARN }));
  await page.clock.setFixedTime(NOW * 1000); // the browser's "now" = when the saved data was taken
  await page.goto("http://127.0.0.1:" + PORT + "/");
  await page.waitForFunction(() => /Updated/.test(document.getElementById("sub").textContent), null, { timeout: 8000 }).catch(() => {});
  const trk = (await page.locator(".trk").textContent());
  ok(await page.evaluate(() => { const f = document.getElementById("out").firstElementChild; return f.classList.contains("trk") || (f.classList.contains("mstrip") && f.nextElementSibling.classList.contains("trk")); }), "the Live record box is at the top (under the futures strip)");
  ok(/^Live record: futures/.test(trk) && !/Track record|2 years|stocks/.test(trk), "futures tab shows the futures Live record only (the 2-year track record box is gone)", trk.slice(0, 160));
  const callTxt = await page.locator("#out").textContent();
  ok((await page.locator("[data-fold=live]").textContent()).includes("Get In Now (") && !/Live callouts|Waiting for a safety line|Skipped/.test(callTxt), "Callouts shows only \"Trades to get into now\": no Live callouts, Waiting or Skipped lists");
  ok((await page.locator(".cl").count()) === (await page.locator(".cl .st", { hasText: "GET IN NOW" }).count()), "every card on Callouts is a trade you can get into now");
  ok((await page.locator("[data-fold=live][aria-expanded=true]").count()) === 1 && (await page.locator(".gi.row").count()) === 0, "Live callouts starts open, with no green get-in boxes");
  await page.click("[data-fold=live]");
  ok((await page.locator("[data-fold=live][aria-expanded=false]").count()) === 1 && (await page.evaluate(() => localStorage.getItem("tl:liveOpen"))) === "false", "its button closes it, and the choice is remembered");
  await page.click("[data-fold=live]");
  await openFolds(page);
  ok((await page.locator("#kinds button").allTextContents()).join() === "Futures,Stocks", "only Futures and Stocks chips (no All)");
  ok((await page.locator(".foot").count()) === 0 && !/Callouts are made by a computer/.test(await page.textContent("body")), "no explanation text at the bottom of the page");
  ok((await page.locator("[data-fold=done]").count()) === 0 && !/Finished/.test(await page.locator("#out").textContent()), "no Finished list (closed trades only count in the track record)");
  ok((await page.locator(".cl .note", { hasText: "Size:" }).count()) === 0, "no position size until you enter an account size");
  await page.evaluate(() => { document.getElementById("mine").open = true; }); // settings are tucked in a closed box
  await page.fill("#acct", "10,000"); await page.fill("#riskP", "1"); await page.click("#sizeF button");
  const mgcLive = body.markets.find((m) => m.sym === "MGC=F").signals[0], perC = mgcLive.risk * 10, nC = Math.floor(100 / perC);
  const sizeTxt = await page.locator(".cl", { has: page.locator(".sym", { hasText: /^MGC$/ }) }).first().locator(".note", { hasText: "Size:" }).textContent();
  ok(nC >= 1 ? sizeTxt.includes("Size: " + nC + " micro contract") : sizeTxt.includes("more than your 1%"), "position size: $10,000 at 1% sets how many micro contracts", sizeTxt + " (risk/contract $" + perC.toFixed(0) + ")");
  ok((await page.evaluate(() => localStorage.getItem("tl:acct"))) === "10000", "account size is saved on the phone");
  // Callout boxes start collapsed: summary only. Tap to open everything, tap again to close.
  ok((await page.locator(".cl[aria-expanded=false]").count()) === (await page.locator(".cl").count()) && (await page.locator(".cl .gr").count()) === 0 && (await page.locator(".cl .mini", { hasText: "Stop order" }).count()) >= 1,
    "callout boxes start collapsed, showing entry, stop order and result in one line");
  const cbH = await page.locator(".cl.sm").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
  ok(cbH.length >= 1 && cbH.every((h) => h < 145), "collapsed callout boxes are compact (under 145px on a phone, with a news/market line)", cbH.map(Math.round).join(","));
  ok((await page.locator(".cl.sm .nm").count()) === 0 && (await page.locator(".cl.sm .tag", { hasText: /^(bounce|3-touch break|2-touch break|break & retest)$/ }).count()) === 0, "collapsed boxes leave the setup name and market line for the opened view");
  const mgcBox = page.locator(".cl", { has: page.locator(".sym", { hasText: /^MGC$/ }) }).first();
  const shut = await mgcBox.evaluate((e) => e.getBoundingClientRect().height);
  await mgcBox.locator(".sym").click();
  const opened = await mgcBox.evaluate((e) => e.getBoundingClientRect().height);
  ok((await mgcBox.getAttribute("aria-expanded")) === "true" && opened > shut * 2 && (await mgcBox.locator("svg").count()) >= 1, "tapping a box opens the full details and chart", Math.round(shut) + " → " + Math.round(opened) + "px");
  { const dl = await page.locator(".cl .sec", { hasText: "Draw the lines" }).first().textContent().catch(() => "");
    ok(/Action line\s*A .*candle, (high|low) [\d,.]+\s*B .*candle, (high|low) [\d,.]+/.test(dl) && /Safety line\s*(A |the same line)/.test(dl), "callouts: where to put point A and point B (candle and price) for the action line and the safety line", dl.slice(0, 300)); }
  ok(/Entry[\d,.]+\w{3}, \w{3} \d+, \d+:\d\d (AM|PM) CT \w+ candle/.test(await page.locator(".cl .gr").first().textContent()), "callouts: the entry box says which candle the entry was (date and time it opened)", await page.locator(".cl .gr").first().textContent());
  ok((await page.locator(".cl .gr", { hasText: "Stop now" }).count()) >= 1 && (await page.locator(".cl .sec .pr", { hasText: /Stop Loss|Take Profit 1\.0/ }).count()) >= 1 && (await page.locator(".cl .sec .sh", { hasText: "Exit plan" }).count()) >= 1 && (await page.locator(".cl .sec .sh", { hasText: "Why this trade" }).count()) >= 1, "live cards: the numbers, then an Exit plan (Stop Loss: the trailing stop price) and Why this trade");
  const mgcTxt = await page.locator(".cl", { has: page.locator(".sym", { hasText: /^MGC$/ }) }).first().textContent();
  ok(mgcTxt.includes("Opens 6:00 PM"), "Monday 5:48 PM: futures card says the market is in its daily break", mgcTxt.slice(0, 300));
  ok(/⚠ Big: Tue 7:30 AM CT Core CPI m\/m \+1/.test(mgcTxt) && !/Crude Oil Inventories/.test(mgcTxt), "caution line: Big: CPI tomorrow morning, how many more, and no crude report on gold", mgcTxt.slice(0, 400));
  const cauH = await page.locator(".cl .cau").first().evaluate((e) => [e.getBoundingClientRect().height, getComputedStyle(e).whiteSpace]);
  ok(cauH[0] < 22 && cauH[1] === "nowrap", "the caution and the news are all on one line", cauH.join());
  const hrs = await page.evaluate(() => [
    ["Sat noon", new Date("2026-11-14T17:00:00Z")], ["Wed 10 AM", new Date("2026-11-11T15:00:00Z")], ["Wed 5:30 PM", new Date("2026-11-11T22:30:00Z")],
    ["Fri 5:30 PM", new Date("2026-11-13T22:30:00Z")], ["Tue 8 AM", new Date("2026-11-10T13:00:00Z")]].map(([n, d]) => n + ": " + (closedUntil("futures", d) || "open") + " / " + (closedUntil("stocks", d) || "open")));
  ok(hrs.join("; ") === "Sat noon: Sun 6:00 PM / Mon 9:30 AM; Wed 10 AM: open / open; Wed 5:30 PM: 6:00 PM / Thu 9:30 AM; Fri 5:30 PM: Sun 6:00 PM / Mon 9:30 AM; Tue 8 AM: open / 9:30 AM",
    "market hours: futures Sun 6 PM - Fri 5 PM with a 5-6 PM break; stocks 9:30 AM - 4 PM weekdays", hrs.join("; "));
  const fut = await page.locator(".cl .st", { hasText: "GET IN NOW" }).allTextContents();
  ok(fut.length >= 1 && fut.every((x) => /GET IN NOW: (BUY|SELL) [A-Z]+ near/.test(x)), "futures cards say GET IN NOW: BUY or SELL (no calls or puts)", fut.join(","));
  ok((await page.locator(".cl").count()) >= 1, "callout cards render", await page.locator(".cl").count());
  ok((await page.locator(".cl .tag", { hasText: /^(A\+ · 4|B · 3)\/4$/ }).count()) === (await page.locator(".cl").count()), "every card shows how many checklist rules it passes (3/4 or 4/4)");
  ok((await page.locator(".cl.sm .tag", { hasText: /^(4H|1H)$/ }).count()) === 0, "closed callout boxes skip the 4H tag (every callout is on the 4-hour chart), keeping the box compact");
  ok((await page.locator(".cl", { hasText: /(Monthly|Weekly|Daily|4-hour|1-hour)<?\/?b?>? ?line|line \(from/ }).count()) >= 1, "cards name the line's timeframe");
  ok(/no data for ZZZ/.test(await page.textContent("#sub")), "header names symbols with no data");
  ok(/scanned 108 stocks/.test(await page.textContent("#sub")), "header shows how many stocks were scanned");
  ok(asked.length && asked[0].includes("s=MGC=F,MCL=F,MHG=F") && asked[0].includes("tf=4H"), "page asks for Micro Gold, Crude and Copper on the 4-hour chart", asked[0]);
  ok((await page.locator("#tfSw").count()) === 0 && !/1-hour|Both/.test(await page.textContent("#mine")) && !/4-hour chart/.test(await page.locator(".trk").textContent()), "no chart switch: the 4-hour chart is just the standard (not shown)");
  const syms = await page.locator(".cl .sym").allTextContents();
  ok(syms.includes("MGC") && !syms.some((x) => x.includes("=F")), "futures show as MGC and MCL, without Yahoo's =F", syms.join(","));
  ok(!/=F/.test(await page.textContent("#mkList")), "your-markets list shows MGC, MCL without =F");
  ok(/Risk[\d.,]+\$[\d,]+ \/ micro/.test(await page.locator(".cl", { has: page.locator(".sym", { hasText: /^MGC$/ }) }).first().textContent()), "Micro Gold callout shows risk per contract");
  // TradingView: a link on every card to the same market and chart, and the lines as points and a Pine Script.
  ok((await page.locator("a[href*='tradingview.com']").count()) === 0, "no TradingView links on the cards");
  const mgc = page.locator(".cl", { has: page.locator(".sym", { hasText: /^MGC$/ }) }).first();
  ok((await page.locator("[data-tvl], .tvp, textarea").count()) === 0 && !/Lines for TradingView/.test(await page.textContent("#out")), "no Lines for TradingView panel on the cards");
  ok((await page.locator("[data-tab=journal], [data-took]").count()) === 0, "no Journal tab or \"I took this trade\" button");
  await page.click("[data-tab=calls]");
  await mgc.locator(".chart svg").click();
  ok((await mgc.getAttribute("aria-expanded")) === "true", "tapping the chart doesn't close the box");
  await mgc.locator(".top").click();
  ok((await mgc.getAttribute("aria-expanded")) === "false" && (await page.locator(".cl svg").count()) === 0, "tapping the top of an open box closes it");
  await page.locator(".cl").first().click();
  ok((await page.locator(".cl svg line").count()) > 50, "tapping a callout opens its chart");
  ok((await page.locator(".cl .lns .lnr:visible").count()) === 0 && (await page.locator(".cl .fh").count()) >= 2, "the long lists (S/R levels, taps, every line) start folded");
  await page.evaluate(() => { window.__keep = document.querySelector("#out > *"); });
  await page.locator(".cl .fh", { hasText: "Every line" }).first().click();
  ok(await page.evaluate(() => window.__keep === document.querySelector("#out > *") && !document.getElementById("out").classList.contains("anim")), "opening a fold row doesn't redraw the page (no blink)");
  ok((await page.locator(".cl .lns .lnr").count()) >= 3 && (await page.locator(".cl .lns .lnr.now").count()) === 1 && (await page.locator(".cl .lns .tag", { hasText: "action" }).count()) === 1, "under the chart: every line on the market, with price now and the action line marked");
  ok((await page.locator(".cl .zsw .btn").allTextContents()).length === 3, "three chart choices: the callout's chart, 3 months, 2 years");
  await page.click(".cl [data-mode=zoom]");
  ok((await page.locator(".cl svg[aria-label^='Daily chart, 2 years']").count()) === 1, "2 years: daily candles with every line");
  await page.click(".cl [data-mode=mid]");
  ok((await page.locator(".cl svg[aria-label^='4-hour chart, 3 months']").count()) === 1, "3 months: 4-hour candles with the Daily and 4-hour lines");
  await page.click(".cl [data-mode='']");
  ok((await page.locator(".cl svg[aria-label*='3 months'], .cl svg[aria-label*='2 years']").count()) === 0 && (await page.locator(".cl svg").count()) === 1, "and back to the callout's chart; switching doesn't close it");
  ok((await page.locator(".cl svg line[stroke='#1fa463']").count()) + (await page.locator(".cl svg line[stroke='#d64545']").count()) >= 2, "the chart draws her green rising and red falling lines");
  await page.click("[data-tab=watch]"); await page.click("[data-k=stocks]");
  ok(!(await page.locator("#onlyGood").count()), "no stocks filter checkbox (the Respects trendlines list replaces it)");
  await page.click("[data-k=futures]");
  await page.click("[data-tab=rules]");
  ok(!(await page.locator("#mine").isVisible()), "the rules tab has no add-symbol/settings box at the bottom");
  await page.click("[data-tab=watch]"); await page.click("[data-k=stocks]");
  const awayTxt = await page.locator(".c", { has: page.locator(".sym", { hasText: /^AMZN$/ }) }).first().locator(".wl2 span", { hasText: "away" }).first().textContent();
  const aw0 = body.markets.find((m) => m.sym === "AMZN"), wantAway = "$" + Math.abs(aw0.price - aw0.watch[0].lineNow).toFixed(2) + " away";
  let lookAsk = "";
  await page.route("**/api/trades**look=1**", (r) => { lookAsk = decodeURIComponent(r.request().url()); r.fulfill({ json: { at: Date.now(), markets: [lookBody.markets ? lookBody.markets[0] : lookBody] } }); });
  await page.fill("#lookIn", "aapl"); await page.press("#lookIn", "Enter");
  await page.waitForSelector(".wc .sym:text('AAPL') >> xpath=ancestor::article//svg", { timeout: 5000 }).catch(() => {});
  const lkCard = page.locator("article.wc", { has: page.locator("[data-lookx]") });
  await lkCard.locator(".fh", { hasText: "Every line" }).first().click().catch(() => {});
  ok(/s=AAPL&tf=4H&look=1/.test(lookAsk) && (await lkCard.locator(".chart svg").count()) === 1 && /Nearest: (Rising|Falling) /.test(await lkCard.textContent()) && (await lkCard.locator(".lns .lnr").count()) >= 2, "Look up: any stock shows its chart, nearest line and every line", lookAsk);
  await lkCard.locator("[data-lookx]").last().click();
  ok((await page.locator("[data-lookx]").count()) === 0 && (await page.locator("#lookIn").count()) === 1, "Look up: Close removes it, the box stays");
  await page.unroute("**/api/trades**look=1**");
  const amzT = body.markets.find((m) => m.sym === "AMZN").trend;
  ok(new RegExp(amzT && amzT.dir ? "Trend (↑ up|↓ down) \\((Weekly|Daily)\\)" : "No clear trend: no trades").test(await page.locator(".c", { has: page.locator(".sym", { hasText: /^AMZN$/ }) }).first().textContent()), "watch boxes show her top-down trend");
  ok(/⚠ Big: Earnings Thu, Nov 12 after close/.test(await page.locator(".c", { has: page.locator(".sym", { hasText: /^AMZN$/ }) }).first().textContent()), "stocks show an earnings warning (AMZN reports Thu after close)");
  ok(!/Earnings/.test(await page.locator(".c", { has: page.locator(".sym", { hasText: /^AAPL$/ }) }).first().textContent().catch(() => "")), "no earnings warning when none is coming");
  ok(awayTxt.trim() === wantAway, "watch list shows the distance in price only (AMZN)", awayTxt + " vs " + wantAway);
  // Lines about to become A+ get a tag and sort right after A+ lines.
  const soon = await page.evaluate(() => [soonAplus({ grade: "B", days: 18, checks: { taps: true, angle: true, history: false } }), soonAplus({ grade: "B", days: 10, checks: { taps: true, angle: true, history: false } }),
    soonAplus({ grade: "B", days: 19, checks: { taps: true, angle: false, history: false } }), soonAplus({ grade: "A+", days: 30, checks: { taps: true, angle: true, history: true } })]);
  ok(JSON.stringify(soon) === "[3,null,null,null]", "\"A+ in N days\" only for lines missing just the 3 weeks, within a week of it", JSON.stringify(soon));
  const wb = JSON.parse(JSON.stringify(body)), am = wb.markets.find((m) => m.sym === "AMZN");
  am.watch = [{ ...am.watch[0], grade: "B", passed: 3, days: 17, checks: { taps: true, spacing: true, angle: true, history: false }, dist: 0.2, key: "x1", lineTF: "Daily", lineNow: +(am.price * 1.03).toFixed(2) },
    { ...am.watch[0], grade: "B", passed: 3, days: 9, checks: { taps: true, spacing: true, angle: true, history: false }, dist: 0.1, key: "x2", lineTF: "4-hour", lineNow: +(am.price * 1.001).toFixed(2) }, { ...am.watch[0], lineNow: +(am.price * 0.99).toFixed(2) }];
  await page.unroute("**/api/trades**"); await page.route("**/api/trades**", (r) => r.fulfill({ json: wb }));
  await page.reload(); await page.waitForFunction(() => /Updated/.test(document.getElementById("sub").textContent));
  await page.click("[data-tab=watch]"); await page.click("[data-k=stocks]");
  const amzAway = await page.locator("#out article.c", { has: page.locator(".sym", { hasText: /^AMZN$/ }) }).evaluateAll((els) => els.map((e) => Number((e.querySelector(".wl2 span:last-child").textContent.match(/\$([\d,.]+) away/) || [0, "NaN"])[1].replace(/,/g, ""))));
  ok(amzAway.length === 3 && amzAway[0] < amzAway[1] && amzAway[1] < amzAway[2] && (await page.locator("#out .tag", { hasText: "A+ in 4 days" }).count()) === 1, "watch list: closest to price first (\"A+ in 4 days\" still tagged)", amzAway.join());
  // Stocks watch list: top 5, then a button for the rest. Futures: no button.
  const many = JSON.parse(JSON.stringify(body)), amz = many.markets.find((m) => m.sym === "AMZN");
  amz.watch = Array.from({ length: 8 }, (_, k) => ({ ...amz.watch[0], key: "k" + k, dist: 0.1 * (k + 1) }));
  await page.unroute("**/api/trades**"); await page.route("**/api/trades**", (r) => r.fulfill({ json: many }));
  await page.reload(); await page.waitForFunction(() => /Updated/.test(document.getElementById("sub").textContent));
  await page.click("[data-tab=watch]"); await page.click("[data-k=stocks]");
  const hs = await page.locator("#out article.wc").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
  ok(hs.length === 5 && hs.every((h) => h < 215), "watch-list boxes are compact (under 215px tall on a phone, with points A and B, a news/market line and Show chart)", hs.map(Math.round).join(","));
  ok((await page.locator("#out article.wc .wl3.warn").count()) === 0 && (await page.locator("#out article.wc .ck").count()) === 0, "A+ watch boxes show no \"Missing\" note and no long checklist");
  ok((await page.locator("#out article.c").count()) === 5 && (await page.locator("[data-wall]").textContent()) === "Show all 8", "stocks watch list shows the top 5 with a \"Show all 8\" button");
  await page.click("[data-wall]");
  ok((await page.locator("#out article.c").count()) === 8 && (await page.locator("[data-wall]").textContent()).startsWith("Show only the top 5"), "Show all opens the rest, and the button shrinks it back");
  await page.click("[data-wall]");
  ok((await page.locator("#out article.c").count()) === 5, "back to 5");
  await page.click("[data-k=futures]");
  ok((await page.locator("[data-wall]").count()) === 0, "futures watch list has no show-all button");
  const futSyms = await page.locator("#out article.wc .sym").allTextContents();
  const wantFut = body.markets.filter((m) => m.kind === "futures" && !m.error).map((m) => m.sym.replace(/=F$/, ""));
  ok(wantFut.length >= 2 && wantFut.every((x) => futSyms.includes(x)), "futures watch list always shows every futures market (MGC and MCL on the site)", futSyms.join() + " vs " + wantFut.join());
  const nb = page.locator("#out article.wc", { has: page.locator("[data-nch]") });
  if (await nb.count()) {
    ok(/(Rising|Falling) .* line/.test(await nb.first().textContent()) && /away/.test(await nb.first().textContent()) && /(Passes her checklist|Not callout-quality yet)/.test(await nb.first().textContent()), "a future without a near line shows its nearest line, distance and why it isn't listed");
  }
  await page.unroute("**/api/trades**"); await page.route("**/api/trades**", (r) => { asked.push(decodeURIComponent(r.request().url())); r.fulfill({ json: body }); });
  await page.reload(); await page.waitForFunction(() => /Updated/.test(document.getElementById("sub").textContent));
  await page.click("[data-tab=watch]"); await page.click("[data-k=stocks]");
  const wl = page.locator(".c", { has: page.locator(".sym", { hasText: /^AMZN$/ }) }).first();
  ok((await wl.count()) === 1 && (await page.locator("[data-tvl], .tvp").count()) === 0, "watch boxes have no TradingView lines panel");
  await page.unroute("**/api/trades**");
  let wAsk = "";
  await page.route("**/api/trades**", (r) => { const u = decodeURIComponent(r.request().url()); if (!/wchart=1/.test(u)) asked.push(u); if (/wchart=1/.test(u)) { wAsk = u; r.fulfill({ json: { at: Date.now(), markets: [amzWChart] } }); } else r.fulfill({ json: body }); });
  await wl.locator("[data-wch]").click();
  await page.waitForSelector(".wc .chart svg", { timeout: 5000 }).catch(() => {});
  await wl.locator(".fh", { hasText: "Every line" }).first().click().catch(() => {});
  await wl.locator(".fh", { hasText: "Taps on" }).first().click().catch(() => {});
  ok(/s=AMZN&tf=4H&wchart=1/.test(wAsk) && (await wl.locator(".chart svg").count()) === 1 && (await wl.locator(".lns .lnr").count()) >= 2, "watch box: Show chart loads that stock's chart with every line", wAsk);
  const wTaps = amzWChart.watch[0].chart.taps.length;
  ok(new RegExp("○ " + wTaps + " taps? on the thick line( \\([^)]*\\))?: ").test(await wl.textContent()), "watch chart lists every tap with its date and price", wTaps);
  const circ = await page.evaluate(() => {
    const bars = Array.from({ length: 320 }, (_, i) => [1790000000 + i * 14400, 100, 101, 99, 100]);
    const C = (taps) => ({ bars, at: 319, tapIdx: taps, line: { i0: taps[0], p0: 101, slope: -0.001, i1: taps[1] }, chains: [], lines: [] });
    const n = (taps) => (chart({ sym: "X", digits: 2, price: 100 }, { tf: "4H", chart: C(taps), status: "watch" }).match(/<circle/g) || []).length;
    return [n([60, 200, 315]), n([5, 200, 315])];
  });
  const lvm = await page.evaluate(() => levelMarks([{ p: 100, n: 5, side: "R" }, { p: 100.2, n: 3, side: "R" }, { p: 50, n: 4, side: "S" }, { p: 500, n: 9, side: "R" }], (v) => 300 - v, 0, 600, 0, 200));
  const lgs = await page.evaluate(() => [...document.querySelectorAll(".chart .lg")].map((x) => x.textContent));
  ok(lgs.length && lgs.every((t) => /^Rising lines\s*Falling lines/.test(t) && !/candles/.test(t) && (!/S\/R level/.test(t) || /S\/R level \(×touches\)$/.test(t)) && (!/Dashed = safety line/.test(t) || t.indexOf("Dashed = safety line") < t.indexOf("Thick = action line"))), "chart legends read in order: rising, falling, dashed safety, thick action, marks, S/R last; no candle note", lgs[0]);
  const stn = await page.evaluate(() => [stratNote({ kind: "stocks", sym: "BAC" }), stratNote({ kind: "futures", sym: "MGC=F" }), stratNote({ kind: "futures", sym: "MCL=F" })].map((x) => x.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&")));
  const stShown = await page.evaluate(() => document.querySelectorAll(".lns > .stn").length === document.querySelectorAll(".lns").length && document.querySelectorAll(".lns").length > 0);
  ok(stShown && /^Strategy: breaks, break & retests, bounces with the trend · exit when a 4H candle closes through the safety line \(stop order 0\.25 ATR past it, trailing\), or take profit at the next bigger-timeframe trendline or S\/R level$/.test(stn[0]) && stn[0] === stn[1] && stn[1] === stn[2], "every chart says her strategy, the same on every market (stocks, gold/copper, crude)", stn.join(" | "));
  const srn = await page.evaluate(() => srNote([{ p: 4266.57, n: 6, side: "R", tests: 16, held: 10, fake: 3, broke: 3, lastBreak: 1790568000 }, { p: 4077.9, n: 5, side: "S", tests: 19, held: 14, fake: 5, broke: 0 }, { p: 4383.68, n: 5, side: "R" }], 1));
  const srT = srn.replace(/<\/div>/g, "|").replace(/<[^>]+>/g, "");
  ok(/S\/R levels.*R 4,383\.7 ×5\|R 4,266\.6 ×6 · held 10 of 16 tests \(63%\) · 3 fake breaks · broke for good 3× \(last \w+ 2026\)\|S 4,077\.9 ×5 · held 14 of 19 tests \(74%\) · 5 fake breaks · never broke for good/.test(srT), "each S/R level under the chart shows how often it held, fake breaks, and breaks for good", srT);
  const TH = require(path.join(ROOT, "api/_trendlines.js")), hD = TH.hourly(load("yahoo_daily_GC.json")).bars, h1 = TH.srHistory(hD, 4077.9);
  ok(h1.tests > 5 && h1.held + h1.fake + h1.broke === h1.tests, "S/R history: every test of a level is counted as held, a fake break or a break for good", JSON.stringify(h1));
  ok((lvm.match(/<line/g) || []).length === 3 && (lvm.match(/<text/g) || []).length === 2 && /R ×5/.test(lvm) && /S ×4/.test(lvm) && !/×9/.test(lvm), "S/R levels: dashed lines in the chart's range, labeled with touches, no overlapping labels");
  const marks = await page.evaluate(() => [tapMark(1, 2, "#000", false), tapMark(1, 2, "#000", true)]);
  ok(/fill="#000"/.test(marks[0]) && /fill="none"/.test(marks[1]) && /stroke-dasharray/.test(marks[1]) && !/stroke-dasharray/.test(marks[0]), "real touches are solid dots, near misses hollow dashed rings");
  ok(circ[0] === 3 && circ[1] === 2, "the 4-hour chart starts before the line's first tap (up to ~300 candles back), so every tap is circled", circ.join());
  await wl.locator("[data-zoom][data-mode=zoom]").click();
  ok((await wl.locator("svg circle").count()) >= Math.min(wTaps, 1), "the 2-year view circles the taps too", await wl.locator("svg circle").count());
  ok((await wl.locator("svg[aria-label^='Daily chart, 2 years']").count()) === 1, "the watch chart has the 2-year view too");
  await wl.locator("[data-wch]").click();
  ok((await wl.locator(".chart").count()) === 0 && /Show chart/.test(await wl.locator("[data-wch]").textContent()), "Hide chart closes it");
  await page.click("[data-k=futures]");
  await page.click("[data-tab=rules]");
  ok((await page.locator("text=Top-down analysis").count()) >= 1 && (await page.locator("text=previous point B is new point A").count()) >= 1, "rules tab explains her top-down steps");
  const rulesTxt = await page.locator(".rules").textContent();
  ok(["4-hour candle close", "real touches", "Check the cautions", "Big", "Look up", "Move stop", "% of your account"].every((x) => rulesTxt.includes(x)), "rules tab covers the entry close, real touches, cautions, look up, phone alerts and % results");
  ok(["Break & retest", "Bounce", "just past", "1–2%", "Commit to one timeframe", "Journal every trade", "Practice first", "Redraw daily"].every((x) => rulesTxt.includes(x)), "rules tab covers her whole system: setups, stop past the line, sizing, one timeframe, journaling, practice, upkeep");
  ok((await page.locator(".rules .tag", { hasText: "automatic" }).count()) >= 7 && (await page.locator(".rules .tag", { hasText: /^you$/ }).count()) >= 3, "each step says whether it's automatic or yours");
  ok(!/Sources:/.test(await page.locator(".rules").textContent()) && (await page.locator(".rules li").last().textContent()).startsWith("Practice first"), "rules end with step 12 (no text under it)");
  ok((await page.locator("text=How the computer does it").count()) === 0 && (await page.locator("#out >> text=Option contracts").count()) === 0, "rules tab has no computer or options sections");
  await page.click("[data-tab=calls]"); await page.click("[data-k=stocks]");
  await openFolds(page);
  ok((await page.locator(".gi.none").count()) === 0 || (await page.locator(".gi.none").textContent()) === "No Valid Entries Yet", "empty Callouts box just says No Valid Entries Yet");
  ok((await page.locator(".cl .sym", { hasText: /^(M?GC|MCL|CL|PL|YM)$/ }).count()) === 0 && (await page.locator(".trk", { hasText: "Live record: stocks" }).count() + await page.locator(".gi.none", { hasText: "No Valid Entries Yet" }).count()) >= 1, "Stocks filter hides futures and shows the stocks view");
  await page.evaluate(() => localStorage.setItem("tl:tf", '"1H"')); await page.reload(); await page.waitForTimeout(500);
  ok(asked[asked.length - 1].includes("tf=4H"), "an old 1-hour choice on the phone is ignored: still the 4-hour chart");
  await page.evaluate(() => { document.getElementById("mine").open = true; });
  await page.fill("#addIn", "amd"); await page.press("#addIn", "Enter"); await page.waitForTimeout(300);
  ok(asked.some((u) => u.includes("AMD")), "adding a symbol rescans with it");
  await page.fill("#addIn", "gc"); await page.press("#addIn", "Enter"); await page.waitForTimeout(300);
  ok(asked.some((u) => /s=[^&]*GC=F/.test(u) && /,GC=F/.test(u)), "typing GC adds the gold futures contract (GC=F)", asked[asked.length - 1]);
  await page.setViewportSize({ width: 360, height: 800 });
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll on a small phone");
  const man = await page.evaluate(async () => { const r = await fetch("/manifest.json"); const j = await r.json(); const ic = await Promise.all(j.icons.map((i) => fetch(i.src).then((x) => x.ok))); return { name: j.name, display: j.display, icons: ic.every(Boolean) }; });
  ok(man.name === "Trade Finder" && man.display === "standalone" && man.icons, "home-screen app: named Trade Finder, opens without the address bar, icons load", JSON.stringify(man));
  ok((await page.getAttribute("meta[name=apple-mobile-web-app-title]", "content")) === "Trade Finder", "iPhone home-screen label is Trade Finder");
  // Stocks found by the scan show up next to your own symbols.
  scanJson = { ...scanBody, markets: scanBody.markets.filter((m) => m.sym === "NVDA") }; // NVDA here carries AMZN's charts
  await page.reload(); await page.waitForFunction(() => /Updated/.test(document.getElementById("sub").textContent)); await page.click("[data-tab=calls]"); await page.click("[data-k=stocks]");
  const strk = await page.locator(".trk").textContent();
  ok(/^Live record: stocks/.test(strk) && !/futures|Track record/.test(strk), "stocks tab shows the stocks Live record only", strk.slice(0, 160));
  await page.reload(); await page.waitForFunction(() => /Updated/.test(document.getElementById("sub").textContent)); await page.click("[data-k=stocks]");
  await page.evaluate(() => { data.stockRanks = null; render(); }); // before the ranking loads: every stock
  await page.click("[data-tab=watch]");
  ok((await page.locator(".c .sym", { hasText: "NVDA" }).count()) >= 1, "stocks from the scan appear under Stocks (on the Watch list)");
  await page.click("[data-tab=calls]");
  scanJson = { at: Date.now(), scanned: 108, failed: [], markets: [] };

  // A live stock callout gets an options button; the panel loads contracts and doesn't flip the chart.
  const b2 = JSON.parse(JSON.stringify(body)), stock = b2.markets.find((m) => m.sym === "TEST");
  const sig = stock.signals.find((x) => x.stop0 != null) || stock.signals[0];
  if (!sig.chart) sig.chart = chartOf("TEST", "TEST", sig, NOW);
  sig.status = "open"; sig.nowR = 0.1; sig.liveThrough = false; sig.t = NOW - 3600; // fired an hour ago
  if (sig.stop0 == null) Object.assign(sig, { stop0: sig.entry * 0.97, stop: sig.entry * 0.97, risk: sig.entry * 0.03, dir: "long" });
  await page.unroute("**/api/trades**");
  await page.route("**/api/trades**", (r) => r.fulfill({ json: b2 }));
  let optAsk = "";
  await page.route("**/api/options**", (r) => { optAsk = decodeURIComponent(r.request().url()); r.fulfill({ json: optBody }); });
  await page.setViewportSize({ width: 390, height: 900 });
  await page.reload(); await page.waitForFunction(() => /Updated/.test(document.getElementById("sub").textContent));
  await page.click("[data-k=stocks]");
  ok((await page.locator(".cl .st", { hasText: /GET IN NOW: BUY (CALL|PUT) TEST \(stock near/ }).count()) === 1, "the card itself says GET IN NOW: BUY CALL/PUT");
  const late = JSON.parse(JSON.stringify(b2)); late.markets.find((m) => m.sym === "TEST").signals[0].nowR = 1.4;
  await page.unroute("**/api/trades**"); await page.route("**/api/trades**", (r) => r.fulfill({ json: late }));
  await page.reload(); await page.waitForFunction(() => /Updated/.test(document.getElementById("sub").textContent));
  ok((await page.locator(".gi.none").count()) === 1 && (await page.locator(".cl .sym", { hasText: /^TEST$/ }).count()) === 0, "a live trade already 1.4R past entry is no longer listed");
  const old2 = JSON.parse(JSON.stringify(b2)); Object.assign(old2.markets.find((m) => m.sym === "TEST").signals[0], { t: NOW - 2 * 86400 });
  await page.unroute("**/api/trades**"); await page.route("**/api/trades**", (r) => r.fulfill({ json: old2 }));
  await page.reload(); await page.waitForFunction(() => /Updated/.test(document.getElementById("sub").textContent));
  ok((await page.locator(".gi.none").count()) === 1 && (await page.locator(".cl .sym", { hasText: /^TEST$/ }).count()) === 0, "a live trade from 2 days ago is no longer listed (still counted in the track record)");
  await page.unroute("**/api/trades**"); await page.route("**/api/trades**", (r) => r.fulfill({ json: b2 }));
  await page.reload(); await page.waitForFunction(() => /Updated/.test(document.getElementById("sub").textContent));
  await openFolds(page);
  ok((await page.locator("[data-opt]").count()) === 0, "option button stays tucked away while the box is collapsed");
  await page.locator(".cl", { has: page.locator(".sym", { hasText: /^TEST$/ }) }).first().locator(".sym").click();
  ok((await page.locator("[data-opt]").count()) === 1, "live stock callout has an options button once opened");
  ok((await page.locator(".cl", { hasText: "GC=F" }).locator("[data-opt]").count()) === 0, "futures callouts have no options button");
  await page.click("[data-opt]"); await page.waitForSelector(".oc", { timeout: 5000 }).catch(() => {});
  ok((await page.locator(".oc").count()) === 1 && (await page.locator(".oc .tag", { hasText: "Best pick" }).count()) === 1, "only the best contract shows, marked Best pick");
  ok(/sym=TEST/.test(optAsk) && optAsk.includes("dir=" + sig.dir) && optAsk.includes("stop=" + sig.stop0) && !/target=/.test(optAsk), "options request carries the direction and starting stop (no target: 2R)", optAsk);
  const box = await page.locator(".oc").first().textContent();
  ok(["Bid / Ask $", "Volume ", "Open interest ", "Delta ", "Theta ", "/day)", "Implied volatility ", "%"].every((x) => box.includes(x)), "each contract shows bid/ask, volume, open interest, delta, theta and implied volatility", box);
  ok((await page.locator(".oc .on").first().textContent()).includes("Dec 18, 26 $350 Call"), "contract name reads like a broker's", await page.locator(".oc .on").first().textContent());
  const c0 = optBody.contracts[0];
  ok(c0 && c0.gamma > 0, "contracts carry gamma for the price-now estimate", c0 && c0.gamma);
  const est = await page.evaluate((c) => [estNow(c, 350, 352), estNow(c, 350, 350), estNow(c, 350, 380), estNow({ ...c, type: "call", strike: 300, mid: 1, delta: 0.1, gamma: 0 }, 350, 349)], c0);
  const want = Math.round((c0.mid + c0.delta * 2 + 0.5 * c0.gamma * 4) * 100) / 100;
  ok(est[0] && Math.abs(est[0].est - want) < 0.011 && est[0].est > c0.mid, "price now: a $2 stock move moves the option by delta (plus gamma)", JSON.stringify(est[0]) + " want " + want);
  ok(est[1].est === c0.mid && est[2] === null, "no stock move: same price; stock prices 5%+ apart: no estimate");
  ok(est[3].est === 49, "the estimate never goes below what the option is worth at expiry", est[3].est);
  ok(/15 minutes delayed/.test(await page.locator(".op").textContent()) && /Estimated price now/.test(await page.locator(".op").textContent()), "the options panel explains the delay and the estimate");
  const tb = page.locator(".cl", { has: page.locator(".sym", { hasText: /^TEST$/ }) }).first();
  ok((await tb.getAttribute("aria-expanded")) === "true", "opening options keeps the box open");
  await page.click(".op .oc");
  ok((await tb.getAttribute("aria-expanded")) === "true", "tapping inside the options panel doesn't close the box");
  await page.click("[data-opt]");
  ok((await page.locator(".oc").count()) === 0, "options button hides the panel again");
  const tPx = b2.markets.find((m) => m.sym === "TEST").price, oc2 = { ...optBody.contracts[0], strike: Math.round(tPx * 0.98) };
  await page.unroute("**/api/options**"); await page.route("**/api/options**", (r) => r.fulfill({ json: { ...optBody, price: tPx * 0.995, contracts: [oc2] } }));
  await page.reload(); await page.waitForFunction(() => /Updated/.test(document.getElementById("sub").textContent));
  await openFolds(page);
  await page.locator(".cl", { has: page.locator(".sym", { hasText: /^TEST$/ }) }).first().locator(".sym").click();
  await page.click("[data-opt]"); await page.waitForSelector(".oc", { timeout: 5000 }).catch(() => {});
  const ebox = await page.locator(".oc").first().textContent();
  ok(/Estimated price now: ~\$[\d,.]+ \(~\$[\d,]+ per contract\) \+\$[\d,.]+ since the quote, stock \$/.test(ebox), "the contract shows an estimated price now when the stock has moved since the quote", ebox.slice(0, 200));
  await page.click("[data-opt]");
  const badges = await page.evaluate(() => [touchBadge({ taps: 3, real: 3 }), touchBadge({ taps: 3, real: 2 }), touchBadge({ taps: 4, real: 1 })]);
  ok(/3 real touches ✓/.test(badges[0]) && /tok/.test(badges[0]) && /2 touches \+ 1 near/.test(badges[1]) && /tnear/.test(badges[1]) && /1 touch \+ 3 near/.test(badges[2]), "badge: green \"3 real touches ✓\", amber \"2 touches + 1 near\"", badges.join(" "));
  ok((await page.locator("#out .tag.tok, #out .tag.tnear").count()) > 0, "the real-touch badge shows on the cards");
  const bars = await page.evaluate(() => [nearBar(0.1), nearBar(0.6), nearBar(1.4), nearBar(5)]);
  ok(/width:93%;background:var\(--gd\)/.test(bars[0]) && /var\(--warn\)/.test(bars[1]) && /var\(--mu\)/.test(bars[2]) && /width:4%/.test(bars[3]), "closeness bar: fuller and greener as price nears the line", bars.map((b) => (b.match(/width:\d+%;background:[^"]+/) || [""])[0]).join(" | "));
  await page.click("[data-tab=calls]"); await page.click("[data-k=futures]");
  const strip = await page.locator(".mstrip .mcard").allTextContents();
  ok(strip.length === body.markets.filter((m) => m.kind === "futures" && !m.error).length && strip.every((t) => /[+−]\d+\.\d\d%/.test(t)) && (await page.locator(".mstrip svg polyline").count()) === strip.length, "futures strip: every future with price, 24h change and a small chart", strip.join(" | "));
  await page.click("[data-k=stocks]");
  ok((await page.locator(".mstrip").count()) === 0, "the strip is only on Futures");
  // Market countdown. Test clock: Mon Nov 9 2026, 5:48 PM New York (futures in their 5-6 PM break, stocks closed).
  const ses = await page.evaluate(() => [session("futures", 1794264531000), session("stocks", 1794264531000), session("futures", Date.UTC(2026, 10, 10, 15)), session("stocks", Date.UTC(2026, 10, 10, 15)), session("futures", Date.UTC(2026, 10, 14, 18)), session("stocks", Date.UTC(2026, 10, 14, 18))]);
  const ny = (x) => (x.isOpen ? "closes " : "opens ") + new Date(x.t).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", hour: "numeric", minute: "2-digit" });
  ok(ses.map(ny).join(", ") === "opens Mon 6:00 PM, opens Tue 9:30 AM, closes Tue 5:00 PM, closes Tue 4:00 PM, opens Sun 6:00 PM, opens Mon 9:30 AM", "market countdown: open/closed and when it changes (futures Sun 6 PM-Fri 5 PM with a 5-6 PM break, stocks 9:30-4)", ses.map(ny).join(", "));
  await page.click("[data-tab=calls]"); await page.click("[data-k=futures]");
  const cdF = (await page.textContent("#cd")).trim(); await page.click("[data-k=stocks]"); const cdS = (await page.textContent("#cd")).trim();
  ok(cdF === "Market Opens In 11m" && cdS === "Market Opens In 15h 41m", "the top says Market Opens In (or Market Closes In) with a countdown, for the tab you're on", cdF + " | " + cdS);
  const y2 = await page.evaluate(() => {
    const keep = [stats2y, data.markets.map((m) => [m.record, m.record2y])];
    stats2y = { record: { bySetup: { break: { trades: 40, wins: 14, totalR: 2 } } }, bySym: { ZZ: { trades: 6, wins: 3, totalR: -1.2 } } };
    const fm = { kind: "futures", sym: "QQ=F", record2y: true, record: { trades: 22, wins: 9, totalR: 8.8 } };
    const out = [yr2(fm), yr2(fm, true), yr2({ kind: "stocks", sym: "ZZ" }), yr2({ kind: "stocks", sym: "NONE" }), setupOdds({ kind: "stocks" }, { setup: "3-touch break" })];
    stats2y = keep[0];
    return out;
  });
  ok(/2-yr: 22 trades · \+8\.8%/.test(y2[0]) && /tok/.test(y2[0]) && /2-yr \+8\.8%/.test(y2[1]) && /2-yr: 6 trades · −1\.2%/.test(y2[2]) && /tbad/.test(y2[2]) && y2[3] === "" && /2-yr odds, stocks breaks: <b>35% wins<\/b>.*\+0\.05% per trade.*\(40 trades\)/.test(y2[4]), "2-yr badge (green/red, short on callout boxes) and 2-yr setup odds", JSON.stringify(y2).slice(0, 400));
  ok(!errors.length, "page has no errors", errors.join(" | "));
  await page.close();
}

// Faster loading and the polish: futures first, placeholders, sticky tabs, one-line header, pull to refresh.
// Phone alerts: a fake Upstash database and a fake phone push service, all in memory.
async function alertTests() {
  console.log("Phone alerts");
  const crypto = require("crypto"), db = new Map(), pushed = [];
  const H = (k) => db.get(k) || (db.set(k, new Map()), db.get(k));
  const run = ([c, k, ...a]) => {
    c = c.toUpperCase();
    if (c === "GET") return db.has(k) ? db.get(k) : null;
    if (c === "SET") { if (a.includes("NX") && db.has(k)) return null; db.set(k, a[0]); return "OK"; }
    if (c === "HGETALL") return [...H(k)].flat();
    if (c === "HSET") { H(k).set(a[0], a[1]); return 1; }
    if (c === "HDEL") return H(k).delete(a[0]) ? 1 : 0;
    if (c === "SADD") { const st = db.get(k) || new Set(); db.set(k, st); if (st.has(a[0])) return 0; st.add(a[0]); return 1; }
    if (c === "EXISTS") return db.has(k) ? 1 : 0;
    throw new Error("cmd " + c);
  };
  let site = {}; const ctAsks = [], ptsAsks = [];
  let fetcher = async (u, o = {}) => {
    u = String(u);
    if (u.startsWith("https://kv.test/pipeline")) { const out = JSON.parse(o.body).map((c) => ({ result: run(c) })); return { ok: true, status: 200, json: async () => out }; }
    if (u.startsWith("https://push.test/")) { pushed.push({ u, h: o.headers, body: o.body }); return { ok: true, status: 201 }; }
    if (u.startsWith("https://tf.test/api/")) {
      if (/\/api\/options/.test(u)) return { ok: true, status: 200, json: async () => site.options || { contracts: [] } };
      if (/\/api\/earnings/.test(u)) return { ok: true, status: 200, json: async () => global.__earn || { earnings: {} } };
      if (/&why=track/.test(u)) return { ok: true, status: 200, json: async () => site.track || { markets: [] } }; // an older trade looked up for tracking
      if (/&pts=1/.test(u)) { ptsAsks.push(u); return { ok: true, status: 200, json: async () => site.pts || { markets: [] } }; }
      if (/&ct=/.test(u)) { ctAsks.push(u); return { ok: true, status: 200, json: async () => site.ct || { markets: [{ sym: "MGC=F", trade: { t: 1 } }] } }; } // by default today's rules still make the callout
      const k = /\/api\/scan/.test(u) ? "scan" : /&s=/.test(u) ? "extra" : "trades"; return { ok: true, status: 200, json: async () => site[k] || { markets: [] } };
    }
    return { ok: false, status: 404 };
  };
  const T = NOW - 3600;
  const mk = (price, sig) => ({ sym: "MGC=F", kind: "futures", price, signals: sig ? [sig] : [], watch: [{ tf: "4H", key: "w1", lineNow: 1990, kind: "rising line under lows" }] });
  const sig = { tf: "4H", setup: "break", dir: "long", t: T, status: "open", nowR: 0.2, entry: 1995, stop: 1985, stop0: 1985, risk: 10, grade: "A" };
  const invoke = async (file, method, body) => {
    const saved = global.fetch, realNow = Date.now;
    global.fetch = fetcher; Date.now = () => NOW * 1000;
    process.env.KV_REST_API_URL = "https://kv.test"; process.env.KV_REST_API_TOKEN = "t"; process.env.TF_ALL_HOURS = global.__hours ? "" : "1";
    try {
      return await new Promise((r) => { const res = { statusCode: 200, setHeader() {}, end(b) { r({ status: res.statusCode, body: JSON.parse(b) }); } }; require(path.join(ROOT, file))({ method, url: "/", headers: { host: "tf.test" }, body }, res); });
    } finally { global.fetch = saved; Date.now = realNow; delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN; }
  };
  const invoke2 = async (file, method, ms) => { // like invoke, at a chosen time
    const saved = global.fetch, realNow = Date.now;
    global.fetch = fetcher; Date.now = () => ms;
    process.env.KV_REST_API_URL = "https://kv.test"; process.env.KV_REST_API_TOKEN = "t"; process.env.TF_ALL_HOURS = global.__hours ? "" : "1";
    try { return await new Promise((r) => { const res = { statusCode: 200, setHeader() {}, end(b) { r({ status: res.statusCode, body: JSON.parse(b) }); } }; require(path.join(ROOT, file))({ method, url: "/api/notify", headers: { host: "tf.test" } }, res); }); }
    finally { global.fetch = saved; Date.now = realNow; delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN; }
  };
  ok((await call("api/push.js", "/api/push", async () => ({ ok: false }))).body.configured === false, "without the database, the page is told phone alerts aren't set up");
  { // Heavy results (2-year backtests, the stock scan) are kept in the database, so a deploy doesn't rerun them.
    const ST = require(path.join(ROOT, "api/_store.js")), saved = global.fetch; let n = 0;
    global.fetch = fetcher; process.env.KV_REST_API_URL = "https://kv.test"; process.env.KV_REST_API_TOKEN = "t";
    try {
      const a1 = await ST.cached("tf:cache:t", 60, async () => ({ keep: true, body: { v: ++n } })), a2 = await ST.cached("tf:cache:t", 60, async () => ({ keep: true, body: { v: ++n } }));
      const b1 = await ST.cached("tf:cache:p", 60, async () => ({ keep: false, body: { v: ++n } })), b2 = await ST.cached("tf:cache:p", 60, async () => ({ keep: false, body: { v: ++n } }));
      ok(a1.v === 1 && a2.v === 1 && b1.v === 2 && b2.v === 3, "saving CPU: a heavy result is worked out once and reused from the database (partial results aren't kept)", JSON.stringify([a1, a2, b1, b2]));
    } finally { global.fetch = saved; delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN; db.delete("tf:cache:t"); } }
  const info = await invoke("api/push.js", "GET");
  ok(info.body.configured && /^[A-Za-z0-9_-]{87}$/.test(info.body.publicKey), "with the database, the site makes its alert key once", info.body.publicKey);
  ok((await invoke("api/push.js", "GET")).body.publicKey === info.body.publicKey, "the alert key stays the same");
  // A phone: its own keys, so we can open the message like the phone would.
  const ua = crypto.createECDH("prime256v1"), uaPub = ua.generateKeys(), auth = crypto.randomBytes(16), b64 = (b) => b.toString("base64url");
  const sub = { endpoint: "https://push.test/phone1", keys: { p256dh: b64(uaPub), auth: b64(auth) } };
  const open = (buf) => {
    const salt = buf.subarray(0, 16), idlen = buf[20], asPub = buf.subarray(21, 21 + idlen), ct = buf.subarray(21 + idlen);
    const ikm = Buffer.from(crypto.hkdfSync("sha256", ua.computeSecret(asPub), auth, Buffer.concat([Buffer.from("WebPush: info\0"), uaPub, asPub]), 32));
    const cek = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16)), nonce = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
    const d = crypto.createDecipheriv("aes-128-gcm", cek, nonce); d.setAuthTag(ct.subarray(ct.length - 16));
    const pt = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
    return JSON.parse(pt.subarray(0, pt.lastIndexOf(2)).toString());
  };
  ok((await invoke("api/push.js", "POST", { action: "subscribe", sub, prefs: { tf: "4H" } })).body.ok, "a phone can turn on alerts");
  ok((await invoke("api/push.js", "POST", { action: "alert", endpoint: "https://push.test/nobody", alert: { id: "x", sym: "MGC=F", level: 1, dir: "above" } })).status === 404, "a line alert needs alerts turned on first");
  ok((await invoke("api/push.js", "POST", { action: "alert", endpoint: sub.endpoint, alert: { id: "MGC=F|4H|w1", sym: "MGC=F", tf: "4H", key: "w1", level: 1990, dir: "below", label: "Rising 4H line" } })).body.ok, "a phone can ask for an alert at a watch-list line");
  await invoke("api/push.js", "POST", { action: "test", endpoint: sub.endpoint });
  const t0 = pushed.length && open(pushed[0].body);
  ok(t0 && t0.title === "Trade Finder" && pushed[0].h["Content-Encoding"] === "aes128gcm" && /^vapid t=.+, k=/.test(pushed[0].h.Authorization), "turning alerts on sends a test alert, encrypted for that phone", JSON.stringify(t0));
  pushed.length = 0;
  // A second phone with a Focus list of stocks (her 1-1-1 rule) still gets futures callouts.
  const sub2 = { ...sub, endpoint: "https://push.test/phone2" };
  await invoke("api/push.js", "POST", { action: "subscribe", sub: sub2, prefs: { tf: "4H", focus: { stocks: ["AAPL", "bad sym!"] } } });
  const f2 = JSON.parse(H("tf:subs").get(sub2.endpoint)).prefs.focus;
  ok(JSON.stringify(f2.stocks) === '["AAPL"]', "Focus is saved with the phone's alerts (bad symbols dropped)", JSON.stringify(f2));
  site = { trades: { markets: [mk(1996, sig)] } };
  const n1 = await invoke("api/notify.js", "GET");
  ok(pushed.some((x) => /phone2/.test(x.u)) && n1.body.notified === 2, "Focus only limits stocks: futures callouts still reach every phone", JSON.stringify(n1.body));
  H("tf:subs").delete(sub2.endpoint);
  const msg = pushed.map((x) => open(x.body));
  ok(n1.body.ran && n1.body.notified === 2 && msg[0] && msg[0].title === "BUY MGC" && /entry 1995/.test(msg[0].body), "a new Get-in-now callout goes to the phone", JSON.stringify(n1.body) + " " + JSON.stringify(msg));
  ok((await invoke("api/notify.js", "GET")).body.reason === "ran recently", "the check runs at most every 9 minutes");
  db.delete("tf:lastrun"); pushed.length = 0;
  await invoke("api/notify.js", "GET");
  ok(pushed.length === 0, "the same callout is never sent twice");
  const live = (await invoke("api/push.js", "GET")).body.live;
  ok(live.length === 1 && live[0].status === "open" && live[0].sym === "MGC=F" && live[0].view === "4H", "sent callouts are saved in the live record", JSON.stringify(live));
  db.delete("tf:lastrun"); pushed.length = 0;
  site = { trades: { markets: [mk(1989, { ...sig, nowR: -0.6 })] } };
  await invoke("api/notify.js", "GET");
  const m2 = pushed.map((x) => open(x.body));
  ok(m2.length === 1 && /reached your line/.test(m2[0].title) && /1990/.test(m2[0].body), "price reaching the watched line sends an alert", JSON.stringify(m2));
  ok(!JSON.parse(H("tf:subs").get(sub.endpoint)).alerts.length, "a line alert is sent once, then removed");
  ok((await invoke("api/push.js", "GET")).body.live[0].nowR === -0.6, "the live record follows the open trade");
  db.delete("tf:lastrun"); pushed.length = 0;
  site = { trades: { markets: [mk(1999, { ...sig, nowR: 0.4, stop: 1990 })] } };
  await invoke("api/notify.js", "GET");
  const m3 = pushed.map((x) => open(x.body));
  ok(m3.length === 1 && m3[0].title === "Move stop: BUY MGC" && /New stop 1990 \(was 1985\)/.test(m3[0].body), "exit alerts: the phone is told when the stop trails to a new level", JSON.stringify(m3));
  ok(ctAsks.length === 0 && JSON.parse(H("tf:live").values().next().value).rv === "3", "new callouts are stamped with today's rules (no re-check needed)");
  H("tf:live").set("old|keep", JSON.stringify({ key: "MGC=F|4H|break|long|7", view: "4H", sym: "MGC=F", kind: "futures", tf: "4H", dir: "long", entry: 1990, stop: 1980, risk: 10, t: 7, status: "open", nowR: 0.1 }));
  db.delete("tf:lastrun"); await invoke("api/notify.js", "GET");
  ok(ctAsks.length === 1 && /ct=7&cd=long/.test(ctAsks[0]) && JSON.parse(H("tf:live").get("old|keep")).rv === "3", "a callout sent under older rules is re-checked once and kept (marked) when today's rules still make it", ctAsks[0]);
  db.delete("tf:lastrun"); await invoke("api/notify.js", "GET");
  ok(ctAsks.length === 1, "once checked, a callout isn't checked again until the rules change");
  { // A held trade (its replay disagrees with what happened live) still trails along its saved safety line and
    // takes profit at the next S/R level 0.5R+ past entry, instead of a frozen stop and a stale target.
    const T5 = NOW - 5 * 86400;
    H("tf:live").set("held|keep", JSON.stringify({ key: "MGC=F|4H|break|long|" + T5, view: "4H", sym: "MGC=F", kind: "futures", tf: "4H", setup: "break", dir: "long", entry: 1995, stop: 1975, risk: 20, t: T5, status: "open", nowR: 0, rv: "3", held: true,
      linePts: { t0: 1, p0: 1, t1: 2, p1: 2 }, safetyPts: { t0: NOW - 10 * 86400, p0: 1970, t1: T5, p1: 1980 }, target: { price: 2400, tf: "Monthly" }, levels: [{ p: 2150, n: 5, side: "R" }] }));
    const keepS = site; site = { trades: { markets: [mk(2100, null)] } };
    db.delete("tf:lastrun"); await invoke("api/notify.js", "GET"); site = keepS;
    const hx = JSON.parse(H("tf:live").get("held|keep")); H("tf:live").delete("held|keep");
    ok(hx.status === "open" && hx.stopLive > 1975 && hx.line > 1980 && hx.target.tf === "Monthly", "a held trade keeps trailing along its saved safety line (no new take-profit cutting it short)", JSON.stringify({ stop: hx.stopLive, line: hx.line, t: hx.target })); }
  { // Stocks after the close: a stop that moved isn't alerted at night (it goes out at the open).
    global.__hours = true;
    H("tf:live").set("night|keep", JSON.stringify({ key: "NIT|4H|break|long|11", view: "4H", sym: "NIT", kind: "stocks", tf: "4H", setup: "break", dir: "long", entry: 100, stop: 95, risk: 5, t: 11, status: "open", nowR: 0, rv: "3", stopNow: 95, linePts: { t0: 1, p0: 1, t1: 2, p1: 2 }, opt: { mid: 1 } }));
    const keepCt = site.ct; site.ct = { markets: [{ sym: "NIT", kind: "stocks", price: 103, signals: [], watch: [], trade: { t: 11, dir: "long", status: "open", stop: 97, line: 98, nowR: 0.6 } }] };
    db.delete("tf:lastrun"); pushed.length = 0; await invoke2("api/notify.js", "GET", Date.parse("2026-12-01T23:00:00Z")); site.ct = keepCt; delete global.__hours;
    const nx = JSON.parse(H("tf:live").get("night|keep")); H("tf:live").delete("night|keep");
    ok(nx.status === "open" && nx.stopNow === 95 && !pushed.some((x) => /Move stop/.test(JSON.stringify(x))), "stocks after the close: no Move stop alert at night (it waits for the open)", JSON.stringify({ stopNow: nx.stopNow, pushed: pushed.length })); }
  { // A stop hit in the middle of a 4-hour candle closes the trade right away, at the stop (MCD, Dec 1).
    H("tf:live").set("mcd2|keep", JSON.stringify({ key: "MCD|4H|3-touch break|long|9", view: "4H", sym: "MCD", kind: "stocks", tf: "4H", setup: "3-touch break", dir: "long", entry: 280.63, stop: 269.9, risk: 11.37, t: 9, status: "open", nowR: 0, rv: "3", linePts: { t0: 1, p0: 1, t1: 2, p1: 2 }, opt: { mid: 11 } }));
    const keepCt = site.ct; site.ct = { markets: [{ sym: "MCD", kind: "stocks", price: 271.72, signals: [], watch: [], trade: { t: 9, dir: "long", status: "open", stop: 273.74, line: 275.78, nowR: -0.79 } }] };
    db.delete("tf:lastrun"); pushed.length = 0; await invoke("api/notify.js", "GET"); site.ct = keepCt;
    const mx = JSON.parse(H("tf:live").get("mcd2|keep")); H("tf:live").delete("mcd2|keep");
    ok(mx.status === "closed" && mx.how === "stop order" && mx.exitPx === 273.74 && mx.exitR === -0.61, "a stop hit mid-candle closes the trade right away, at the stop (MCD: 273.74, -0.61R)", JSON.stringify({ s: mx.status, px: mx.exitPx, r: mx.exitR })); }
  { // A take-profit reached mid-candle closes the trade right away, at the target (ORCL: 106.85 on Dec 2).
    H("tf:live").set("orcl|keep", JSON.stringify({ key: "ORCL|4H|bounce|short|21", view: "4H", sym: "ORCL", kind: "stocks", tf: "4H", setup: "bounce", dir: "short", entry: 110.37, stop: 114.11, risk: 3.74, t: 21, status: "open", nowR: 0, rv: "3", linePts: { t0: 1, p0: 1, t1: 2, p1: 2 }, opt: { mid: 5 } }));
    const keepCt = site.ct; site.ct = { markets: [{ sym: "ORCL", kind: "stocks", price: 106.5, signals: [], watch: [], trade: { t: 21, dir: "short", status: "open", stop: 110.7, line: 110.2, nowR: 1, target: { price: 106.85, tf: "S/R", touches: 5 } } }] };
    db.delete("tf:lastrun"); pushed.length = 0; await invoke("api/notify.js", "GET"); site.ct = keepCt;
    const ox = JSON.parse(H("tf:live").get("orcl|keep")); H("tf:live").delete("orcl|keep");
    ok(ox.status === "closed" && ox.how === "take profit" && ox.exitPx === 106.85 && ox.exitR === 0.94 && ox.exitTo && ox.exitTo.kind === "sr", "a take-profit reached mid-candle closes the trade right away, at the target (ORCL: 106.85, +0.94R)", JSON.stringify({ s: ox.status, px: ox.exitPx, r: ox.exitR })); }
  { // HOOD closed where her rule exits it (a 4-hour close above the safety line, Wed Nov 25).
    H("tf:live").set("hood|keep", JSON.stringify({ key: "HOOD|4H|break & retest|short|1795444200", view: "4H", sym: "HOOD", kind: "stocks", tf: "4H", setup: "break & retest", dir: "short", entry: 67.54, stop: 71.38, risk: 3.84, t: 1795444200, status: "open", nowR: 0, rv: "3", linePts: { t0: 1, p0: 1, t1: 2, p1: 2 }, opt: { mid: 9.2 } }));
    db.delete("tf:lastrun"); await invoke("api/notify.js", "GET");
    const hx = JSON.parse(H("tf:live").get("hood|keep")); H("tf:live").delete("hood|keep");
    ok(hx.status === "closed" && hx.exitPx === 65.78 && hx.exitR === 0.46 && hx.how === "close through the line" && hx.closedByHand, "HOOD is closed where her rule exits it: a 4-hour close above the safety line at 65.78, +0.46R", JSON.stringify({ s: hx.status, px: hx.exitPx, r: hx.exitR })); }
  { // A stock trade whose stock isn't in the scan (MCD) still gets its price and trailing stop updated.
    H("tf:live").set("mcd|keep", JSON.stringify({ key: "MCD|4H|3-touch break|long|7", view: "4H", sym: "MCD", kind: "stocks", tf: "4H", setup: "3-touch break", dir: "long", entry: 280.63, stop: 269.9, risk: 10.73, t: 7, status: "open", nowR: 0, rv: "3", linePts: { t0: 1, p0: 1, t1: 2, p1: 2 } }));
    const keepCt = site.ct; site.ct = { markets: [{ sym: "MCD", kind: "stocks", price: 283.74, signals: [], watch: [], trade: { t: 7, dir: "long", status: "open", stop: 271.9, line: 273.6, nowR: 0.29 } }] };
    db.delete("tf:lastrun"); await invoke("api/notify.js", "GET"); site.ct = keepCt;
    const mx = JSON.parse(H("tf:live").get("mcd|keep")); H("tf:live").delete("mcd|keep");
    ok(mx.stopLive === 271.9 && mx.line === 273.6 && mx.nowR === 0.29, "tracking: a stock trade not in the scan (MCD) still gets its price and trailing stop updated", JSON.stringify({ stopLive: mx.stopLive, line: mx.line, nowR: mx.nowR })); }
  { // An open trade with no points A and B (out of Get In Now, so the scan sent no chart) gets them looked up once.
    const L = { t0: 1790000000, p0: 1900, t1: 1793000000, p1: 1950, d0: false, d1: false };
    site.pts = { markets: [{ sym: "MGC=F", trade: { t: 7, chart: { line: L, safety: { ...L, p0: 1980, p1: 1960 } } } }] };
    { const x0 = JSON.parse(H("tf:live").get("old|keep")); delete x0.ptsTries; delete x0.linePts; x0.status = "open"; H("tf:live").set("old|keep", JSON.stringify(x0)); }
    const before = ptsAsks.length; db.delete("tf:lastrun"); await invoke("api/notify.js", "GET");
    const xo = JSON.parse(H("tf:live").get("old|keep"));
    db.delete("tf:lastrun"); await invoke("api/notify.js", "GET");
    ok(xo.linePts && xo.linePts.p0 === 1900 && xo.safetyPts && xo.safetyPts.p0 === 1980 && ptsAsks.length - before === 1, "an open trade missing points A and B gets them looked up and saved, then not again", JSON.stringify({ pts: xo.linePts, asks: ptsAsks.length - before }));
    delete site.pts; }
  H("tf:live").delete("old|keep");
  H("tf:live").set("old|SBUX", JSON.stringify({ key: "SBUX|4H|3-touch break|short|5", view: "4H", sym: "SBUX", kind: "stocks", tf: "4H", dir: "short", entry: 100, stop: 101, risk: 1, t: 5, status: "open", nowR: 0.1 }));
  db.delete("tf:lastrun"); site.ct = { markets: [{ sym: "SBUX" }] }; // today's rules don't make this one
  const nd = await invoke("api/notify.js", "GET"); delete site.ct;
  ok(nd.body.dropped === 1 && !H("tf:live").has("old|SBUX") && H("tf:live").size === 1, "an open callout today's rules wouldn't make is dropped from tracking and the live record, even when the stock is no longer in the scan results", JSON.stringify(nd.body));
  H("tf:live").set("4H|SBUX|4H|3-touch break|short|99", JSON.stringify({ key: "SBUX|4H|3-touch break|short|99", view: "4H", sym: "SBUX", kind: "stocks", dir: "short", entry: 100, stop: 101, risk: 1, t: 99, status: "open", rv: "3" }));
  db.delete("tf:lastrun"); await invoke("api/notify.js", "GET");
  ok(!H("tf:live").has("4H|SBUX|4H|3-touch break|short|99"), "the open SBUX trade is deleted from tracking, even though it passed the re-check");
  H("tf:live").set("4H|BAC|4H|break & retest|short|1794940200", JSON.stringify({ key: "BAC|4H|break & retest|short|1794940200", view: "4H", sym: "BAC", kind: "stocks", tf: "4H", setup: "break & retest", dir: "short", entry: 49.45, stop: 50.974, risk: 1.524, t: 1794940200, status: "closed", exitR: 0.22, how: "take profit", closedAt: 1, rv: "3" }));
  db.delete("tf:lastrun"); await invoke("api/notify.js", "GET");
  const bacR = JSON.parse(H("tf:live").get("4H|BAC|4H|break & retest|short|1794940200"));
  ok(bacR.opt && bacR.opt.mid === 1.85 && bacR.opt.strike === 50 && bacR.opt.type === "put" && bacR.opt.expiry === "2026-12-18", "the BAC trade gets the option you took on it (Dec 18 $50 put at 1.85)", JSON.stringify(bacR.opt));
  ok(bacR.reopened && bacR.entry === 49.45 && bacR.status === "closed" && bacR.closedByHand && bacR.exitPx === 48.773 && bacR.exitR === 0.52 && bacR.how === "take profit" && bacR.exitTo.kind === "sr", "the BAC short (reopened once after a fake target line) is closed where today's rules exit it: take profit at support 48.77, +0.52R", JSON.stringify(bacR));
  H("tf:live").set("4H|BAC|4H|break & retest|short|1794940200", JSON.stringify({ ...bacR, status: "closed", exitR: 0.16, exitPx: 49.2, how: "take profit", exitTo: { kind: "sr", price: 49.26, touches: 4 }, closedAt: 2 }));
  db.delete("tf:lastrun"); await invoke("api/notify.js", "GET");
  const bacR2 = JSON.parse(H("tf:live").get("4H|BAC|4H|break & retest|short|1794940200"));
  ok(bacR2.status === "open" && bacR2.reopened2 && bacR2.entry === 49.45 && !bacR2.exitTo, "BAC's close on the 19-cent S/R level is undone once", JSON.stringify(bacR2).slice(0, 160));
  H("tf:live").delete("4H|BAC|4H|break & retest|short|1794940200");
  { // A rule change must not close an open trade in the past (BAC): an exit dated before it was last seen open is ignored.
    const K = "4H|ZZZ|4H|break|long|" + (NOW - 5 * 86400), key = "ZZZ|4H|break|long|" + (NOW - 5 * 86400), t0 = NOW - 5 * 86400;
    H("tf:live").set(K, JSON.stringify({ key, view: "4H", sym: "ZZZ", kind: "stocks", tf: "4H", setup: "break", dir: "long", entry: 100, stop: 98, stopLive: 99, risk: 2, t: t0, at: (NOW - 4 * 86400) * 1000, seen: NOW - 3600, status: "open", rv: "3", target: { price: 110, tf: "Weekly" } }));
    const keep = site; site = { scan: { markets: [{ sym: "ZZZ", kind: "stocks", price: 104, signals: [{ tf: "4H", setup: "break", dir: "long", t: t0, status: "closed", exitR: 0.1, exitPx: 100.2, exitHow: "take profit", exitT: NOW - 4 * 86400, exitTo: { kind: "sr", price: 100.2, touches: 4 } }], watch: [] }] } };
    db.delete("tf:lastrun"); await invoke("api/notify.js", "GET");
    const z1 = JSON.parse(H("tf:live").get(K));
    site = { scan: { markets: [{ sym: "ZZZ", kind: "stocks", price: 98.8, signals: site.scan.markets[0].signals, watch: [] }] } };
    db.delete("tf:lastrun"); await invoke("api/notify.js", "GET");
    const z2 = JSON.parse(H("tf:live").get(K));
    site = { scan: { markets: [{ sym: "ZZZ", kind: "stocks", price: 105, signals: [], watch: [] }] }, track: { markets: [{ sym: "ZZZ", trade: { t: t0, status: "open", nowR: 2.5, stop: 101, line: 101.5, target: { price: 111, tf: "Weekly" } } }] } };
    H("tf:live").set(K, JSON.stringify({ ...z1, status: "open", held: false, seen: NOW - 3600 }));
    db.delete("tf:lastrun"); await invoke("api/notify.js", "GET");
    const z3 = JSON.parse(H("tf:live").get(K)); site = keep; H("tf:live").delete(K);
    ok(z1.status === "open" && z1.held && z1.nowR === 2, "a rule change can't close an open trade in the past: it stays open, held on its own stop and target", JSON.stringify(z1).slice(0, 200));
    ok(z2.status === "closed" && z2.exitPx === 99 && z2.how === "stop order", "a held trade still closes when price really reaches its stop", JSON.stringify(z2).slice(0, 200));
    ok(z3.status === "open" && z3.stopLive === 101 && z3.line === 101.5 && z3.nowR === 2.5, "a trade older than the scan's recent days is looked up and keeps updating (stop, safety line)", JSON.stringify(z3).slice(0, 200)); }
  { // Saving CPU: the 112-stock scan only runs while stocks trade, once per 4-hour candle; futures only while they trade.
    const HRx = require(path.join(ROOT, "api/_hours.js")), sat = Date.parse("2026-11-21T15:00:00Z"), mon = Date.parse("2026-11-23T15:00:00Z"), monB = Date.parse("2026-11-23T15:20:00Z");
    ok(!HRx.stocksOpen(sat) && !HRx.futuresOpen(sat) && HRx.stocksOpen(mon) && HRx.futuresOpen(mon) && HRx.futuresOpen(Date.parse("2026-11-22T23:30:00Z")) && !HRx.stocksOpen(Date.parse("2026-11-22T23:30:00Z")), "market hours: stocks Mon-Fri 9:30-4:30, futures Sun 6 PM-Fri 5 PM");
    let asks = []; const keepF = fetcher; global.__hours = true;
    const spyAsk = (u) => { if (/\/api\/(scan|trades)\?tf=/.test(String(u)) && !/&s=/.test(String(u))) asks.push(String(u).replace(/^.*\/api\//, "")); };
    const wrap = async (u, o) => { spyAsk(u); return keepF(u, o); };
    fetcher = wrap;
    db.delete("tf:lastrun"); const wk = await invoke2("api/notify.js", "GET", sat); const a1 = asks.slice(); asks = [];
    ok(wk.body.ran === false && /weekend/.test(wk.body.reason) && a1.length === 0 && HRx.weekend(sat) && HRx.weekend(Date.parse("2026-11-20T22:30:00Z")) && !HRx.weekend(Date.parse("2026-11-20T21:30:00Z")) && HRx.weekend(Date.parse("2026-11-22T22:30:00Z")) && !HRx.weekend(Date.parse("2026-11-22T23:30:00Z")),
      "weekend (Fri 5 PM to Sun 6 PM ET): the alert check does nothing at all", JSON.stringify(wk.body));
    ok(Math.round(HRx.secsToOpen(HRx.futuresOpen, sat) / 3600) === 32 && Math.round(HRx.secsToOpen(HRx.stocksOpen, sat) / 3600) === 48, "while closed, results are kept until the market next opens (Saturday 10 AM: futures 32 h, stocks 48 h)");
    db.delete("tf:lastrun"); await invoke2("api/notify.js", "GET", mon); const a2 = asks.slice(); asks = [];
    db.delete("tf:lastrun"); await invoke2("api/notify.js", "GET", monB); const a3 = asks.slice(); asks = [];
    fetcher = keepF; delete global.__hours;
    ok(a1.length === 0 && a2.some((u) => /^scan/.test(u)) && a2.some((u) => /^trades/.test(u)) && !a3.some((u) => /^scan/.test(u)) && a3.some((u) => /^trades/.test(u)), "the alert check skips scans while markets are closed, and scans stocks once per 4-hour candle", JSON.stringify([a1, a2, a3])); }
  { // On Vercel the check answers at once and finishes in the background (the scheduler hangs up after 30 s).
    const mon = Date.parse("2026-11-23T15:00:00Z"), SYM = Symbol.for("@vercel/request-context"), waits = [], keepCtx = globalThis[SYM], saved = global.fetch, realNow = Date.now;
    globalThis[SYM] = { get: () => ({ waitUntil: (p) => waits.push(p) }) };
    global.fetch = fetcher; Date.now = () => mon; process.env.KV_REST_API_URL = "https://kv.test"; process.env.KV_REST_API_TOKEN = "t"; process.env.TF_ALL_HOURS = "";
    db.delete("tf:lastrun"); db.delete("tf:checked");
    let r0;
    try {
      r0 = await new Promise((r) => { const res = { statusCode: 200, setHeader() {}, end(b) { r(JSON.parse(b)); } }; require(path.join(ROOT, "api/notify.js"))({ method: "GET", url: "/api/notify", headers: { host: "x.test" } }, res); });
      await Promise.all(waits);
    } finally { globalThis[SYM] = keepCtx; global.fetch = saved; Date.now = realNow; delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN; }
    ok(r0.started === true && waits.length === 1 && db.has("tf:lastrun"), "on Vercel the alert check answers \"started\" right away and does the work after (waitUntil), so the 30-second scheduler doesn't cut it off", JSON.stringify(r0) + " waits " + waits.length); }
  { // Once per candle: a second call with no new candle close stops after a few database reads.
    global.__hours = true; db.delete("tf:lastrun"); db.delete("tf:checked");
    const g1 = await invoke2("api/notify.js", "GET", Date.parse("2026-11-23T15:10:00Z")); db.delete("tf:lastrun");
    const g2 = await invoke2("api/notify.js", "GET", Date.parse("2026-11-23T15:40:00Z")); db.delete("tf:lastrun");
    const g3 = await invoke2("api/notify.js", "GET", Date.parse("2026-11-23T19:10:00Z")); delete global.__hours;
    ok(g1.body.ran === true && g2.body.ran === false && /no new candle/.test(g2.body.reason) && g3.body.ran === true, "the alert check does its work once per candle close; calls in between stop right away (page loads cost almost nothing)", [g1.body, g2.body, g3.body].map((x) => JSON.stringify(x)).join(" | ")); }
  { const vj = JSON.parse(fs.readFileSync(path.join(ROOT, "vercel.json"), "utf8")), html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
    ok(Array.isArray(vj.crons) && vj.crons.length === 1 && vj.crons[0].path === "/api/notify" && /^\d+ \d+ \* \* [\d-]+$/.test(vj.crons[0].schedule) && /fetch\("\/api\/notify"/.test(html),
      "the alert check runs when the page loads, plus once a day from Vercel's scheduler (the free plan allows one run a day)", JSON.stringify(vj.crons)); }
  { // 1. Crude: closed the day before the front contract's last trading day. 2. Stocks: earnings in 2 days -> one warning.
    const TLx = require(path.join(ROOT, "api/_trendlines.js"));
    ok(TLx.crudeDaysLeft("2026-11-19") === 1 && TLx.crudeDaysLeft("2026-11-20") === 0 && TLx.crudeDaysLeft("2026-11-23") === null, "crude: trading days left before the contract switch (Nov 2026: last day Nov 20)");
    const keep = site, KC = "4H|MCL=F|4H|break|long|1", KS = "4H|QQQ|4H|break|long|1";
    H("tf:live").set(KC, JSON.stringify({ key: "MCL=F|4H|break|long|1", view: "4H", sym: "MCL=F", kind: "futures", tf: "4H", setup: "break", dir: "long", entry: 80, stop: 78, risk: 2, t: 1, seen: NOW, status: "open", rv: "3" }));
    H("tf:live").set(KS, JSON.stringify({ key: "QQQ|4H|break|long|1", view: "4H", sym: "QQQ", kind: "stocks", tf: "4H", setup: "break", dir: "long", entry: 500, stop: 490, risk: 10, t: 1, seen: NOW, status: "open", rv: "3" }));
    site = { trades: { markets: [{ sym: "MCL=F", kind: "futures", price: 81, signals: [], watch: [] }] }, scan: { markets: [{ sym: "QQQ", kind: "stocks", price: 505, signals: [], watch: [] }] }, track: { markets: [] } };
    db.delete("tf:lastrun"); pushed.length = 0;
    const nov19 = Date.parse("2026-11-19T15:00:00Z");
    global.__earn = { earnings: { QQQ: { date: "2026-11-21", when: "after close" } } };
    await invoke2("api/notify.js", "GET", nov19);
    const c = JSON.parse(H("tf:live").get(KC)), q = JSON.parse(H("tf:live").get(KS)), msgs = pushed.map((x) => open(x.body));
    ok(c.status === "closed" && c.how === "contract switch" && c.exitPx === 81 && msgs.some((m) => /Exit BUY MCL/.test(m.title) && /before the contract switches/.test(m.body)), "an open crude trade is closed the day before the contract switch, with an Exit alert", JSON.stringify(c).slice(0, 160));
    ok(q.status === "open" && q.earnWarned === "2026-11-21" && msgs.filter((m) => /Earnings soon: QQQ/.test(m.title)).length === 1, "an open stock trade with earnings in 2 days gets one warning", JSON.stringify(msgs.map((m) => m.title)));
    db.delete("tf:lastrun"); pushed.length = 0; await invoke2("api/notify.js", "GET", nov19);
    ok(!pushed.map((x) => open(x.body)).some((m) => /Earnings soon/.test(m.title)), "the earnings warning is sent only once");
    H("tf:live").delete(KC); H("tf:live").delete(KS); site = keep; delete global.__earn; }
  { // Focus: a stock callout outside every phone's Focus list isn't recorded (the Live record only counts what you were told).
    const subs = H("tf:subs"), ep = [...subs.keys()][0], sub0 = subs.get(ep), su = JSON.parse(sub0);
    su.prefs = { ...su.prefs, focus: { stocks: ["AAPL"] } }; subs.set(ep, JSON.stringify(su));
    const fSig = { tf: "4H", setup: "break", grade: "A+", dir: "long", entry: 50, stop0: 49, stop: 49, risk: 1, t: NOW - 1800, status: "open", nowR: 0.1 };
    const keepS = site; site = { scan: { markets: [{ sym: "QQZ", kind: "stocks", price: 50.1, signals: [fSig], watch: [] }] } };
    db.delete("tf:lastrun"); await invoke("api/notify.js", "GET"); site = keepS; subs.set(ep, sub0);
    ok(![...H("tf:live").values()].some((v) => JSON.parse(v).sym === "QQZ"), "Focus: a stock callout outside your Focus list isn't recorded in the Live record"); }
  { const stSig = { tf: "4H", setup: "break & retest", grade: "A+", dir: "long", entry: 100, stop0: 98, stop: 98, risk: 2, t: NOW - 1800, status: "open", nowR: 0.1, target: { price: 105, tf: "Daily", r: 2.5 } };
    const keepSite = site; site = { scan: { markets: [{ sym: "XYZ", kind: "stocks", price: 100.2, signals: [stSig], watch: [] }] }, options: { price: 100.1, contracts: [{ contract: "XYZ261218C00100000", type: "call", strike: 100, expiry: "2026-12-18", dte: 31, mid: 4, delta: 0.6, gamma: 0.05, theta: -0.06, iv: 30, spreadPct: 3, atStop: 2.9 }] } };
    db.delete("tf:lastrun"); await invoke("api/notify.js", "GET"); const keepSite2 = site; site = keepSite;
    const sx = [...H("tf:live").values()].map((v) => JSON.parse(v)).find((v) => v.sym === "XYZ");
    ok(sx && sx.opt && sx.opt.mid === 4 && sx.opt.theta === -0.06 && sx.opt.atStop === 2.9 && sx.target && sx.target.tf === "Daily", "a stock callout saves its target line, its chart's S/R levels and the suggested option contract (price, delta, time decay, spread) for the recent-trades estimate", JSON.stringify(sx && sx.opt));
    { // An open stock trade with no contract saved gets the best one looked up and saved (HOOD).
      const lv = H("tf:live"), k0 = [...lv.keys()].find((k) => JSON.parse(lv.get(k)).sym === "XYZ"), x0 = JSON.parse(lv.get(k0)); delete x0.opt; lv.set(k0, JSON.stringify(x0));
      const keep2 = site; site = { ...keepSite2, }; db.delete("tf:lastrun"); await invoke("api/notify.js", "GET"); site = keep2;
      const x1 = JSON.parse(lv.get(k0));
      ok(x1.opt && x1.opt.contract === "XYZ261218C00100000" && x1.opt.late > 0 && x1.opt.price === 100.1, "an open stock trade without a contract gets the best one looked up and saved, with when and the stock price", JSON.stringify(x1.opt)); }
    [...H("tf:live").keys()].filter((k) => k.includes("XYZ")).forEach((k) => H("tf:live").delete(k)); }
  db.delete("tf:lastrun"); pushed.length = 0;
  site = { trades: { markets: [mk(1999, { ...sig, nowR: 0.4, stop: 1990.5 })] } };
  await invoke("api/notify.js", "GET");
  { const mv = pushed.map((x) => open(x.body)); ok(mv.length === 1 && /^Move stop/.test(mv[0].title) && /New stop 1990\.5/.test(mv[0].body), "every stop move (each new 4-hour candle) sends a Move stop alert, not only big ones", JSON.stringify(mv)); }
  db.delete("tf:lastrun"); pushed.length = 0;
  site = { trades: { markets: [mk(1980, { ...sig, status: "closed", exitR: -1, exitHow: "stop order", exitPx: 1989 })] } };
  await invoke("api/notify.js", "GET");
  const m4 = pushed.map((x) => open(x.body));
  ok(m4.length === 1 && m4[0].title === "Exit BUY MGC: −1.0%" && /Stop order hit at 1989/.test(m4[0].body), "exit alerts: the phone is told when the trade closes, with the result", JSON.stringify(m4));
  const l2 = (await invoke("api/push.js", "GET")).body.live[0];
  ok(l2.status === "closed" && l2.exitR === -1, "when the trade closes, the live record keeps its result", JSON.stringify(l2));
  ok((await invoke("api/push.js", "POST", { action: "unsubscribe", endpoint: sub.endpoint })).body.ok && !H("tf:subs").has(sub.endpoint), "a phone can turn alerts off");
  return { configured: true, publicKey: info.body.publicKey, live: [{ ...l2, t: NOW - 86400 * 3 }, { ...l2, key: "b", status: "open", exitR: null, nowR: 0.3 }] };
}

async function alertPageTests(browser, body, scanBody, pushBody) {
  console.log("Phone alerts on the page");
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } }), errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  ok(/addEventListener\("push"/.test(await (await fetch("http://127.0.0.1:" + PORT + "/sw.js")).text()), "the alert helper (sw.js) is served");
  await page.route("**/api/trades**", (r) => r.fulfill({ json: body }));
  await page.route("**/api/scan**", (r) => r.fulfill({ json: scanBody }));
  await page.route("**/api/news**", (r) => r.fulfill({ json: NEWS }));
  await page.route("**/api/earnings**", (r) => r.fulfill({ json: EARN }));
  await page.route("**/api/push**", (r) => r.fulfill({ json: pushBody }));
  await page.clock.setFixedTime(NOW * 1000);
  await page.goto("http://127.0.0.1:" + PORT + "/");
  await page.waitForFunction(() => /Updated/.test(document.getElementById("sub").textContent), null, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(200);
  const tr = await page.locator(".trk").first().textContent();
  ok(/Live record: futures, since .*−1\.0%.*1 closed · 0% wins · 1 open \(now [+−]\d+\.\d%\)/.test(tr), "the Live record box shows the callouts the site sent: closed result, wins, and the open ones now", tr.slice(0, 300));
  { let pushAsks = 0, tradeAsks = 0; const onReq = (q) => { if (/\/api\/push/.test(q.url())) pushAsks++; if (/\/api\/trades\?/.test(q.url()) && !/ct=|wchart|look=/.test(q.url())) tradeAsks++; };
    page.on("request", onReq);
    await page.evaluate(() => { lastRefresh = 0; document.dispatchEvent(new Event("visibilitychange")); });
    await page.waitForTimeout(400);
    const after1 = [pushAsks, tradeAsks];
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))); // again right away: skipped
    await page.waitForTimeout(300);
    page.off("request", onReq);
    ok(after1[0] >= 1 && after1[1] >= 1 && pushAsks === after1[0], "reopening the site always refreshes prices, callouts, tracking and recent trades (not twice within 15 seconds)", JSON.stringify([after1, pushAsks])); }
  const rtClosed = (await page.locator(".rtr").count()) === 1 && (await page.locator(".rtr .trr").count()) === 0 && /Recent trades \(1\)/.test(await page.locator(".rtr").textContent());
  await page.click(".rtr .rtog");
  const rtSaved = await page.evaluate(() => store.get("recentOpen", false));
  ok(rtClosed && rtSaved === true, "recent trades start closed (just the title) and open from the title; remembered per browser");
  const rt = (await page.locator(".rtr").count()) ? await page.locator(".rtr").textContent() : "";
  ok(/Recent trades \(1\) · −1\.0%/.test(rt) && /MGC long/.test(rt) && /Entry 1,?995(\.0)? → Exit 1,?989(\.0)?Why it exited: price traded through the stop order at 1,?989(\.0)?\. The stop sits just past the safety line/.test(rt) && !/As an option/.test(rt), "recent trades: finished callouts with the entry and exit prices the site gave, how they ended and the result", rt.slice(0, 200));
  const wx = await page.evaluate(() => [whyExit({ how: "take profit", dir: "short", levels: [{ p: 49.26, n: 4, side: "S" }, { p: 47.85, n: 7, side: "S" }] }, 49.12, 2), whyExit({ how: "take profit", dir: "short", target: { tf: "Weekly" }, levels: [{ p: 47.85, n: 7, side: "S" }] }, 49.12, 2)]);
  const wx2 = await page.evaluate(() => [whyExit({ how: "take profit", dir: "short", exitTo: { kind: "line", tf: "Weekly", price: 49.12, t0: 1741000000, p0: 33.07, t1: 1786000000, p1: 47.5 } }, 49.12, 2), whyExit({ how: "take profit", dir: "long", exitTo: { kind: "sr", price: 52.3, touches: 5 } }, 52.3, 2)]);
  ok(/^price reached the Weekly trendline at 49\.12 \(drawn from Mar \d+, 2025 at 33\.07 to Aug \d+, 2026 at 47\.50\)/.test(wx2[0]) && /^price hit resistance at 52\.30, a level price turned at 5 times/.test(wx2[1]), "why it exited: names the exact trendline (chart, its two points) or the S/R level the trade exited at", wx2.join(" | "));
  ok(/^price hit support at 49\.26 \(price turned there 4 times\) at 49\.12, where the target trendline also was/.test(wx[0]) && /^price reached the target \(the Weekly trendline\) at 49\.12/.test(wx[1]), "why it exited: names the S/R level when the exit price is right at one", wx.join(" | "));
  await page.route("**/api/trades**ct=555**", (r) => r.fulfill({ json: { at: Date.now(), markets: [{ sym: "MGC=F", trade: { t: 555, exitTo: { kind: "line", tf: "Weekly", price: 2010, t0: 1741000000, p0: 1800, t1: 1786000000, p1: 1990 } } }] } }));
  await page.evaluate(() => { pushInfo.live = pushInfo.live.concat([{ key: "MGC=F|4H|bounce|long|555", sym: "MGC=F", kind: "futures", view: "4H", setup: "bounce", dir: "long", entry: 1995, risk: 5, t: 555, closedAt: Date.now(), status: "closed", exitR: 3, exitPx: 2010, how: "take profit" }]); folds.recentBox = true; render(); });
  await page.waitForFunction(() => /Weekly trendline at 2,?010/.test((document.querySelector(".rtr") || {}).textContent || ""), null, { timeout: 4000 }).catch(() => {});
  const bf = await page.evaluate(() => (document.querySelector(".rtr") || {}).textContent || "");
  ok(/price reached the Weekly trendline at 2,?010(\.0)? \(drawn from/.test(bf), "older take-profit trades look up which trendline they hit", bf.slice(0, 200));
  await page.evaluate(() => { pushInfo.live = pushInfo.live.filter((x) => x.t !== 555); render(); });
  const oo = await page.evaluate(() => optName({ kind: "stocks", sym: "BAC", dir: "short", entry: 49.45, opt: { type: "put", strike: 50, expiry: "2026-12-18", mid: 1.85, manual: true } }).replace(/<[^>]+>/g, ""));
  ok(oo === "BAC Dec 18 $50 put · bought at 1.85", "tracking shows an open stock trade's option contract in its Exit plan (no second %; the breakdown is in Recent trades)", oo);
  const tr2 = await page.evaluate(() => { const x = { kind: "stocks", sym: "BAC", dir: "short", entry: 49.45, risk: 1.524, nowR: 0.35, status: "open", t: Math.floor(Date.now() / 1000) - 10 * 86400, opt: { type: "put", strike: 50, expiry: "2026-12-18", mid: 1.85, delta: -0.576, gamma: 0.1044, theta: -0.023, spreadPct: 3.6, atStop: 1.09 } }; return [tradeR(x, { price: 48.92 }), optEst(x, 48.92).total, tradeR({ ...x, opt: null }, { price: 48.92 }), tradeR({ ...x, status: "closed", exitR: 1, exitPx: 47.93, closedAt: Date.now() }, null), optEst({ ...x, closedAt: Date.now() }, 47.93).total]; });
  ok(Math.abs(tr2[0] - tr2[1]) < 1e-9 && Math.abs(tr2[2] - (49.45 - 48.92) / 1.524) < 1e-6 && Math.abs(tr2[3] - tr2[4]) < 1e-9 && tr2[0] < tr2[2], "stock trades with an option count the option's result (after time decay and spread) in tracking and the live record", JSON.stringify(tr2));
  { const late = await page.evaluate(() => { const x = { kind: "stocks", sym: "HOOD", dir: "short", entry: 72, t: 0, opt: { type: "put", strike: 70, expiry: "2027-01-15", mid: 4, delta: -0.6, gamma: 0, theta: 0, spreadPct: 0, atStop: 2, price: 69, late: Date.now() } };
      return [optEst(x, 69).total, optName(x)]; });
    ok(Math.abs(late[0]) < 0.01 && /looked up .*, stock at 69\.00/.test(late[1]), "a contract looked up after the callout counts from its own quote (no move yet at that price) and says when", JSON.stringify(late)); }
  { const nn = await page.evaluate(() => {
      // Opening the site: no pop-ups for callouts you can't get into, and none at all when phone alerts already sent them.
      const N0 = window.Notification, made = []; window.Notification = function (t) { made.push(t); }; window.Notification.permission = "granted";
      const k0 = { seen: store.get("seen", null), alerts: store.get("alerts", false), push: store.get("push", false) };
      const run = (push) => { made.length = 0; store.set("seen", { x: Date.now() }); store.set("alerts", true); store.set("push", push); notifyNew(); return made.slice(); };
      const withPush = run(true), noPush = run(false);
      const enterable = data.markets.reduce((a, m) => a + (m.signals || []).filter((q) => canEnter(q) && inFocus(m.sym, m.kind)).length, 0);
      window.Notification = N0; store.set("seen", k0.seen); store.set("alerts", k0.alerts); store.set("push", k0.push);
      return { withPush: withPush.length, noPush: noPush.length, enterable };
    });
    ok(nn.withPush === 0 && nn.noPush === Math.min(3, nn.enterable), "opening the site: no repeat pop-ups when phone alerts are on, and only for callouts you can still get into", JSON.stringify(nn)); }
  { const le = await page.evaluate(() => lateEntry({ price: 164.88 }, { status: "open", nowR: 0.19, t: Math.floor(Date.now() / 1000) - 3600, entry: 161.83, stop: 146.2, risk: 15.63 }, 2).replace(/<[^>]+>/g, ""));
    ok(le === "Now 164.88 · risk 18.68 (1.2× the callout's)", "getting in late: the entry box shows today's price and the real risk from it", le); }
  const oe = await page.evaluate(() => optEst({ entry: 100, t: 0, closedAt: 3 * 86400 * 1000, opt: { mid: 4, delta: 0.6, gamma: 0.05, theta: -0.06, spreadPct: 3, atStop: 2.9 } }, 103));
  ok(oe && Math.abs(oe.move - (0.6 * 3 + 0.5 * 0.05 * 9) / 1.1) < 1e-6 && Math.abs(oe.decay + (0.06 * 3) / 1.1) < 1e-6 && Math.abs(oe.spread + 0.12 / 1.1) < 1e-6 && Math.abs(oe.total - (oe.move + oe.decay + oe.spread)) < 1e-6, "stock option estimate: the move (delta, gamma) minus time decay for the days held and the spread, as account % at 1% risk", JSON.stringify(oe));
  const box = page.locator(".ofold");
  ok((await box.count()) === 1 && /Open \(1\) · tracking · [+−]\d+\.\d%/.test(await box.locator(".ohead").textContent()) && (await box.locator(".trr", { hasText: /MGC\s*(LONG|SHORT).*since/ }).count()) === 1, "the tracking box shows its title and the newest open callout without tapping");
  const og = await box.locator(".otr").first().textContent(), ow = await box.textContent();
  { const got = await page.evaluate(async () => {
      // A trade with no saved points: the page loads its chart quietly and fills in the Action line row.
      const L = { t0: 1790000000, p0: 1900, t1: 1793000000, p1: 1950 }, x = pushInfo.live.find((q) => q.status === "open"), keep = { ...x };
      delete x.linePts; delete x.safetyPts; delete wcharts["O" + x.sym + "|" + x.t + "|" + x.dir];
      const f0 = window.fetch; window.fetch = async (u) => /ct=/.test(u) ? { json: async () => ({ markets: [{ sym: x.sym, trade: { chart: { line: L, safety: { t0: 1791000000, p0: 1990, t1: 1792000000, p1: 1960 } } } }] }) } : f0(u);
      render(); await new Promise((r) => setTimeout(r, 300));
      const txt = document.querySelector(".ofold").textContent; window.fetch = f0; Object.assign(x, keep); delete wcharts["O" + x.sym + "|" + x.t + "|" + x.dir]; render();
      return txt + " || keys " + Object.keys(wcharts).join(",");
    });
    ok(/Action line\s*A .*1,900\.0/.test(got) && /Safety line\s*A .*1,990\.0/.test(got), "tracking: a trade with no saved points fills them in right away from its chart", got.slice(-400)); }
  ok(await page.evaluate(() => { const o = document.querySelector(".ofold"), keep = pushInfo.live, x = keep.find((q) => q.status === "open"); pushInfo.live = keep.concat([{ ...x, t: x.t - 3600, key: x.key + "b" }]); folds.openLive = true; render();
      const blocks = [...document.querySelectorAll(".ofold .otr")], ok2 = blocks.length === 2 && getComputedStyle(blocks[1]).borderTopStyle === "solid" && getComputedStyle(blocks[0]).borderTopStyle === "none";
      pushInfo.live = keep; folds.openLive = false; render(); return ok2; }), "tracking: a line separates each trade from the next");
  ok(/Entry\s*Entry\s*[\d,.]+\w{3}, \w{3} \d+, \d+:\d\d (AM|PM) CT 4H candle/.test(og) && (await box.locator(".trr.oth .sym").count()) >= 1, "tracking: the entry box says which candle to look at, and each trade's name stands out", og.slice(0, 120));
  ok(/Price [\d,.]+/.test(await box.locator(".trr.oth").first().textContent()) && (await box.locator(".otg").count()) === 0 && /Entry\s*Entry.*Exit plan/.test(og) && /Exit plan/.test(ow) && /(Stop Loss|Take Profit 1\.0)\s*a 4H candle hits [\d,.]+/.test(ow) && !/Main exit/.test(ow), "each open trade shows entry, current price, the trailing stop and the target, and what ends it", og + " | " + ow);
  const og2 = await page.evaluate(() => { const x = pushInfo.live.find((q) => q.status === "open"), keep = { ...x }; Object.assign(x, { safetyPts: { t0: 1790775000, p0: 1900, t1: 1794421800, p1: 1950 }, stopLive: x.stop + (x.dir === "long" ? 3 : -3), line: x.stop + (x.dir === "long" ? 4 : -4), target: { price: x.dir === "long" ? 9999 : 0.5, tf: "Weekly" }, levels: [{ p: x.dir === "long" ? 99999 : 1, n: 5, side: x.dir === "long" ? "R" : "S" }] }); render(); const t = document.querySelector(".ofold").textContent; Object.keys(x).forEach((k) => delete x[k]); Object.assign(x, keep); render(); return t; });
  ok(/(Stop Loss|Take Profit 1\.0)\s*a 4H candle hits ([\d,.]+) OR a 4H candle closes through the safety line before price reaches \2 \((locks in \+|-)[\d.]+%( if hit)?\)|breakeven/.test(og2) && /Take Profit 2\.0\s*price reaches [\d,.]+ · the higher timeframe trendline ahead/.test(og2) && !/Take Profit 3\.0/.test(og2) && !/Stop Loss 2|Level ahead|site's target/.test(og2), "tracking: one Stop Loss row (stop price OR a 4H close through the safety line first) and a Take Profit row (the bigger-timeframe line or S/R level), no Stop Loss 2 and no levels ahead", og2.slice(0, 600));
  { const flip = await page.evaluate(() => { const x = pushInfo.live.find((q) => q.status === "open"), keep = { ...x }, sg = x.dir === "long" ? 1 : -1, out = [];
      [x.entry - sg * 0.5 * x.risk, x.entry + sg * 0.8 * x.risk].forEach((st) => { Object.assign(x, { stopLive: st }); render(); out.push(document.querySelector(".ofold").textContent); });
      Object.keys(x).forEach((k) => delete x[k]); Object.assign(x, keep); render(); return out; });
    ok(/Stop Loss\s*a 4H candle hits [\d,.]+ OR .*\(-0\.5% if hit\)/.test(flip[0]) && !/Take Profit 1\.0/.test(flip[0]) && /Take Profit 1\.0\s*a 4H candle hits [\d,.]+ OR .*\(locks in \+0\.8%\)/.test(flip[1]) && !/Stop Loss\s*a 4H/.test(flip[1]), "the stop row is called Stop Loss while it loses money and Take Profit 1.0 once it has trailed past the entry", flip.map((t) => t.slice(t.indexOf("Exit plan"), t.indexOf("Exit plan") + 220)).join(" | ")); }
  { const t3 = await page.evaluate(() => { const x = pushInfo.live.find((q) => q.status === "open"), keep = { ...x }, L = x.dir === "long"; x.target = { price: L ? 9000 : 2, tf: "S/R", touches: 6, r: 2, line: { price: L ? 9999 : 1, r: 3 }, sr: { price: L ? 9000 : 2, touches: 6, r: 2 } }; render(); const t = document.querySelector(".ofold").textContent; Object.keys(x).forEach((k) => delete x[k]); Object.assign(x, keep); render(); return t; });
    ok(/Take Profit 2\.0\s*price reaches [\d,.]+ \(\+3\.0%\) · the higher timeframe trendline ahead/.test(t3) && /Take Profit 3\.0\s*price reaches [\d,.]+ \(\+2\.0%\) · the (resistance|support) level ahead \(turned 6×\)/.test(t3) && t3.indexOf("Take Profit 2.0") > t3.indexOf("Stop Loss") && t3.indexOf("Take Profit 3.0") > t3.indexOf("Take Profit 2.0"), "tracking: Stop Loss, then Take Profit 2.0 (higher timeframe trendline), then Take Profit 3.0 (S/R level), each its own row", t3.slice(0, 600)); }
  ok(/Safety line\s*A .*Sep 30.*candle, (low|high) 1,900\.0\s*B .*Nov 11.*candle, (low|high) 1,950\.0/.test(og2), "tracking names the safety line by its two points (a stop that trailed shows where it is now and where it started; the exit line names the safety line and target", og2.slice(0, 400));
  ok(!/BUY|SELL/.test(await box.locator(".trr").first().textContent()) && /Already running callout\(s\) the site sent earlier\. Do not enter into the trade\(s\) if it’s too far from the entry points\. \*ENTER AT OWN RISK\*/.test(await box.textContent()) && (await box.locator(".omore").count()) === 0, "open callouts read as a status (MGC long), with the enter-at-own-risk note; no Show more with just one");
  ok(await page.evaluate(() => { const o = document.querySelector(".ofold"), g = document.querySelector(".gi.none, [data-fold=live]"); return !!o && !!g && !!(g.compareDocumentPosition(o) & Node.DOCUMENT_POSITION_FOLLOWING); }), "Get In Now (or No Valid Entries Yet) comes before the tracking box");
  const om = await page.evaluate(() => { pushInfo.live = pushInfo.live.concat([{ ...pushInfo.live.find((x) => x.status === "open"), key: "c", t: 1, sym: "MCL=F" }, { ...pushInfo.live.find((x) => x.status === "open"), key: "d", t: 2, sym: "MCL=F" }]); render(); const b = document.querySelector(".ofold"); return [b.querySelectorAll(".trr").length, (b.querySelector(".omore") || {}).textContent]; });
  await page.click(".ofold .omore");
  const om2 = await page.evaluate(() => [document.querySelectorAll(".ofold .trr").length, document.querySelector(".ofold .omore").textContent]);
  ok(om[0] === 1 && om[1] === "▾ Show 2 more" && om2[0] === 3 && om2[1] === "▴ Show less", "with more open callouts: one shows, tap Show 2 more to see the rest", JSON.stringify([om, om2]));
  const dup = await page.evaluate(() => {
    const m = data.markets.find((q) => !q.error && q.kind === kind && (q.signals || []).length);
    if (!m) return null;
    const sg = m.signals[0], keep = { ...sg };
    Object.assign(sg, { status: "open", liveThrough: false, nowR: 0.1, t: Math.floor(Date.now() / 1000) - 3600 });
    const key = m.sym + "|" + sg.tf + "|" + sg.setup + "|" + sg.dir + "|" + sg.t;
    pushInfo.live = pushInfo.live.concat([{ key, view: chartTF(), sym: m.sym, kind: m.kind, tf: sg.tf, setup: sg.setup, dir: sg.dir, entry: sg.entry, stop: sg.stop, risk: sg.risk, t: sg.t, status: "open" }]);
    render(); folds.openLive = true; render();
    const inTrack = () => [...document.querySelectorAll(".ofold .trr")].some((r) => r.textContent.includes(show(m.sym)) && r.textContent.includes(String(sg.setup)));
    const a = inTrack();
    sg.nowR = 0.8; render(); const b = inTrack();
    Object.assign(sg, keep); pushInfo.live = pushInfo.live.filter((x) => x.key !== key); render();
    return [a, b];
  });
  ok(dup && dup[0] === false && dup[1] === true, "a callout still in Get In Now isn't also listed in tracking; it moves there once it's 0.5R past entry", JSON.stringify(dup));
  const gAll = TLM.scan(load("yahoo_GC.json"), load("yahoo_daily_GC.json"), { sym: "MGC=F", now: NOW, all: true, tfs: ["4H"] }), withTrade = { ...gAll, sym: "MGC=F", trade: gAll.signals.slice(-1)[0] };
  let ctAsk = "";
  await page.route("**/api/trades**ct=**", (r) => { ctAsk = decodeURIComponent(r.request().url()); r.fulfill({ json: { at: Date.now(), markets: [withTrade] } }); });
  await page.locator(".ofold [data-och]").first().click();
  await page.waitForSelector(".ofold .chart svg", { timeout: 5000 }).catch(() => {});
  await page.locator(".ofold .fh", { hasText: "Every line" }).first().click().catch(() => {});
  ok(/ct=\d+&cd=(long|short)/.test(ctAsk) && (await page.locator(".ofold .chart svg").count()) === 1 && (await page.locator(".ofold .lns .lnr").count()) >= 2, "tracking box: 📈 Chart shows that callout's own chart and lines", ctAsk);
  await page.locator(".ofold [data-och]").first().click();
  ok((await page.locator(".ofold .chart").count()) === 0, "tapping again hides it");
  await page.unroute("**/api/trades**ct=**");
  if (!(await page.evaluate(() => !!folds.track))) await page.click("[data-fold=track]"); // the live chart opens from Chart
  const trD = await page.locator(".trk").textContent();
  ok((await page.locator(".trk .lchart svg polyline").count()) === 1 && /Live callouts: 1 closed, dashed = open now/.test(trD), "the Live record's Chart button charts the live callouts (closed ones, open one dashed)");
  await page.click("[data-fold=track]");
  const lc = await page.evaluate(() => [liveChart([{ status: "closed", exitR: 2, closedAt: 1 }, { status: "closed", exitR: -1, closedAt: 2 }]), liveChart([{ status: "open", nowR: 0.5 }])]);
  ok((lc[0].match(/<circle/g) || []).length === 2 && /var\(--gd\)/.test(lc[0]) && /starts when the first callout closes/.test(lc[1]), "live chart: one dot per closed callout, green when ahead; waits for the first closed one");
  await page.click("[data-tab=watch]"); await page.click("[data-k=stocks]");
  const n = await page.locator("[data-lal]").count();
  ok(n > 0 && /Alert me at this line/.test(await page.locator("[data-lal]").first().textContent()), "watch-list lines have an Alert me button", n);
  page.once("dialog", (d) => { ok(/Turn on 🔔 Alerts/.test(d.message()), "Alert me asks you to turn on alerts first", d.message()); d.dismiss(); });
  await page.locator("[data-lal]").first().click();
  await page.waitForTimeout(200);
  ok(!errors.length, "no page errors with phone alerts", errors.join(" | "));
  await page.close();
}

async function rankPageTests(browser, body, scanBody) {
  console.log("Respects trendlines list");
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } }), errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const syms = scanBody.markets.map((m) => m.sym), inList = syms[0], outList = syms.find((x) => x !== inList);
  const ranks = [{ sym: inList, trades: 9, wins: 6, totalR: 8.2 }, { sym: "ZZZZ", trades: 5, wins: 3, totalR: 4.1 }].concat(["SOFI", "HOOD", "COIN", "MSTR", "PLTR", "RBLX"].map((sym, i) => ({ sym, trades: 4, wins: 2, totalR: 3 - i * 0.3 })));
  await page.route("**/api/trades**", (r) => r.fulfill({ json: body }));
  await page.route("**/api/scan**", (r) => r.fulfill({ json: { ...scanBody, ranks } }));
  await page.route("**/api/news**", (r) => r.fulfill({ json: NEWS }));
  await page.route("**/api/earnings**", (r) => r.fulfill({ json: EARN }));
  await page.clock.setFixedTime(NOW * 1000);
  await page.goto("http://127.0.0.1:" + PORT + "/");
  await page.waitForFunction(() => /scanned/.test(document.getElementById("sub").textContent), null, { timeout: 5000 }).catch(() => {});
  await page.click("[data-k=stocks]");
  ok((await page.locator(".rkb").count()) === 0, "the ranked box isn't on Callouts");
  await page.click("[data-tab=watch]");
  const box = page.locator(".rkb");
  ok((await box.count()) === 1 && (await box.locator(".trr").count()) === 5 && /1\. /.test(await box.locator(".trr").first().textContent()) && /\+8\.2%/.test(await box.textContent()) && !/risking 1% on each trade/.test(await box.textContent()), "Stocks watch list: a ranked Respects trendlines box with the top 5");
  { const notes = await box.locator(".trr + .note").allTextContents();
    ok(notes.length === 5 && notes.every((t) => /Callout now|Near a line|No line nearby/.test(t)) && notes.some((t) => /Callout now|Near a line/.test(t)), "each ranked stock says where it is now", notes.join(" | ")); }
  ok(/Respects trendlines · last 2 years/.test(await box.textContent()), "the ranking says it's from 2 years once the daily 2-year numbers load");
  await box.locator("[data-fold=ranks]").click();
  ok((await page.locator(".rkb").locator(".trr").count()) === 7, "Show all opens the whole list (only stocks with heavily traded options)");
  await page.click("[data-k=futures]");
  ok((await page.locator(".rkb").count()) === 0, "the ranked box is only on Stocks");
  const ftags = await page.locator("article.wc .tag").allTextContents();
  ok((await page.locator(".fb").count()) === 0 && ftags.some((t) => /^2-yr: \d+ trades · [+−]\d+\.\d%$/.test(t)), "Futures watch boxes show the 2-yr tag (trades and result), like stocks", ftags.filter((t) => /2-yr/.test(t)).join(" | "));
  await page.click("[data-k=stocks]");
  const shown = await page.locator(".c .sym").allTextContents();
  ok(shown.includes(inList) && !shown.includes(outList) && !shown.includes("ZZZZ"), "Focus: only the top ranked stocks with heavily traded options show", shown.join());
  { const wd = await page.locator("article.wc .wl3", { hasText: "Draw it:" }).allTextContents();
    ok(wd.length >= 1 && wd.every((t) => /Draw it: A .*candle, (high|low) [\d,.]+B .*candle, (high|low) [\d,.]+/.test(t)), "watch list: every box says where to put point A and point B", (wd[0] || "") + " (" + wd.length + " of " + (await page.locator("article.wc").count()) + ")"); }
  { const ol = await page.evaluate(async () => {
      // Tracking: the best option contract sits under the stock's name: the saved one, or looked up once if none was saved.
      const keep = pushInfo.live, base = { view: "4H", kind: "stocks", tf: "4H", setup: "break", status: "open", risk: 1, nowR: 0.1, t: Math.floor(Date.now() / 1000) - 86400 };
      pushInfo.live = [{ ...base, key: "BAC|x", sym: "BAC", dir: "short", entry: 49.45, stop: 51, opt: { type: "put", strike: 50, expiry: "2026-12-18", mid: 1.85, manual: true } },
        { ...base, key: "MCD|x", sym: "MCD", dir: "long", entry: 280.63, stop: 269.9, t: base.t - 60 }];
      const f0 = window.fetch; window.fetch = async (u) => /\/api\/options/.test(u) ? { json: async () => ({ contracts: [{ type: "call", strike: 280, expiry: "2027-01-15", mid: 9.4 }] }) } : f0(u);
      const k0 = kind, t0 = tab; kind = "stocks"; tab = "calls"; folds.openLive = true; render(); await new Promise((r) => setTimeout(r, 100));
      const heads = [...document.querySelectorAll(".ofold .trr.oth")].map((h) => h.textContent);
      window.fetch = f0; pushInfo.live = keep; kind = k0; tab = t0; folds.openLive = false; render();
      return heads.join(" || "); });
    ok(/BAC\s*SHORT.*Best option: BAC Dec 18 \$50 put · bought at 1\.85/.test(ol) && /MCD\s*LONG.*Best option: MCD Jan 15 \$280 call · about \$9\.40/.test(ol), "tracking: the best option contract shows under each stock's name (saved, or looked up if none was saved)", ol); }
  { const fit = await page.evaluate(() => {
      // "Hide trades that risk more than my %": off by default; on, with a tiny account, Get In Now trades are hidden and counted.
      const before = callouts().length, off = !document.getElementById("fitOnly").checked;
      store.set("acct", 100); store.set("riskP", 1); store.set("fitOnly", true); render();
      const after = callouts().filter(({ s }) => s.risk != null).length, txt = document.getElementById("out").textContent;
      store.set("fitOnly", false); store.set("acct", 0); render();
      return { before, off, after, back: callouts().length, note: /hidden: risks? more than your 1%/.test(txt) || !before };
    });
    ok(fit.off && fit.after === 0 && fit.back === fit.before && fit.note, "settings: a switch hides trades too big for your account (off by default), and says how many it hid", JSON.stringify(fit)); }
  ok((await page.locator("#focusN, #focusS").count()) === 0, "no Focus settings to pick: every setup shows");
  { const lost = await page.evaluate(() => {
      // A callout the site already sent for a stock outside the top 10 still shows in Tracking.
      const m = data.markets.find((q) => q.kind === "stocks" && !q.error && !inFocus(q.sym, q.kind) && (q.signals || []).some((x) => canEnter(x)));
      if (!m) return "none";
      const sg = m.signals.find((x) => canEnter(x));
      pushInfo = { ...(pushInfo || {}), live: [{ key: m.sym + "|" + sg.tf + "|" + sg.setup + "|" + sg.dir + "|" + sg.t, view: "4H", sym: m.sym, kind: "stocks", tf: sg.tf, setup: sg.setup, dir: sg.dir, entry: sg.entry, stop: sg.stop, risk: sg.risk, t: sg.t, status: "open", nowR: 0 }] };
      return openTrades().includes(show(m.sym)) ? "" : m.sym;
    });
    ok(lost === "" || lost === "none", "a sent callout for a stock outside the top 10 still shows in Tracking", lost); }
  ok(!errors.length, "no page errors with the ranked list", errors.join(" | "));
  await page.close();
}

async function polishTests(browser, body, scanBody) {
  console.log("Loading and layout");
  const page = await browser.newPage({ viewport: { width: 390, height: 700 }, hasTouch: true }), errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let trades = 0, release;
  const scanGate = new Promise((r) => { release = r; });
  await page.route("**/api/trades**", (r) => { trades++; r.fulfill({ json: body }); });
  await page.route("**/api/scan**", async (r) => { await scanGate; r.fulfill({ json: scanBody }); }); // a slow stock scan
  await page.route("**/api/news**", (r) => r.fulfill({ json: NEWS }));
  await page.route("**/api/earnings**", (r) => r.fulfill({ json: EARN }));
  await page.clock.setFixedTime(NOW * 1000);
  await page.goto("http://127.0.0.1:" + PORT + "/");
  ok((await page.locator("#out .sk").count()) >= 1 || (await page.locator(".trk").count()) >= 1, "grey placeholder boxes show while loading");
  await page.waitForFunction(() => /Updated/.test(document.getElementById("sub").textContent), null, { timeout: 5000 }).catch(() => {});
  ok((await page.locator(".trk").count()) === 1 && /scanning stocks…/.test(await page.textContent("#sub")), "futures show right away while the stock scan is still running");
  await page.click("[data-k=stocks]");
  ok(/Scanning about 110 stocks/.test(await page.textContent("#out")), "stocks tab says the scan is running");
  release();
  await page.waitForFunction(() => /scanned/.test(document.getElementById("sub").textContent), null, { timeout: 5000 }).catch(() => {});
  ok(/scanned \d+ stocks/.test(await page.textContent("#sub")) && !/Scanning about 110 stocks/.test(await page.textContent("#out")), "stocks fill in when the scan finishes", await page.textContent("#sub"));
  const subH = await page.locator("#sub").evaluate((e) => e.getBoundingClientRect().height);
  ok(subH < 24 && /^Updated \d/.test((await page.textContent("#sub")).trim()), "header is one short line (Updated … · scanned … stocks)", subH + "px");
  await page.click("[data-k=futures]");
  await page.evaluate(() => { document.body.style.minHeight = "3000px"; window.scrollTo(0, 1500); });
  await page.waitForTimeout(100);
  const top = await page.locator("#stick").evaluate((e) => e.getBoundingClientRect().top);
  ok(top <= 1 && (await page.locator(".tabs").isVisible()) && (await page.locator("#kinds").isVisible()), "tabs and Futures/Stocks stay at the top while scrolling", "top " + top);
  await page.evaluate(() => window.scrollTo(0, 0));
  const before = trades;
  await page.evaluate(async () => {
    const t = (y) => new Touch({ identifier: 1, target: document.body, clientX: 150, clientY: y });
    window.dispatchEvent(new TouchEvent("touchstart", { touches: [t(100)] }));
    window.dispatchEvent(new TouchEvent("touchmove", { touches: [t(260)] }));
    window.dispatchEvent(new TouchEvent("touchend", { touches: [] }));
  });
  await page.waitForTimeout(500);
  ok(trades > before, "pulling down from the top refreshes", before + " → " + trades);
  const before2 = trades;
  await page.evaluate(async () => {
    const t = (y) => new Touch({ identifier: 1, target: document.body, clientX: 150, clientY: y });
    window.dispatchEvent(new TouchEvent("touchstart", { touches: [t(100)] }));
    window.dispatchEvent(new TouchEvent("touchmove", { touches: [t(130)] }));
    window.dispatchEvent(new TouchEvent("touchend", { touches: [] }));
  });
  await page.waitForTimeout(300);
  ok(trades === before2, "a small pull doesn't refresh");
  ok(!errors.length, "no errors while loading", errors.join(" | "));
  await page.close();
}

(async () => {
  let body;
  try { body = await scannerTests(); } catch (e) { ok(false, "scanner tests crashed", e.message); }
  let scanBody;
  try { scanBody = await scanTests(); } catch (e) { ok(false, "scan tests crashed", e.message); }
  let optBody;
  try { optBody = await optionsTests(); } catch (e) { ok(false, "options tests crashed", e.message); }
  let pushBody;
  try { pushBody = await alertTests(); } catch (e) { ok(false, "alert tests crashed", e.stack); }
  const server = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, PORT: String(PORT) }, stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 1000));
  const browser = await chromium.launch();
  try { if (body && optBody && scanBody) await pageTests(browser, body, optBody, scanBody); } catch (e) { ok(false, "page tests crashed", e.message); }
  try { if (body && scanBody) await polishTests(browser, body, scanBody); } catch (e) { ok(false, "loading/layout tests crashed", e.message); }
  try { if (body && scanBody) await rankPageTests(browser, body, scanBody); } catch (e) { ok(false, "ranked list tests crashed", e.message); }
  try { if (body && scanBody && pushBody) await alertPageTests(browser, body, scanBody, pushBody); } catch (e) { ok(false, "alert page tests crashed", e.message); }
  await browser.close(); server.kill();
  console.log(failed ? "\n" + failed + " check(s) FAILED" : "\nAll checks passed");
  process.exit(failed ? 1 : 0);
})();
