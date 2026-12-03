// Trade Finder - GET /api/scan
// Scans a list of big, heavily traded US stocks and ETFs (all with active options) top-down, on 4-hour and
// 1-hour charts with the same trendline rules as futures, and returns only ones with a callout or a line near price.
// Cached 15 minutes at Vercel's edge, so Yahoo sees one scan per 15 minutes however many people look.
const { scan } = require("./_trendlines.js");
const { both, chartsFrom } = require("./trades.js");
const ST = require("./_store.js"), HRS = require("./_hours.js");
const WEEK = 8 * 86400; // a little over a week: the GitHub job refreshes it every Sunday

const UNIVERSE = [
  // ETFs
  "SPY", "QQQ", "IWM", "DIA", "SMH", "XLF", "XLE", "XLK", "XLV", "GLD", "SLV", "TLT", "ARKK",
  // Tech and growth
  "AAPL", "MSFT", "NVDA", "AMZN", "META", "GOOGL", "TSLA", "AVGO", "AMD", "NFLX", "ORCL", "CRM", "ADBE", "INTC", "QCOM",
  "MU", "TXN", "AMAT", "LRCX", "ARM", "PLTR", "SNOW", "SHOP", "UBER", "ABNB", "PYPL", "COIN", "MSTR", "HOOD", "SOFI",
  "RBLX", "DKNG", "ROKU", "NET", "CRWD", "PANW", "DDOG", "MDB", "SMCI", "DELL", "IBM", "CSCO", "ANET", "MRVL",
  // Finance
  "JPM", "BAC", "WFC", "C", "GS", "MS", "SCHW", "V", "MA", "AXP", "BLK",
  // Health
  "UNH", "LLY", "JNJ", "PFE", "MRK", "ABBV", "TMO", "ISRG", "NVO",
  // Consumer
  "WMT", "COST", "HD", "LOW", "TGT", "NKE", "SBUX", "MCD", "DIS", "KO", "PEP", "PG", "CMG", "LULU",
  // Industrial, energy, autos, telecom, China
  "BA", "CAT", "DE", "GE", "LMT", "RTX", "XOM", "CVX", "OXY", "SLB", "FDX", "UPS", "F", "GM", "RIVN", "T", "VZ", "CMCSA",
  "BABA", "PDD", "NIO",
];
// Futures for the test (?market=futures): the metals, energy, index and bond futures traders like Tori watch.
// Full-size contracts (the micros trade at the same prices, so testing both would count every trade twice).
const FUT_TEST = ["GC=F", "SI=F", "HG=F", "PL=F", "CL=F", "NG=F", "ES=F", "NQ=F", "YM=F", "RTY=F", "ZB=F", "ZN=F"];
const POOL = 6; // stocks at a time (2 Yahoo requests each)

function send(res, status, secs, obj) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", secs ? "public, s-maxage=" + secs + ", stale-while-revalidate=900" : "no-store");
  res.end(JSON.stringify(obj));
}

// 2-year stats for the stocks (the track record and the Respects trendlines list), with the live rules.
// One part = a quarter of the stocks, so each run finishes well within the time limit.
const PARTS = 4;
async function statsPart(part) {
  const size = Math.ceil(UNIVERSE.length / PARTS), list = UNIVERSE.slice(part * size, (part + 1) * size), recs = [], failed = [];
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const sym = list[next++];
      try { const m = scan(...(await both(sym, "2y")), { sym, tfs: ["4H"] }); if (m.error) failed.push(sym); else if (m.record) recs.push({ sym, ...m.record }); } catch (e) { failed.push(sym); }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return { part, recs, failed, scanned: list.length - failed.length };
}
// ?stats=1: all 4 parts (each its own request, run side by side) added up. ?stats=1&part=0..3: one part.
// Worked out once a day: cached 24 hours.
async function stats(req, res, sp) {
  if (sp.get("part") != null) {
    const part = Number(sp.get("part"));
    if (!(part >= 0 && part < PARTS && Number.isInteger(part))) return send(res, 400, 0, { error: "part must be 0-" + (PARTS - 1) });
    const r = await statsPart(part);
    return send(res, r.scanned ? 200 : 502, r.scanned ? 86400 : 0, { at: Date.now(), ...r });
  }
  const host = req.headers && (req.headers["x-forwarded-host"] || req.headers.host);
  // The heaviest work on the site (110 stocks x 2 years): kept in the database for a week, so a deploy (which
  // empties Vercel's cache) doesn't run it again. 2-year results barely change in a week.
  const body = await ST.cached("tf:cache:stats2y:w3", WEEK, async () => {
    const parts = await Promise.all(Array.from({ length: PARTS }, (_, i) => host
      ? fetch("https://" + host + "/api/scan?stats=1&part=" + i, { signal: AbortSignal.timeout(115000) }).then((r) => r.json()).catch(() => ({ recs: [], failed: [], scanned: 0 }))
      : statsPart(i)));
    const recs = parts.flatMap((x) => x.recs || []), scanned = parts.reduce((a, x) => a + (x.scanned || 0), 0), whole = parts.every((x) => x.scanned);
    return { keep: whole, body: { at: Date.now(), years: 2, scanned, whole, failed: parts.flatMap((x) => x.failed || []), record: combine(recs), ranks: ranks(recs),
      // each stock's own 2-year result, for the 2-yr badge on its cards
      bySym: Object.fromEntries(recs.map((r) => [r.sym, { trades: r.trades, wins: r.wins, totalR: Math.round(r.totalR * 10) / 10 }])) } };
  });
  send(res, body.scanned ? 200 : 502, !body.scanned ? 0 : body.whole ? 86400 : 1800, body);
}

async function handler(req, res) {
  if (req.method !== "GET") return send(res, 405, 0, { error: "GET only" });
  { const sp0 = new URL(req.url, "http://x").searchParams; if (sp0.get("stats") === "1" || sp0.get("ranks") === "1") return stats(req, res, sp0); }
  const found = [], failed = [], recs = [], older = [], last12 = [], lists = [], tfs = chartsFrom(req);
  // Test-only rule settings: ?touch=0.15 (how far a wick may poke through the line, in ATR, 0.02-1) and/or ?gap=4 (shortest line in candles, 2-20).
  // Answers with just the 6-month record of all scanned stocks; live callouts and alerts never use these.
  const sp = new URL(req.url, "http://x").searchParams, num = (k, lo, hi) => { const v = sp.get(k); if (v == null || v === "") return null; const n = Number(v); return n >= lo && n <= hi ? n : NaN; };
  // ?short=0.3: how far short of the line a wick may stop and still count (0.05 = must actually touch; the site uses 0.3).
  // ?trend=0 (no trend filter) / ?trend=1 (trend for every setup) / ?once=1 (one attempt per trendline), to compare.
  const touch = num("touch", 0.02, 1), gap = num("gap", 2, 20), short = num("short", 0, 1), hold = num("hold", 0, 6), pivot = num("pivot", 1, 5), trendOff = sp.get("trend") === "0", trendAll = sp.get("trend") === "1", onceOn = sp.get("once") === "1";
  // ?setups=break,retest,bounce (or all): which of her setups stocks take (the site: break).
  // ?exit=htfsr (the live exit: the next bigger-timeframe trendline or an S/R level) / htf (trendline only) / tp / sr / trail (safety line only).
  // ?cost=0.1 (R taken off every trade: commissions, slippage, option spreads) and ?split=1 (older year vs last 12 months).
  const far = num("far", 0.5, 5), cost = num("cost", 0, 1), split = sp.get("split") === "1", real = sp.get("real") === "1", patOn = sp.get("pattern") === "1", listOn = sp.get("list") === "1" || patOn; // list=1: every trade with its entry details (pattern study); real=1: target lines must be real trendlines
  const ex = sp.get("exit"), exit = ["htf", "htfsr", "sr", "tp", "trail"].includes(ex) ? ex : undefined;
  const st = sp.get("setups"), setups = st == null ? undefined : st === "all" ? null : st.split(",").filter((x) => ["break", "retest", "bounce"].includes(x));
  const rules = touch != null || gap != null || short != null || hold != null || pivot != null || trendOff || trendAll || onceOn || setups !== undefined || exit !== undefined || cost != null || real || far != null ? { touch, gap: gap == null ? null : Math.round(gap), short, hold: hold == null ? null : Math.round(hold), pivot: pivot == null ? null : Math.round(pivot), ...(trendOff ? { trend: false } : trendAll ? { trend: true } : {}), ...(onceOn ? { once: true } : {}), ...(setups !== undefined ? { setups } : {}), ...(exit !== undefined ? { exit: exit === "trail" ? null : exit } : {}), ...(cost != null ? { cost } : {}), ...(real ? { realLines: true } : {}), ...(far != null ? { far } : {}) } : null;
  // Test mode replays 2 years by default (?years=0.5 / 1 / 2); ?market=futures tests a basket of futures instead of the stocks.
  const yr = sp.get("years"), years = yr == null ? 2 : Number(yr), range = { 0.5: "6mo", 1: "1y", 2: "2y" }[years];
  const futTest = sp.get("market") === "futures";
  if ((rules || yr != null || futTest || split || listOn) && !range) return send(res, 400, 0, { error: "years must be 0.5, 1 or 2" });
  const testMode = !!(rules || yr != null || futTest || split || listOn), list = futTest ? FUT_TEST : UNIVERSE, hourRange = testMode ? range : "6mo";
  // The live scan: kept in the database too (15 minutes while the market is open, 3 hours when it's closed),
  // so page loads and deploys don't rescan 110 stocks.
  const liveKey = testMode ? null : "tf:cache:scan2:" + tfs.join(",") + ":" + (HRS.stocksOpen() ? "open" : "closed"); // the hourly GitHub job refreshes it (scan2: saved scans from before Take Profit 2.0/3.0 are skipped)
  // While closed, the result stays good until the next open (overnight, or Friday close to Monday).
  // Saved by the hourly GitHub job (TF_JOB): kept 65 minutes, until its next run, so page loads never rescan on Vercel.
  const job = process.env.TF_JOB === "1", keepFor = HRS.stocksOpen() ? (job ? 3900 : 900) : HRS.secsToOpen(HRS.stocksOpen);
  if (liveKey && ST.config() && !job) { try { const v = await ST.one("GET", liveKey); if (v) return send(res, 200, HRS.stocksOpen() ? 900 : 10800, JSON.parse(v)); } catch (e) { /* scan below */ } }
  if (rules && (Number.isNaN(touch) || Number.isNaN(gap) || Number.isNaN(short) || Number.isNaN(hold) || Number.isNaN(pivot) || Number.isNaN(cost))) return send(res, 400, 0, { error: "touch must be 0.02-1 (ATR), gap 2-20 (candles), short 0-1 (ATR), hold 0-6 (candles), pivot 1-5 (candles), cost 0-1 (R)" });
  let next = 0;
  async function worker() {
    while (next < list.length) {
      const sym = list[next++];
      try {
        const m = { ...scan(...(await both(sym, hourRange)), { sym, tfs, rules: rules || undefined, split, tradeList: listOn }), sym };
        if (m.error) { failed.push(sym); continue; }
        if (m.record) recs.push({ sym, ...m.record });
        if (listOn && m.record && m.record.list) m.record.list.forEach((x) => lists.push({ sym, ...x }));
        if (m.split) { older.push({ sym, ...m.split.older }); last12.push({ sym, ...m.split.last12 }); }
        if (m.signals.length || m.watch.length) found.push(m);
      } catch (e) { failed.push(sym); }
    }
  }
  await Promise.all(Array.from({ length: testMode ? 10 : POOL }, worker));
  const scanned = list.length - failed.length;
  found.sort((a, b) => UNIVERSE.indexOf(a.sym) - UNIVERSE.indexOf(b.sym));
  const R = rules || {};
  if (testMode) return send(res, scanned ? 200 : 502, scanned ? 3600 : 0, { at: Date.now(), years, market: futTest ? "futures" : "stocks", failed, test: { touch: R.touch == null ? 0.3 : R.touch, gap: R.gap == null ? 6 : R.gap, short: R.short == null ? 0.3 : R.short, hold: R.hold == null ? 2 : R.hold, pivot: R.pivot == null ? 3 : R.pivot, trend: R.trend === undefined ? "bounce" : R.trend, once: !!R.once, setups: R.setups === undefined ? "all" : R.setups || "all", exit: R.exit === undefined ? "htfsr" : R.exit || "trail", cost: R.cost || 0, realLines: !!R.realLines }, scanned, record: combine(recs), ...(split ? { split: { older: combine(older), last12: combine(last12) } } : {}), ...(patOn ? { pattern: require("./_pattern.js").summarize(lists, Date.now() / 1000) } : listOn ? { list: lists } : {}) });
  // Cached 15 minutes while the market is open, 3 hours while it's closed (nothing changes; saves CPU).
  const out = { at: Date.now(), scanned, failed, markets: found, record: combine(recs), ranks: ranks(recs) };
  if (liveKey && scanned && failed.length < 10 && ST.config()) { try { await ST.one("SET", liveKey, JSON.stringify(out), "EX", String(keepFor)); } catch (e) { /* still send it */ } }
  send(res, scanned ? 200 : 502, !scanned ? 0 : HRS.stocksOpen() ? 900 : 10800, out);
}

// Stocks that respect trendlines: the top 10 by 6-month total R on this chart (3+ trades, positive total).
const RANKS = 10;
function ranks(recs) {
  return recs.filter((r) => r.trades >= 3 && r.totalR > 0).sort((a, b) => b.totalR - a.totalR).slice(0, RANKS)
    .map((r) => ({ sym: r.sym, trades: r.trades, wins: r.wins, totalR: Math.round(r.totalR * 10) / 10 }));
}

// The track record of every scanned stock added up, plus the best and worst stocks by total R.
function combine(recs) {
  const r2 = (x) => Math.round(x * 100) / 100, used = recs.filter((r) => r.trades);
  const trades = used.reduce((a, r) => a + r.trades, 0), totalR = used.reduce((a, r) => a + r.totalR, 0);
  const by = used.map((r) => ({ sym: r.sym, trades: r.trades, totalR: r.totalR })).sort((a, b) => b.totalR - a.totalR);
  return {
    stocks: used.length, from: used.length ? Math.min(...used.map((r) => r.from)) : null, trades, wins: used.reduce((a, r) => a + r.wins, 0),
    totalR: r2(totalR), avgR: trades ? r2(totalR / trades) : null, best: by.slice(0, 5), worst: by.slice(-5).reverse(),
    ...Object.fromEntries(["nWin", "nLoss", "winSum", "lossSum", "winHrs", "lossHrs"].map((k) => [k, r2(used.reduce((a, r) => a + (r[k] || 0), 0))])),
    bySetup: used.reduce((acc, r) => { Object.entries(r.bySetup || {}).forEach(([k, v]) => { const b = (acc[k] = acc[k] || { trades: 0, wins: 0, totalR: 0 }); b.trades += v.trades; b.wins += v.wins; b.totalR = r2(b.totalR + v.totalR); }); return acc; }, {}),
  };
}

module.exports = handler;
module.exports.ranks = ranks;
module.exports.UNIVERSE = UNIVERSE;
