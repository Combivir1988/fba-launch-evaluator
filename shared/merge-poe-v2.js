// Объединение нескольких ниш НОВОГО формата Amazon (Purchase Intent) в один рынок — spec 032.
// Правила те же, что у прежнего формата (spec 007, shared/merge-poe.js), но на полях СВОЕГО периода:
//  • вес ниши W = сумма кликов по её товарам за 180 дней (нет — годовой объём поиска, нет и его — равные веса);
//  • товар в нескольких нишах — один раз: клики складываются, доля кликов = Σ(доля в нише × W) ÷ ΣW, по каждому периоду;
//  • запрос в нескольких нишах — один раз: объём поиска берётся один раз, доля взвешивается, конверсия — максимальная;
//  • месячные тренды складываются только по месяцам, которые есть во ВСЕХ нишах;
//  • годовой объём считается по объединённому ряду и уменьшается в той же доле, в какой общий запрос
//    уменьшил объём за 30 дней (годового объёма по отдельному запросу Amazon не даёт — вычесть точно нельзя).
// Готовых показателей «сейчас / квартал / год назад» у нового формата нет: они выводятся слоем доступа
// из объединённого месячного ряда.
import { V2_PERIODS } from "./parse-poe-v2.js";

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const up = (s) => String(s || "").toUpperCase();
const norm = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
const sumN = (xs) => { const v = xs.filter(isNum); return v.length ? v.reduce((a, b) => a + b, 0) : null; };
const maxN = (xs) => { const v = xs.filter(isNum); return v.length ? Math.max(...v) : null; };
const minN = (xs) => { const v = xs.filter(isNum); return v.length ? Math.min(...v) : null; };
const wavg = (pairs) => { let s = 0, w = 0; for (const [v, k] of pairs) if (isNum(v) && isNum(k) && k > 0) { s += v * k; w += k; } return w > 0 ? s / w : null; };
const MIN_COMMON_MONTHS = 12; // меньше года общих месяцев — годовой объём по общему ряду не посчитать
const monthIndex = (d) => { const m = /^(\d{4})-(\d{2})/.exec(String(d || "")); return m ? Number(m[1]) * 12 + Number(m[2]) : null; };
const tailSum = (pts, n, skip = 0) => {
  const end = pts.length - skip; if (end < n) return null; const t = pts.slice(end - n, end);
  for (let i = 0; i < t.length; i++) { if (!isNum(t[i].sv)) return null; if (i > 0 && monthIndex(t[i].date) - monthIndex(t[i - 1].date) !== 1) return null; }
  return t.reduce((s, p) => s + p.sv, 0);
};

function weights(parts) {
  const clicks = parts.map((p) => sumN((p.asinMetrics || []).map((a) => a.clickCountT180)));
  if (clicks.every((c) => isNum(c) && c > 0)) return { w: clicks, basis: "clicks" };
  const sv = parts.map((p) => p.nicheSummary?.searchVolume12m ?? p.nicheSummary?.searchVolumeT30);
  if (sv.every((c) => isNum(c) && c > 0)) return { w: sv, basis: "searchVolume" };
  return { w: parts.map(() => 1), basis: "equal" };
}

/** @param {object[]} list — результаты parsePoeV2() по каждой нише (две и больше). @param {(p: object) => string} keyOf */
export function mergePoeV2(list, keyOf) {
  const { w, basis } = weights(list); const W = w.reduce((a, b) => a + b, 0); const share = (i) => w[i] / W;
  const primary = w.indexOf(Math.max(...w));

  // ---------- товары ----------
  const amap = new Map(); let overlapAsins = 0;
  list.forEach((p, i) => { for (const a of p.asinMetrics || []) { const k = up(a.asin); if (!k) continue; const e = amap.get(k); if (e) e.rows.push([a, i]); else amap.set(k, { rows: [[a, i]] }); } });
  const asinMetrics = [...amap.values()].map(({ rows }) => {
    if (rows.length > 1) overlapAsins++;
    const first = rows.find(([a]) => a.title)?.[0] || rows[0][0];
    const wsum = (f) => { let s = 0, any = false; for (const [a, i] of rows) if (isNum(a[f])) { s += a[f] * share(i); any = true; } return any ? s : null; };
    const add = (f) => sumN(rows.map(([a]) => a[f]));
    const dates = rows.map(([a]) => a.launchDate).filter(Boolean).sort();
    return { asin: first.asin, brand: first.brand, title: first.title, imageUrl: first.imageUrl ?? null,
      price: wavg(rows.map(([a, i]) => [a.price, (a.clickShareT180 ?? 0) * w[i] || w[i]])),
      clickShareT30: wsum("clickShareT30"), clickShareT90: wsum("clickShareT90"), clickShareT180: wsum("clickShareT180"),
      clickCountT30: add("clickCountT30"), clickCountT90: add("clickCountT90"), clickCountT180: add("clickCountT180"),
      rating: rows.map(([a]) => a.rating).find(isNum) ?? null, reviews: maxN(rows.map(([a]) => a.reviews)),
      launchDate: dates[0] || null, bsr: minN(rows.map(([a]) => a.bsr)), sellers: maxN(rows.map(([a]) => a.sellers)), category: first.category || "", niches: rows.length };
  }).sort((a, b) => (b.clickShareT180 ?? 0) - (a.clickShareT180 ?? 0));

  // ---------- запросы ----------
  const tmap = new Map(); let overlapTerms = 0, dupSv30 = 0;
  list.forEach((p, i) => { for (const t of p.searchTermMetrics || []) { const k = norm(t.term); if (!k) continue; const e = tmap.get(k); if (e) e.push([t, i]); else tmap.set(k, [[t, i]]); } });
  const searchTermMetrics = [...tmap.values()].map((rows) => {
    const t0 = rows[0][0]; const sv = rows.map(([t]) => t.svT30);
    if (rows.length > 1) { overlapTerms++; dupSv30 += (sumN(sv) ?? 0) - (maxN(sv) ?? 0); }
    let cs = 0, anyCs = false; for (const [t, i] of rows) if (isNum(t.clickShareT30)) { cs += t.clickShareT30 * share(i); anyCs = true; }
    return { term: t0.term, svT30: maxN(sv), growthT30: rows.map(([t]) => t.growthT30).find(isNum) ?? null, clickShareT30: anyCs ? cs : null,
      clickCountT30: sumN(rows.map(([t]) => t.clickCountT30)), convT30: maxN(rows.map(([t]) => t.convT30)), purchasesT30: maxN(rows.map(([t]) => t.purchasesT30)), niches: rows.length };
  }).sort((a, b) => (b.svT30 ?? 0) - (a.svT30 ?? 0));

  // ---------- месячные тренды: только месяцы, общие для всех ниш ----------
  const dateSets = list.map((p) => new Set((p.trends || []).map((t) => t.date))); const common = [...dateSets[0]].filter((d) => dateSets.every((s) => s.has(d))).sort();
  let trends, trendsFrom = "common";
  if (common.length >= MIN_COMMON_MONTHS) {
    const idx = list.map((p) => new Map((p.trends || []).map((t) => [t.date, t])));
    trends = common.map((date) => { const rows = idx.map((m) => m.get(date)); const bySv = (f) => wavg(rows.map((r) => [r[f], r.sv ?? 1])); const add = (f) => sumN(rows.map((r) => r[f]));
      return { date, sv: add("sv"), price: bySv("price"), conv: bySv("conv"), productCount: add("productCount"), brandCount: add("brandCount"), sellers: add("sellers"), newProducts: add("newProducts"),
        top5Brand: bySv("top5Brand"), top20Brand: bySv("top20Brand"), top5Prod: bySv("top5Prod"), top20Prod: bySv("top20Prod"), avgReviews: bySv("avgReviews"), avgRating: bySv("avgRating") }; });
  } else { trends = list[primary].trends || []; trendsFrom = "primary"; }

  // ---------- сводка ниши ----------
  const S = list.map((p) => p.nicheSummary || {}); const byW = (f) => wavg(S.map((s, i) => [s[f], w[i]]));
  const sv30raw = sumN(S.map((s) => s.searchVolumeT30)); const sv30 = isNum(sv30raw) ? sv30raw - dupSv30 : null;
  // Доля, в которой общий запрос уменьшил объём за 30 дней; в той же доле уменьшается годовой объём.
  const dedup = isNum(sv30raw) && sv30raw > 0 ? sv30 / sv30raw : 1;
  let y1 = null, y0 = null;
  if (trendsFrom === "common") { y1 = tailSum(trends, 12); y0 = tailSum(trends, 12, 12); }
  else { const a = S.map((s) => s.searchVolume12m); y1 = a.every(isNum) ? sumN(a) : null; }
  const searchVolume12m = isNum(y1) ? y1 * dedup : null;
  const growthParts = wavg(S.map((s) => [s.searchVolumeGrowth12m, s.searchVolume12m ?? 1]));
  const searchVolumeGrowth12m = isNum(y1) && isNum(y0) && y0 > 0 ? y1 / y0 - 1 : trendsFrom === "primary" ? growthParts : null;
  const last = trends.at(-1) || null;
  const nicheSummary = { avgPrice: byW("avgPrice"), minPrice: null, maxPrice: null,
    productCount: isNum(sumN(S.map((s) => s.productCount))) ? Math.max(asinMetrics.length, sumN(S.map((s) => s.productCount)) - overlapAsins) : (last ? last.productCount : null),
    searchVolumeT30: sv30, searchVolumeGrowthT30: wavg(S.map((s) => [s.searchVolumeGrowthT30, s.searchVolumeT30 ?? 1])),
    clickCountT30: sumN(S.map((s) => s.clickCountT30)), searchConversionT30: wavg(S.map((s) => [s.searchConversionT30, s.searchVolumeT30 ?? 1])),
    searchVolume12m, searchVolumeGrowth12m, monthlyFactor: isNum(searchVolume12m) && isNum(sv30) && sv30 > 0 ? (searchVolume12m / 12) / sv30 : null,
    priceRangeMin: minN(S.map((s) => s.priceRangeMin)), priceRangeMax: maxN(S.map((s) => s.priceRangeMax)) };

  // ---------- темы отзывов: одноимённые сливаются со взвешенной долей ----------
  const topics = (f) => { const m = new Map(); list.forEach((p, i) => { for (const t of p.pdr?.[f] || []) { const k = norm(t.topic); if (!k) continue; const e = m.get(k) || { topic: t.topic, pct: 0, verbatims: [] }; e.pct += (t.pct ?? 0) * share(i); for (const v of t.verbatims || []) if (e.verbatims.length < 3 && !e.verbatims.includes(v)) e.verbatims.push(v); m.set(k, e); } });
    return [...m.values()].sort((a, b) => b.pct - a.pct).slice(0, 10); };
  const pdr = { negative: topics("negative"), positive: topics("positive"), returns: topics("returns").map(({ topic, pct }) => ({ topic, pct })) };

  // Часть объединённого рынка отсутствует, если её нет хотя бы в одной нише: иначе неполный рынок выглядел бы полным.
  const parts = {};
  for (const k of ["metrics", "products", "trends", "reviews"]) { const st = list.map((p) => p.parts?.[k] || "missing"); parts[k] = st.includes("missing") ? "missing" : st.includes("present") ? "present" : "empty"; }

  const captured = list.map((p) => p.meta?.capturedAt).filter(Boolean).sort(); const spreadDays = captured.length > 1 ? Math.round((new Date(captured.at(-1)) - new Date(captured[0])) / 86400000) : 0;
  const niches = list.map((p, i) => ({ key: keyOf(p), nicheId: p.meta?.nicheId || null, title: p.meta?.nicheTitle || "(без названия)", asins: (p.asinMetrics || []).length, terms: (p.searchTermMetrics || []).length, weight: share(i), capturedAt: p.meta?.capturedAt || null, primary: i === primary }));
  return {
    format: 2, periods: { ...V2_PERIODS }, parts,
    meta: { nicheId: null, nicheTitle: niches.map((n) => n.title).join(" + "), marketplaceId: list[primary].meta?.marketplaceId || null, capturedAt: captured.at(-1) || null, lastUpdated: last ? last.date : null, currency: list[primary].meta?.currency || "USD", pageUrl: null },
    nicheSummary, launchPotential: {}, asinMetrics, searchTermMetrics, trends, pdr, insights: {},
    merged: { count: list.length, weightBasis: basis, niches, overlapAsins, overlapTerms, asinsTotal: asinMetrics.length, termsTotal: searchTermMetrics.length, trendsFrom, commonWeeks: common.length, step: "month", capturedSpreadDays: spreadDays, insightsFrom: niches[primary].title },
  };
}
