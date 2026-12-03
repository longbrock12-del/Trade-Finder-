// Trade Finder - market hours in New York time (not a Vercel function: the file name starts with _).
// Used to skip work while a market is closed (Vercel's free plan has 4 CPU hours a month).
function ny(ms = Date.now()) {
  const p = {};
  new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", hour: "numeric", minute: "numeric", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(new Date(ms)).forEach((x) => { p[x.type] = x.value; });
  const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday), mins = Number(p.hour) * 60 + Number(p.minute);
  return { wd, mins, day: p.year + "-" + p.month + "-" + p.day };
}
// Stocks: Mon-Fri 9:30 AM to 4:00 PM, plus 30 minutes after the close (the last 4-hour candle's callouts).
function stocksOpen(ms) { const t = ny(ms); return t.wd >= 1 && t.wd <= 5 && t.mins >= 570 && t.mins < 990; }
// Futures: Sunday 6 PM to Friday 5 PM, with a break from 5 to 6 PM each day.
function futuresOpen(ms) {
  const t = ny(ms);
  if (t.wd === 6 || (t.wd === 5 && t.mins >= 1020) || (t.wd === 0 && t.mins < 1080)) return false;
  return !(t.mins >= 1020 && t.mins < 1080);
}
// When the most recent 4-hour candle closed (seconds), counted 2 minutes late so the price data has settled.
// Stocks close a candle at 1:30 PM and 4:00 PM on weekdays; futures at 10 PM, 2 AM, 6 AM, 10 AM, 2 PM and 5 PM
// while they trade. Saved scans are keyed by it: each market is scanned once per candle, whoever asks first.
const CLOSE_LAG = 120;
function lastClose(isFuture, ms = Date.now()) {
  let t = Math.floor((ms / 1000 - CLOSE_LAG) / 1800) * 1800;
  for (let k = 0; k < 4 * 48; k++, t -= 1800) {
    const x = ny(t * 1000);
    if (isFuture ? [1320, 120, 360, 600, 840, 1020].includes(x.mins) && futuresOpen(t * 1000 - 60000) : x.wd >= 1 && x.wd <= 5 && (x.mins === 810 || x.mins === 960)) return t;
  }
  return t;
}
// One key for "which candles have closed": changes only when a 4-hour candle closes (futures or stocks), or with
// the 1-hour chart in use, every half hour (futures 1-hour candles close on the hour, stocks' on the half hour).
function closesKey(tfs, ms = Date.now()) {
  const k = lastClose(true, ms) + "|" + lastClose(false, ms);
  return (tfs || []).includes("1H") ? k + "|h" + Math.floor((ms / 1000 - CLOSE_LAG) / 1800) : k;
}
// Which 4-hour stock candle has most recently closed today ("a" none yet, "b" the 9:30 one, "c" the 1:30 one).
function stockCandle(ms) { const t = ny(ms); return t.day + (t.mins < 810 ? "a" : t.mins < 960 ? "b" : "c"); }
// The weekend: from Friday's 5 PM futures close to Sunday's 6 PM open, both markets are shut. Nothing runs then.
function weekend(ms) { const t = ny(ms); return t.wd === 6 || (t.wd === 5 && t.mins >= 1020) || (t.wd === 0 && t.mins < 1080); }
// Seconds until a market next opens (checked in 15-minute steps, at most 3 days ahead): how long a result worked
// out while it's closed stays good, since nothing changes until then.
function secsToOpen(isOpen, ms = Date.now()) {
  for (let k = 0; k <= 72 * 4; k++) if (isOpen(ms + k * 900000)) return Math.max(600, k * 900);
  return 72 * 3600;
}
// How many 4-hour candles open after time a and up to time b (seconds): stocks at 9:30 AM and 1:30 PM on weekdays,
// futures at 6 PM, 10 PM, 2 AM, 6 AM, 10 AM and 2 PM while they trade. Lets a saved trendline be carried forward
// candle by candle without the chart (holidays aside).
function candlesBetween(a, b, isFuture) {
  if (!(a > 0) || !(b > 0) || a === b) return 0;
  if (b < a) return -candlesBetween(b, a, isFuture);
  let n = 0;
  for (let t = Math.ceil(a / 1800) * 1800; t <= b; t += 1800) {
    if (t === a) continue;
    const ms = t * 1000, x = ny(ms);
    if (isFuture ? [1080, 1320, 120, 360, 600, 840].includes(x.mins) && futuresOpen(ms) : x.wd >= 1 && x.wd <= 5 && (x.mins === 570 || x.mins === 810)) n++;
  }
  return n;
}
module.exports = { ny, stocksOpen, futuresOpen, stockCandle, weekend, secsToOpen, candlesBetween, lastClose, closesKey };
