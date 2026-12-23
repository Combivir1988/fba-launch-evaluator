// Слой доступа к показателям ниши (spec 032). ЕДИНСТВЕННОЕ место расчёта, которое знает, из какого поля
// брать показатель и за какой период он получен.
//
// Зачем он нужен. Прежний формат Amazon давал цифры за 360 дней, новый (Purchase Intent) — за 30, 90
// и 180. Тринадцать расчётных файлов читали годовые поля напрямую; на новом формате они молча получили
// бы пустоту, а соблазн «заполнить годовое поле тем, что есть» дал бы число за 180 дней под именем годового.
// Теперь расчёт спрашивает здесь, а сторож tests/poe-period-guard.test.js запрещает прямое чтение.
//
// ДЛЯ ПРЕЖНЕГО ФОРМАТА каждая функция возвращает РОВНО ТО ЖЕ, что читалось из поля напрямую, включая
// null и undefined: контрольный отпечаток прежних файлов обязан не сдвинуться (ворота SC-005).
// Отсутствующее значение остаётся отсутствующим: `?? 0` здесь запрещён (ворота SC-004).

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const own = (o, k) => o !== null && o !== undefined && Object.prototype.hasOwnProperty.call(o, k);

/** Формат объекта ниши: 2 — Purchase Intent, 1 — всё прежнее (у прежних объектов поля format нет). */
export const formatOf = (poe) => (poe?.format === 2 ? 2 : 1);
export const isV2 = (poe) => formatOf(poe) === 2;

const V1_PERIODS = Object.freeze({ share: "T360", shareRecent: "T90", term: "T360", annualSv: "T360", trendStep: "week" });
/** Периоды показателей ниши. Подписи на экране берутся отсюда, а не из констант в разметке. */
export const periodsOf = (poe) => (isV2(poe) ? { ...V1_PERIODS, ...(poe.periods || {}) } : { ...V1_PERIODS });
export const trendStep = (poe) => periodsOf(poe).trendStep;

const PERIOD_LABEL = { T30: "за 30 дн.", T90: "за 90 дн.", T180: "за 180 дн.", T360: "за 360 дн.", "12m": "сумма 12 месяцев", week: "по неделям", month: "по месяцам" };
export const periodLabel = (period) => PERIOD_LABEL[period] || "";

// ---- строка товара. Формат определяется по самой строке: у нового формата годового поля НЕТ.
const v2Row = (a) => !own(a, "clickShareT360") && own(a, "clickShareT180");
/** Доля кликов товара за самый длинный период файла (360 дней у прежнего формата, 180 у нового). */
export const shareLong = (a) => (v2Row(a) ? a.clickShareT180 : a?.clickShareT360);
/** Доля кликов за 90 дней — есть в обоих форматах. */
export const shareRecent = (a) => a?.clickShareT90;
/** Число кликов по товару за самый длинный период. */
export const clicksLong = (a) => (v2Row(a) ? a.clickCountT180 : a?.clickCountT360);
/** Число кликов по товару за тот же период, что у запросов (год у прежнего формата, 30 дней у нового). */
export const clicksTermPeriod = (a) => (v2Row(a) ? a.clickCountT30 : a?.clickCountT360);
/** Период, за который взята доля shareLong у этой строки. */
export const shareLongPeriod = (a) => (v2Row(a) ? "T180" : "T360");
/** Имя поля, в котором у этой строки лежит доля за длинный период — для кода, пересобирающего строки. */
export const shareLongKey = (a) => (v2Row(a) ? "clickShareT180" : "clickShareT360");

// ---- строка запроса
const v2Term = (t) => !own(t, "svT360") && own(t, "svT30");
/** Объём поиска запроса за период файла (год / 30 дней). Годится там, где запросы сравниваются МЕЖДУ СОБОЙ. */
export const termSv = (t) => (v2Term(t) ? t.svT30 : t?.svT360);
export const termShare = (t) => (v2Term(t) ? t.clickShareT30 : t?.clickShareT360);
export const termConv = (t) => (v2Term(t) ? t.convT30 : t?.convT360);
/** Рост запроса год к году. У нового формата его нет: рост за 30 дней — другая величина. */
export const termYoy = (t) => (v2Term(t) ? null : t?.growthT360Yoy);
export const termTopClicked = (t) => (v2Term(t) ? [] : t?.topClicked);
/**
 * Объём запроса в СРЕДНИЙ месяц года — то, с чем сравниваются пороги.
 * Прежний формат: год / 12. Новый: 30 дней × коэффициент приведения (годовой объём ниши / 12 ÷ объём
 * ниши за 30 дней); допущение — сезонность запроса равна сезонности ниши. Нет годового объёма — значения
 * нет: сырое число за 30 дней у сезонной ниши прошло бы порог ложно.
 */
export function termMonthlySv(t, poe) {
  if (!v2Term(t)) return isNum(t?.svT360) ? t.svT360 / 12 : null;
  const k = poe?.nicheSummary?.monthlyFactor;
  return isNum(t.svT30) && isNum(k) ? t.svT30 * k : null;
}
/** true, если месячный объём запроса выведен, а не взят у Amazon как есть. */
export const monthlySvDerived = (poe) => isV2(poe);

// ---- ниша
export const annualSv = (poe) => (isV2(poe) ? poe.nicheSummary?.searchVolume12m ?? null : poe?.nicheSummary?.searchVolumeT360);
export const annualSvGrowth = (poe) => (isV2(poe) ? poe.nicheSummary?.searchVolumeGrowth12m ?? null : poe?.nicheSummary?.searchVolumeGrowthT360);
/** Рост поиска за квартал. В новом формате нет: у Amazon остался только рост за 30 дней. */
export const recentSvGrowth = (poe) => (isV2(poe) ? null : poe?.nicheSummary?.searchVolumeGrowthT90);
/** Доля возвратов. В новом формате числа нет — человек вводит сам. НЕ ноль. */
export const returnRate = (poe) => (isV2(poe) ? null : poe?.nicheSummary?.returnRateT360);
/** Диапазон проданных единиц за год. В новом формате нет. */
export function unitsRange(poe) {
  if (isV2(poe)) return null;
  const s = poe?.nicheSummary; if (!s) return null;
  return { min: s.minUnitsT360, max: s.maxUnitsT360 };
}

// ---- показатели «сейчас / квартал назад / год назад»
// Прежний формат отдавал их готовыми (launchPotential). В новом их нет — они ВЫВОДЯТСЯ из месячных точек:
// последняя, на три месяца раньше, на двенадцать месяцев раньше. Выведенное помечено derived: true.
const STATS = {
  top5Brands: { v1: ["top5BrandsClickShareT360"], v2: "top5Brand" },
  top20Brands: { v1: ["top20BrandsClickShareT360"], v2: "top20Brand" },
  top5Products: { v1: ["top5ProductsClickShareT360"], v2: "top5Prod" },
  top20Products: { v1: ["top20ProductsClickShareT360"], v2: "top20Prod" },
  brandCount: { v1: ["brandCountT360", "brandCount"], v2: "brandCount" },
  productCount: { v1: ["productCount"], v2: "productCount" },
  sellerCount: { v1: ["sellingPartnerCountT360", "sellingPartnerCount"], v2: "sellers" },
  avgReviewCount: { v1: ["avgReviewCount"], v2: "avgReviews" },
  avgRating: { v1: ["avgReviewRating"], v2: "avgRating" },
  avgPrice: { v1: ["avgProductPrice"], v2: "price" },
  newProducts: { v1: ["newProductsLaunchedT360"], v2: null },       // в новом формате есть только число новых за месяц — годового нет
  successfulLaunches: { v1: ["successfulLaunchesT360"], v2: null }, // в новом формате нет вовсе
  sponsoredPct: { v1: ["sponsoredProductsPercentageT360", "sponsoredProductsPercentage"], v2: null },
  primePct: { v1: ["primeProductsPercentageT360", "primeProductsPercentage"], v2: null },
  oosRate: { v1: ["avgOOSRateT360", "avgOOSRate"], v2: null },
};
const monthIdx = (d) => { const m = /^(\d{4})-(\d{2})/.exec(String(d || "")); return m ? Number(m[1]) * 12 + Number(m[2]) : null; };

/** Готовый показатель прежнего формата как он лежит в файле. У нового формата — undefined (готовых нет). */
export function readyStat(poe, name) {
  if (isV2(poe)) return undefined;
  const lp = poe?.launchPotential; if (!lp) return undefined;
  for (const k of STATS[name]?.v1 || [name]) if (lp[k]) return lp[k];
  return undefined;
}

/**
 * Текущее значение показателя или null. Прежний формат: первое непустое `.current` среди вариантов имени
 * (так читалось и раньше: `a?.current ?? b?.current ?? null`). Новый: последняя месячная точка.
 */
export function statCurrent(poe, name) {
  if (isV2(poe)) return trendStat(poe, name)?.current ?? null;
  const lp = poe?.launchPotential || {};
  for (const k of STATS[name]?.v1 || [name]) { const v = lp[k]?.current; if (v !== null && v !== undefined) return v; }
  return null;
}

/**
 * Объект ниши для расчёта ВНУТРИ ценового диапазона: строки товаров заменены, готовые сводные показатели
 * всей ниши (доли топ-5/топ-20 марок, среднее отзывов) сняты — их посчитает расчёт по строкам диапазона,
 * средняя цена подменена средней по диапазону. Ровно то, что делал shared/price-band.js до spec 032.
 */
export function withBandRows(poe, rows, avgPrice) {
  const lp = poe.launchPotential ? { ...poe.launchPotential, top5BrandsClickShareT360: undefined, top20BrandsClickShareT360: undefined, avgReviewCount: undefined } : poe.launchPotential;
  return { ...poe, asinMetrics: rows, launchPotential: lp, nicheSummary: poe.nicheSummary ? { ...poe.nicheSummary, avgPrice } : poe.nicheSummary };
}

/** Примечание подпункта 1c, когда объём взят из файла ниши. Текст для прежнего формата — дословно прежний. */
export const monthlySvNote = (poe) => (isV2(poe)
  ? "ПРОКСИ Amazon: объём запросов ниши за 30 дней, приведённый к среднему месяцу года (выведено) — сверить по Cerebro"
  : "ПРОКСИ POE: searchVolumeT360/12 по запросам ниши — сверить по Cerebro");
/** Подпись источника в сверке «SV главного ключа». */
export const monthlySvSource = (poe) => (isV2(poe) ? "Amazon, средний месяц (выведено)" : "POE T360/12");

/** Строка запроса для AI: у каждого объёма и доли — имя своего периода. Для прежнего формата — прежние ключи. */
export function aiTermRow(t, r3) {
  if (v2Term(t)) return { term: t.term, svT30: t.svT30, growthT30: r3(t.growthT30), conv: r3(t.convT30), clickShare: r3(t.clickShareT30), period: "T30" };
  return { term: t.term, svT360: t.svT360, growthYoy: r3(t.growthT360Yoy), conv: r3(t.convT360), clickShare: r3(t.clickShareT360), topClicked: t.topClicked.map((x) => x.asin) };
}
const AI_LP_V1 = ["productCount", "brandCount", "sellingPartnerCount", "newProductsLaunchedT360", "successfulLaunchesT360", "avgReviewCount", "avgReviewRating", "sponsoredProductsPercentage", "top5BrandsClickShareT360", "top20ProductsClickShareT360", "avgProductPrice", "avgOOSRate"];
const AI_STATS_V2 = ["productCount", "brandCount", "sellerCount", "avgReviewCount", "avgRating", "top5Brands", "top20Products", "avgPrice"];
/** Сводные показатели ниши для AI. Прежний формат — прежний набор; новый — выведенные из месячных точек, с пометкой. */
export function aiStats(poe, pick) {
  if (!isV2(poe)) return pick(poe.launchPotential, AI_LP_V1);
  const out = { note: "значения «сейчас / квартал назад / год назад» выведены из месячных точек Amazon; успешных запусков, доли рекламы и наличия новый формат не сообщает" };
  for (const k of AI_STATS_V2) { const s = trendStat(poe, k); if (s) out[k] = { current: s.current, qoq: s.qoq, yoy: s.yoy }; }
  return out;
}

/** Блок ниши для AI: сводка, показатели с историей и запросы — в прежнем порядке ключей. */
export const aiNicheBlock = (poe, pick, r3) => ({ summary: poe.nicheSummary, launchPotential: aiStats(poe, pick), terms: poe.searchTermMetrics.slice(0, 20).map((t) => aiTermRow(t, r3)) });

/** Показатель с историей. Прежний формат — как в файле; новый — выведен из месячных точек. */
export function trendStat(poe, name) {
  if (!isV2(poe)) return readyStat(poe, name);
  const field = STATS[name]?.v2; const pts = poe.trends || [];
  if (!field || !pts.length) return undefined;
  const last = pts.at(-1), base = monthIdx(last.date);
  // Точка РОВНО на столько месяцев раньше. Ближайшая «примерно» не годится: год назад — это год назад.
  const back = (months) => { const p = pts.find((x) => monthIdx(x.date) === base - months); return p && isNum(p[field]) ? p[field] : null; };
  return { current: isNum(last[field]) ? last[field] : null, qoq: back(3), yoy: back(12), derived: true };
}

/** Перечень отсутствующих в файле частей — для текстов «в файле нет этой части» (FR-003). */
export function missingParts(poe) {
  if (!isV2(poe)) return [];
  return Object.entries(poe.parts || {}).filter(([, s]) => s === "missing").map(([k]) => k);
}

/** Сводка о файле ниши для результата расчёта: формат, периоды, части. Ничего не решает — подписывает. */
export function poeInfoOf(poe) {
  if (!poe) return null;
  const info = { format: formatOf(poe), periods: periodsOf(poe), parts: isV2(poe) ? { ...(poe.parts || {}) } : null, missing: missingParts(poe),
    monthlyFactor: isV2(poe) ? poe.nicheSummary?.monthlyFactor ?? null : null };
  if (isV2(poe)) {
    // Показатели «сейчас / квартал назад / год назад», выведенные из месячных точек, и годовые числа —
    // чтобы экран, публичная ссылка и скачанный HTML показывали их с пометкой, не зная устройства файла.
    info.stats = {};
    for (const k of ["productCount", "brandCount", "sellerCount", "avgReviewCount", "avgRating", "top5Brands", "top5Products", "top20Products", "avgPrice"]) { const s = trendStat(poe, k); if (s) info.stats[k] = { current: s.current, qoq: s.qoq, yoy: s.yoy }; }
    info.annualSv = annualSv(poe); info.annualSvGrowth = annualSvGrowth(poe); info.svT30 = poe.nicheSummary?.searchVolumeT30 ?? null;
    info.trendPoints = (poe.trends || []).length; info.merged = Boolean(poe.merged);
  }
  return info;
}
