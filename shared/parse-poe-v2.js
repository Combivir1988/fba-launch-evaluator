// Разбор файла НОВОГО формата данных Amazon (spec 032): «Purchase Intent», версия формата 2.
//
// Между 7 и 23 декабря 2026 Amazon заменил в Product Opportunity Explorer «ниши» на Purchase Intent.
// Расширение выгружает сырые ответы страницы: data.purchaseIntentOps[<операция>] = { variables, data }.
//
// ГЛАВНОЕ ПРАВИЛО ФАЙЛА: поле носит имя СВОЕГО периода. Доля кликов за 180 дней лежит в clickShareT180,
// объём запроса за 30 дней — в svT30. Ключей с «T360» в объекте нового формата НЕТ ВОВСЕ. Положить число
// за 180 дней в поле с годовым именем значило бы подставить период: имя начало бы врать, и следующая
// правка через год прочла бы его как годовое. Читатели идут через shared/poe-view.js.
//
// Второе правило: чего нет в файле — то null. Нулём не становится ничто (прецедент spec 020 D3).
import { toNum } from "./num.js";

const n = (v) => toNum(v);
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** Периоды нового формата: что за какой срок берётся. Подписи на экране строятся отсюда, а не из констант. */
export const V2_PERIODS = Object.freeze({ share: "T180", shareRecent: "T90", term: "T30", annualSv: "12m", trendStep: "month" });

const OPS = {
  intent: /^getPurchaseIntent$/i,
  trends: /^getPurchaseIntentTrendsMetrics$/i,
  products: /^getPurchaseIntentAsinMetrics$/i,
  reviews: /^getPurchaseIntentCustomerReviewInsights$/i,
};

export function isPoeV2Json(obj) {
  const ops = obj?.data?.purchaseIntentOps;
  return isObj(ops) && Object.keys(ops).some((k) => /purchaseintent/i.test(k));
}

// Расширение хранит одну операцию с разными параметрами как «имя» и «имя#2». Берётся ответ, в котором
// больше строк; при равенстве — без суффикса. Правило, а не порядок ключей в файле.
function pickOp(ops, re, size) {
  let best = null, bestSize = -1, bestBare = false;
  for (const [key, val] of Object.entries(ops)) {
    const [name, suffix] = key.split("#");
    if (!re.test(name) || !isObj(val?.data)) continue;
    const s = size(val.data), bare = suffix === undefined;
    if (s > bestSize || (s === bestSize && bare && !bestBare)) { best = val.data; bestSize = s; bestBare = bare; }
  }
  return best;
}

const monthIndex = (date) => { const m = /^(\d{4})-(\d{2})/.exec(String(date || "")); return m ? Number(m[1]) * 12 + Number(m[2]) : null; };

/** Последние `count` точек идут подряд, без пропуска месяца, и у каждой есть объём поиска. */
function lastConsecutive(points, count) {
  if (points.length < count) return null;
  const tail = points.slice(-count);
  for (let i = 0; i < tail.length; i++) {
    if (!isNum(tail[i].sv)) return null;
    if (i > 0) { const a = monthIndex(tail[i - 1].date), b = monthIndex(tail[i].date); if (a === null || b === null || b - a !== 1) return null; }
  }
  return tail;
}
const sumSv = (pts) => pts.reduce((s, p) => s + p.sv, 0);

const state = (data, arr) => (data === null ? "missing" : Array.isArray(arr) && arr.length ? "present" : "empty");

export function parsePoeV2(obj) {
  if (!isPoeV2Json(obj)) throw new Error("Это не файл нового формата Amazon (нет data.purchaseIntentOps)");
  const ops = obj.data.purchaseIntentOps, meta = obj.meta || {};

  const intentData = pickOp(ops, OPS.intent, (d) => (d.purchaseIntent?.purchaseIntentSearchTerms || []).length);
  const trendsData = pickOp(ops, OPS.trends, (d) => (d.purchaseIntentTrendsMetrics?.t30?.dataPoints || []).length);
  const productsData = pickOp(ops, OPS.products, (d) => (d.purchaseIntentAsinMetrics || []).length);
  const reviewsData = pickOp(ops, OPS.reviews, (d) => (d.purchaseIntentCustomerReviewInsights?.customerReviewTopics || []).length);

  const pi = intentData?.purchaseIntent || null, m = pi?.metrics || {};
  const rawTerms = pi?.purchaseIntentSearchTerms, rawPoints = trendsData?.purchaseIntentTrendsMetrics?.t30?.dataPoints;
  const rawProducts = productsData?.purchaseIntentAsinMetrics, rawTopics = reviewsData?.purchaseIntentCustomerReviewInsights?.customerReviewTopics;

  // «Части нет в файле» и «часть есть, но пуста» — разные состояния и разные тексты на экране (FR-003).
  const parts = {
    metrics: intentData === null ? "missing" : pi ? "present" : "empty",
    products: state(productsData, rawProducts),
    trends: state(trendsData, rawPoints),
    reviews: state(reviewsData, rawTopics),
  };

  const seen = new Set();
  const asinMetrics = (rawProducts || []).filter((a) => { const id = String(a?.asin || "").toUpperCase(); if (!id || seen.has(id)) return false; seen.add(id); return true; }).map((a) => {
    const t30 = a.metricsT30 || {}, t90 = a.metricsT90 || {}, t180 = a.metricsT180 || {};
    return {
      asin: a.asin, brand: a.brand || "(без бренда)", title: a.asinTitle || "", imageUrl: a.imageUrl || null,
      price: n(t180.avgSellingPrice ?? t90.avgSellingPrice ?? t30.avgSellingPrice),
      clickShareT30: n(t30.clickShare), clickShareT90: n(t90.clickShare), clickShareT180: n(t180.clickShare),
      clickCountT30: n(t30.clickCount), clickCountT90: n(t90.clickCount), clickCountT180: n(t180.clickCount),
      rating: n(a.customerReviewStarRating), reviews: n(a.customerReviewCount),
      launchDate: a.launchDate || null, bsr: n(a.avgBestSellerRank), sellers: n(t180.sellingPartnerCount ?? t90.sellingPartnerCount),
      category: a.category || "",
    };
  }).sort((a, b) => (b.clickShareT180 ?? 0) - (a.clickShareT180 ?? 0));

  const searchTermMetrics = (rawTerms || []).map((t) => ({
    term: t.keywords, svT30: n(t.searchVolumeT30), growthT30: n(t.searchVolumeGrowthRateT30),
    clickShareT30: n(t.clickShareT30), clickCountT30: n(t.clickCountT30), convT30: n(t.searchConversionRateT30), purchasesT30: n(t.purchaseCountT30),
  })).filter((t) => t.term).sort((a, b) => (b.svT30 ?? 0) - (a.svT30 ?? 0));

  const trends = (rawPoints || []).map((t) => ({
    date: t.datasetDate, sv: n(t.searchVolume), price: n(t.avgSellingPrice), conv: n(t.searchConversionRate),
    productCount: n(t.productCount), brandCount: n(t.brandCount), sellers: n(t.sellingPartnerCount), newProducts: n(t.newProductCount),
    top5Brand: n(t.top5BrandClickShare), top20Brand: n(t.top20BrandClickShare), top5Prod: n(t.top5ProductsClickShare), top20Prod: n(t.top20ProductsClickShare),
    avgReviews: n(t.avgProductReviewCount), avgRating: n(t.avgProductRating),
  })).filter((t) => t.date).sort((a, b) => (a.date < b.date ? -1 : 1));

  // Годовой объём — СУММА двенадцати месячных точек подряд (решение владельца), а не «30 дней × 12».
  // Частичной суммы не бывает: меньше двенадцати точек или пропуск месяца — значения нет.
  const y1 = lastConsecutive(trends, 12), y2 = lastConsecutive(trends, 24);
  const searchVolume12m = y1 ? sumSv(y1) : null;
  // Годовой рост — двенадцать месяцев против предыдущих двенадцати. «Рост за 30 дней» от Amazon — другая
  // величина (к предыдущим 30 дням) и годовым ростом не считается.
  const prev12 = y2 ? sumSv(y2.slice(0, 12)) : null;
  const searchVolumeGrowth12m = y2 && prev12 > 0 ? searchVolume12m / prev12 - 1 : null;
  const svT30 = n(m.searchVolumeT30);
  // Коэффициент приведения объёма за 30 дней к СРЕДНЕМУ месяцу года: пороги откалиброваны на «год / 12»,
  // и декабрьское число у рождественской ниши прошло бы порог ложно. Нет годового объёма — нет коэффициента.
  const monthlyFactor = isNum(searchVolume12m) && isNum(svT30) && svT30 > 0 ? (searchVolume12m / 12) / svT30 : null;
  const last = trends.at(-1) || null;

  const nicheSummary = {
    avgPrice: last ? last.price : null, minPrice: null, maxPrice: null,
    productCount: last ? last.productCount : null,
    searchVolumeT30: svT30, searchVolumeGrowthT30: n(m.searchVolumeGrowthRateT30),
    clickCountT30: n(m.clickCountT30), searchConversionT30: n(m.searchConversionRateT30),
    searchVolume12m, searchVolumeGrowth12m, monthlyFactor,
    priceRangeMin: n(pi?.segmentationMetadata?.priceRange?.minAvgSellingPrice), priceRangeMax: n(pi?.segmentationMetadata?.priceRange?.maxAvgSellingPrice),
  };

  const topics = rawTopics || [];
  const side = (key) => topics.filter((t) => isObj(t[key]) && isNum(n(t[key].percentOfMentions)))
    .map((t) => ({ topic: t.name, pct: n(t[key].percentOfMentions), verbatims: (t[key].verbatims || []).slice(0, 3) }))
    .sort((a, b) => b.pct - a.pct).slice(0, 10);
  const returns = topics.map((t) => ({ topic: t.name, pct: n(t.returnsInsights?.percentOfMentions) }))
    .filter((t) => t.pct !== null && t.pct > 0).sort((a, b) => b.pct - a.pct).slice(0, 10);

  return {
    format: 2,
    periods: { ...V2_PERIODS },
    parts,
    meta: {
      nicheId: pi?.id || meta.nicheId || null, nicheTitle: pi?.title || meta.nicheTitle || "",
      marketplaceId: pi?.obfuscatedMarketplaceId || meta.obfuscatedMarketplaceId || null,
      capturedAt: meta.capturedAt || null, lastUpdated: last ? last.date : null, currency: "USD", pageUrl: meta.pageUrl || null,
    },
    nicheSummary, launchPotential: {}, asinMetrics, searchTermMetrics, trends,
    pdr: { negative: side("negativeReviewInsights"), positive: side("positiveReviewInsights"), returns },
    insights: {},
  };
}
