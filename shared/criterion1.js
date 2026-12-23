// Критерий 1 — Рыночный контекст (1a–1h). Источник приоритетов: manual > xray/cerebro > poe (прокси).
// В счёт «N из 8» идут только чёткие OK; warn (в т.ч. пограничная цена) не засчитывается.
import { sum, median, relDelta, safeDiv } from "./num.js";
import { poeRevenueProxy } from "./parse-poe.js";
import { seasonality, seasonalityMonthly } from "./seasonality.js";
import { isV2, readyStat, annualSvGrowth, monthlySvNote, trendStep } from "./poe-view.js";

const item = (o) => ({ value: null, unit: "", threshold: "", status: "na", source: null, note: "", ...o });
const triage = (v, okFn, failFn) => (v === null || v === undefined || Number.isNaN(v) ? "na" : okFn(v) ? "ok" : failFn(v) ? "fail" : "warn");

/** Человеческая фраза о сезонности: сколько времени внизу, насколько глубоко и когда.
 *  Без просадок месяц НЕ выдумывается — это отдельное требование (FR-009). */
function seasonNote(s) {
  if (!s.dips) return `${s.weeks} нед.: просадок ниже обычного спроса нет (обычный уровень ${Math.round(s.normal).toLocaleString("ru-RU")})`;
  const pct = Math.round(s.downShare * 100);
  const deep = Math.round(s.depth * 100);
  const head = `${s.downWeeks} нед. из ${s.weeks} (${pct} % истории) ниже обычного спроса, в среднем на ${deep} % ниже`;
  const when = s.monthsLabel ? `; самая длинная просадка ${s.longest} нед. — ${s.monthsLabel}` : "";
  const many = s.dips > 1 ? `; просадок ${s.dips}` : "";
  return head + when + many;
}

const monthWord = (n) => (n === 1 ? "месяц" : n >= 2 && n <= 4 ? "месяца" : "месяцев");
/** То же для МЕСЯЧНОГО ряда (spec 032): длительность называется в месяцах, не в неделях. */
function seasonNoteMonthly(s) {
  if (!s.dips) return `${s.points} мес.: месяцев ниже обычного спроса нет (обычный уровень ${Math.round(s.normal).toLocaleString("ru-RU")} в месяц)`;
  const deep = Math.round(s.depth * 100);
  const head = `${s.downMonths} ${monthWord(s.downMonths)} из ${s.points} ниже обычного спроса, в среднем на ${deep} % ниже`;
  const when = s.monthsLabel ? (s.downMonths === 1 ? ` — ${s.monthsLabel}` : `; самая длинная просадка ${s.longest} мес. — ${s.monthsLabel}`) : "";
  const many = s.dips > 1 ? `; просадок ${s.dips}` : "";
  return head + when + many;
}

export function criterion1(p) {
  const { xray, cerebro, poe, inputs, thresholds: th, competition: comp, traffic: tr } = p;
  const t = th.criterion1;
  const mo = inputs.manualOverrides || {};
  const items = {};

  // 1a — Niche Revenue
  {
    const it = item({ unit: "$/мес", threshold: `≥ $${fmtK(t.nicheRevenueMonthly)}/мес` });
    const proxy = poe ? poeRevenueProxy(poe) : null;
    if (xray?.asins?.length) {
      const ex = new Set((inputs.excludedBrands || []).map((b) => b.toLowerCase()));
      it.value = sum(xray.asins.filter((a) => !ex.has(a.brand.toLowerCase())).map((a) => a.asinRevenue));
      it.source = "xray"; it.note = "Σ ASIN Revenue (Xray, без исключённых брендов)";
      if (proxy) { it.proxyValue = proxy.monthly; it.proxyDelta = relDelta(it.value, proxy.monthly); it.note += `; прокси POE $${fmtK(proxy.monthly)} (расхождение ${Math.round((it.proxyDelta ?? 0) * 100)} %)`; }
    } else if (proxy) {
      it.value = proxy.monthly; it.source = "proxy"; it.proxyRange = [proxy.low, proxy.high];
      it.note = "ПРОКСИ POE: units × avgPrice / 12 — систематически занижает (до 10×), нужна сверка по Xray";
    }
    items["1a"] = finalize(it, mo["1a"], (v) => v >= t.nicheRevenueMonthly, (v) => v < t.nicheRevenueMonthly * 0.5);
  }
  // 1b — Средняя цена (медиана «проверенных» конкурентов)
  {
    const it = item({ unit: "$", threshold: `≥ $${t.priceOk} OK · $${t.priceWarn}–${t.priceOk} погранично · < $${t.priceWarn} НЕ OK` });
    if (xray?.asins?.length) {
      const proven = xray.asins.filter((a) => a.price !== null && (a.reviews ?? 0) >= t.provenReviews);
      const pool = proven.length >= 3 ? proven : xray.asins.filter((a) => a.price !== null);
      it.value = median(pool.map((a) => a.price)); it.source = "xray";
      it.note = proven.length >= 3 ? `медиана ${proven.length} листингов с ≥ ${t.provenReviews} отзывов` : "мало проверенных листингов — медиана по всем";
      it.allMedian = median(xray.asins.map((a) => a.price));
    } else if (poe?.nicheSummary?.avgPrice !== null && poe?.nicheSummary?.avgPrice !== undefined) {
      it.value = poe.nicheSummary.avgPrice; it.source = "poe"; it.note = isV2(poe) ? "средняя цена ниши за последний месяц (Amazon)" : "средняя цена ниши (POE)";
      const proven = (poe.asinMetrics || []).filter((a) => a.price !== null && (a.reviews ?? 0) >= t.provenReviews);
      if (proven.length >= 3) { it.provenMedian = median(proven.map((a) => a.price)); it.note += `; медиана проверенных $${it.provenMedian.toFixed(2)}`; }
    }
    items["1b"] = finalize(it, mo["1b"], (v) => v >= t.priceOk, (v) => v < t.priceWarn);
  }
  // 1c — Adj. SV
  {
    const it = item({ unit: "/мес", threshold: `≥ ${t.adjSv.toLocaleString("ru-RU")}/мес` });
    if (tr?.source === "cerebro" && tr.adjSv !== null) { it.value = tr.adjSv; it.source = "cerebro"; it.note = `SV core ${tr.svCore} + 0.4 × Σ кластера (${tr.clusterCount} ключей)`; }
    else if (tr?.source === "poe" && tr.adjSv !== null) { it.value = tr.adjSv; it.source = "proxy"; it.note = monthlySvNote(poe); }
    items["1c"] = finalize(it, mo["1c"], (v) => v >= t.adjSv, (v) => v < t.adjSv * 0.5);
  }
  // 1d — Отзывы по нише
  {
    const it = item({ unit: "отзывов", threshold: `< ${t.reviewsOk} OK · > ${t.reviewsFail} НЕ OK` });
    if (comp?.reviewBarrier?.avg !== null && comp?.reviewBarrier?.avg !== undefined) {
      it.value = comp.reviewBarrier.avg; it.source = comp.source; it.median = comp.reviewBarrier.median;
      // Решает МЕДИАНА (spec 022, D1): вопрос подпункта — сколько отзывов у того, с кем придётся
      // конкурировать, а не сколько в среднем по нише. Среднее остаётся на экране как число.
      it.decidedBy = "median";
      it.note = it.median === null
        ? `медианы нет — статус по среднему ${Math.round(it.value)}`
        : `медиана ${Math.round(it.median)} — по ней и статус; среднее ${Math.round(it.value)} искажают выбросы`;
    }
    items["1d"] = finalize(it, mo["1d"], (v) => v < t.reviewsOk, (v) => v > t.reviewsFail);
  }
  // spec 016: что именно значит присутствие Amazon — своя марка, доминирующий вендор или обычный конкурент
  const az = p.amazon || null;
  const azHard = az ? az.level === "own" || az.level === "dominant" || az.level === "unknown" : Boolean(comp?.amazonSells);
  const azWatch = az ? az.level === "watch" : false;
  const azPct = (x) => Math.round((x || 0) * 100) + " %";
  const azNote = !az || !az.present ? "" : az.level === "own" ? ` — собственная марка Amazon (${az.ownBrands.map((b) => b.brand).join(", ")}), НЕ OK при любой доле`
    : az.level === "dominant" ? ` — вендор ${az.vendors[0]?.brand} держит ${azPct(az.maxVendorShare)}, выше порога доминации ${azPct(az.blockAt)}`
    : az.level === "watch" ? ` — вендор ${az.vendors[0]?.brand} держит ${azPct(az.maxVendorShare)}: смотрите внимательно (порог «внимательно» ${azPct(az.watchAt)})`
    : az.level === "normal" ? ` — это чужие бренды-вендоры, крупнейший ${azPct(az.maxVendorShare)}: обычные конкуренты` : "";
  // 1e — Доминация бренда / Amazon
  {
    const it = item({ unit: "%", threshold: `Top Brand < ${Math.round(t.topBrandShare * 100)} % и нет Amazon как продавца`, pct: true });
    if (comp?.topBrandShare !== null && comp?.topBrandShare !== undefined) {
      it.value = comp.topBrandShare; it.source = comp.source; it.brand = comp.topBrand;
      it.note = `${comp.topBrand}: ${(comp.topBrandShare * 100).toFixed(1)} % ${comp.source === "xray" ? "выручки" : "кликов (прокси)"}${comp.incumbent ? " · ваш бренд не считается барьером (вы уже в нише)" : ""}`;
      if (comp.amazonSells) it.note += `; Amazon продаёт сам (${comp.amazonSellsSource === "user" ? "указано вручную" : "по Xray, колонки Seller / Fulfillment"})${azNote}`;
    }
    // spec 016: сам факт «Amazon продаёт» больше не валит 1e — валит своя марка Amazon или доминация вендора.
    items["1e"] = finalize(it, mo["1e"], (v) => v < t.topBrandShare && !azHard && !azWatch, (v) => v >= t.topBrandShare || azHard);
  }
  // 1f — Концентрация ниши (spec 019). Прежняя мера, доля топ-5 БРЕНДОВ, была зелёной в 1 нише из 65:
  // пять брендов почти всегда держат почти всё, и подпункт не различал ничего. Концентрация — сумма квадратов
  // долей брендов — различает: на тех же 65 нишах разброс 616…6427 при медиане 1835.
  // Единица — число шкалы 0…10 000, не процент. Рядом обязаны стоять ДВА поясняющих числа: доля топ-5
  // ЛИСТИНГОВ (её читают глазом) и размер выборки, без которого первая вводит в заблуждение (D3).
  {
    const it = item({ unit: "", threshold: `< ${t.hhiOk} раздроблена · ≥ ${t.hhiFail} концентрирована`, extra: null });
    if (comp?.hhi !== null && comp?.hhi !== undefined) {
      it.value = comp.hhi; it.source = comp.source;
      it.extra = { top5ListingShare: comp.top5ListingShare, listingCount: comp.listingCount };
      const share = typeof comp.top5ListingShare === "number" ? `${(comp.top5ListingShare * 100).toFixed(0)} %` : "—";
      it.note = `пять крупнейших листингов держат ${share} выручки; листингов в выборке ${comp.listingCount}`
        + (comp.incumbent ? "; ваш бренд не считается барьером (вы уже в нише)" : "");
    }
    items["1f"] = finalize(it, mo["1f"], (v) => v < t.hhiOk, (v) => v >= t.hhiFail);
  }
  // 1g — Сезонность: ДОЛЯ ИСТОРИИ, которую ниша провела ниже обычного спроса (spec 026).
  // Прежняя мера «лучшая неделя против худшей» брала неделю Чёрной пятницы за норму и объявляла
  // остальной год просадкой: ok 1 · warn 14 · fail 51 на 66 живых нишах.
  {
    // spec 032: у нового формата Amazon тренды месячные. Статус выносится по ЧИСЛУ слабых месяцев —
    // недельное правило к месячному ряду не применяется, и наоборот.
    const monthly = poe ? trendStep(poe) === "month" : false;
    const it = item({ unit: "%", threshold: monthly
      ? `слабых месяцев из ${t.seasonMonthlyPoints}: не больше ${t.seasonMonthlyOkMax} OK · ${t.seasonMonthlyFailMin} и больше НЕ OK`
      : `ниже обычного спроса < ${Math.round(t.seasonDownOk * 100)} % года OK · > ${Math.round(t.seasonDownFail * 100)} % НЕ OK`, pct: true });
    let sm = null;
    if (poe && monthly) {
      sm = seasonalityMonthly(poe.trends, { lowOf: t.seasonLowOf, points: t.seasonMonthlyPoints });
      if (sm.reason === "short_history") { it.note = `недостаточно истории трендов (месячных точек ${sm.points}, нужно ${t.seasonMonthlyPoints}) — это не «НЕ OK»`; sm = null; }
      else if (sm.reason === "no_demand") { it.note = "в ряду нет ненулевого спроса — сезонность считать не по чему"; sm = null; }
      else {
        it.value = sm.downShare; it.source = "poe";
        it.extra = { step: "month", downMonths: sm.downMonths, points: sm.points, downShare: sm.downShare, dips: sm.dips, longest: sm.longest, depth: sm.depth, months: sm.months, monthsLabel: sm.monthsLabel, normal: sm.normal, lowOf: sm.lowOf };
        it.note = seasonNoteMonthly(sm);
      }
    } else if (poe) {
      const s = seasonality(poe.trends, { lowOf: t.seasonLowOf, minRun: t.seasonMinRun, minWeeks: t.minTrendWeeks });
      if (s.reason === "short_history") it.note = `недостаточно истории трендов (меньше ${t.minTrendWeeks} недель) — это не «НЕ OK»`;
      else if (s.reason === "no_demand") it.note = "в ряду нет ненулевого спроса — сезонность считать не по чему";
      else {
        it.value = s.downShare; it.source = "poe";
        it.extra = { downShare: s.downShare, downWeeks: s.downWeeks, weeks: s.weeks, dips: s.dips, longest: s.longest, depth: s.depth, months: s.months, monthsLabel: s.monthsLabel, normal: s.normal, lowOf: s.lowOf };
        it.note = seasonNote(s);
      }
    }
    // Ручной ввод — это доля года, и судится он по порогам долей, каким бы ни был шаг ряда.
    const manual1g = mo["1g"] && mo["1g"].value !== null && mo["1g"].value !== undefined && mo["1g"].value !== "";
    items["1g"] = sm && !manual1g
      ? finalize(it, mo["1g"], () => sm.downMonths <= t.seasonMonthlyOkMax, () => sm.downMonths >= t.seasonMonthlyFailMin)
      : finalize(it, mo["1g"], (v) => v < t.seasonDownOk, (v) => v > t.seasonDownFail);
  }
  // 1h — Успешность запусков + рост SV
  {
    const it = item({ unit: "%", threshold: `успешных запусков ≥ ${Math.round(t.launchOk * 100)} % OK · < ${Math.round(t.launchFail * 100)} % НЕ OK`, pct: true });
    const launched = readyStat(poe, "newProducts")?.current, ok = readyStat(poe, "successfulLaunches")?.current;
    if (typeof launched === "number" && launched > 0 && typeof ok === "number") {
      it.value = ok / launched; it.source = "poe";
      const g = annualSvGrowth(poe);
      it.note = `${ok} успешных из ${launched} запусков за 360 дн.` + (typeof g === "number" ? `; рост SV за год ${(g * 100).toFixed(0)} %` : "");
    } else if (isV2(poe)) {
      // spec 032: новый формат Amazon сообщает число новых товаров за месяц, но не число УСПЕШНЫХ запусков.
      // Доли успешных посчитать не из чего — это «нет данных», а не «успешных ноль».
      const g = annualSvGrowth(poe);
      it.note = "новый формат Amazon не сообщает число успешных запусков — нет данных" + (typeof g === "number" ? `; рост поиска за год ${(g * 100).toFixed(0)} % (двенадцать месяцев против предыдущих двенадцати)` : "");
    } else if (poe) it.note = "запусков за 360 дн. нет — нет данных";
    items["1h"] = finalize(it, mo["1h"], (v) => v >= t.launchOk, (v) => v < t.launchFail);
  }

  return summarizeCriterion1(items, t);
}

/** Итоги Критерия 1 по готовым подпунктам (используется и после подстановки 1a «по всей нише» при активном ценовом диапазоне). */
export function summarizeCriterion1(items, t) {
  const okCount = Object.values(items).filter((i) => i.status === "ok").length;
  const failCount = Object.values(items).filter((i) => i.status === "fail").length;
  const naCount = Object.values(items).filter((i) => i.status === "na").length;
  const proxyCount = Object.values(items).filter((i) => i.source === "proxy").length;
  return { items, okCount, failCount, naCount, proxyCount, total: 8, passCount: t.passCount, pass: okCount >= t.passCount,
    redItems: Object.entries(items).filter(([, i]) => i.status === "fail").map(([k]) => k),
    label: okCount >= t.passCount ? "ПРОЙДЕН" : "НИЖЕ ПОРОГА" };
}

function finalize(it, override, okFn, failFn) {
  if (override && override.value !== null && override.value !== undefined && override.value !== "") {
    it.autoValue = it.value; it.autoSource = it.source;
    it.value = Number(override.value); it.source = "manual"; it.note = (override.note ? override.note + "; " : "") + "введено вручную";
    it.decidedBy = "value"; // ручной ввод решает сам, какой бы ни была мера подпункта
  }
  // spec 022: подпункт может решать не по it.value. Сейчас так делает только 1d (медиана вместо
  // среднего), но механизм общий, чтобы следующая такая смена не потребовала трогать finalize.
  const judged = it.decidedBy === "median" && it.median !== null && it.median !== undefined ? it.median : it.value;
  if (it.decidedBy === undefined) it.decidedBy = "value";
  if (it.decidedBy === "median" && (it.median === null || it.median === undefined)) it.decidedBy = "value";
  it.status = triage(judged, okFn, failFn);
  return it;
}
function fmtK(v) { return v >= 1e6 ? (v / 1e6).toFixed(2) + "M" : v >= 1e3 ? Math.round(v / 1e3) + "k" : String(Math.round(v)); }
export { safeDiv };
