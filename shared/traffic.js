// Распределение трафика, Adj. SV (SKILL), концентрация кликов POE.
import { sum, safeDiv, median } from "./num.js";
import { tokens, brandMatcher } from "./parse-cerebro.js";
import { isV2, termSv, termShare, termConv, termYoy, termMonthlySv, statCurrent, annualSvGrowth, recentSvGrowth, returnRate } from "./poe-view.js";

export function traffic(p) {
  const { cerebro, poe, inputs, thresholds: th } = p;
  const out = { source: null, svCore: null, adjSv: null, clusterSv: null, clusterCount: 0, top2Share: null, relevantCount: null, groups: null,
    status: "na", cluster: [], cpcCore: null, poeConcentration: null, brandedShare: null };

  if (cerebro?.keywords?.length) {
    const selected = new Set((inputs.clusterKeywords || []).map((s) => s.toLowerCase()));
    const core = String(inputs.coreKeyword || "").toLowerCase().trim();
    const cluster = cerebro.keywords.filter((k) => selected.has(k.phrase.toLowerCase()) || k.phrase.toLowerCase() === core);
    const coreRow = cluster.find((k) => k.phrase.toLowerCase() === core) || cluster[0];
    if (cluster.length) {
      out.source = "cerebro";
      out.svCore = coreRow?.sv ?? 0;
      const bids5 = [...cluster].sort((a, b) => b.sv - a.sv).slice(0, 5).map((k) => k.bid).filter((b) => typeof b === "number");
      out.cpcCore = coreRow?.bid ?? median(bids5);
      out.cpcSource = coreRow?.bid != null ? `Sugg. Bid «${coreRow.phrase}»` : bids5.length ? "медиана Sugg. Bid топ-5 ключей кластера" : null;
      const others = cluster.filter((k) => k !== coreRow);
      out.adjSv = out.svCore + 0.4 * sum(others.map((k) => k.sv));
      out.clusterSv = sum(cluster.map((k) => k.sv));
      out.clusterCount = cluster.length;
      const sorted = [...cluster].sort((a, b) => b.sv - a.sv);
      out.top2Share = safeDiv(sum(sorted.slice(0, 2).map((k) => k.sv)), out.clusterSv);
      const minSv = inputs.clusterMinSv ?? th.traffic.minSv;
      out.minSv = minSv; out.multiAsin = cerebro.flags?.multiAsin ?? false;
      out.relevantCount = cluster.filter((k) => k.sv >= minSv).length;
      // группы = по «головному» слову фразы (последний токен)
      const g = new Map();
      for (const k of cluster) { const t = tokens(k.phrase); const head = t[t.length - 1] || k.phrase; g.set(head, (g.get(head) || 0) + k.sv); }
      out.groups = [...g.entries()].filter(([, sv]) => sv / (out.clusterSv || 1) >= 0.05).length;
      out.cluster = sorted.slice(0, 60).map((k) => ({ phrase: k.phrase, sv: k.sv, svTrend: k.svTrend, bid: k.bid, competingProducts: k.competingProducts, competingIsBound: k.competingIsBound, abaClickShare: k.abaClickShare, relevance: k.relevance, keywordSales: k.keywordSales, rankingCompetitors: k.rankingCompetitors, competitorRankAvg: k.competitorRankAvg, cpr: k.cpr }));
      out.clusterSales = sum(cluster.map((k) => k.keywordSales));
      const bad = (out.top2Share !== null && out.top2Share > th.traffic.top2ShareMax) || (out.relevantCount < th.traffic.relevantMin) || (out.groups < th.traffic.groupsMin);
      const good = out.top2Share !== null && out.top2Share <= th.traffic.top2ShareMax && out.relevantCount >= th.traffic.relevantMin && out.groups >= th.traffic.groupsMin;
      out.status = good ? "ok" : bad && out.top2Share > th.traffic.top2ShareMax ? "fail" : "warn";
    }
  }
  if (!out.source && poe?.searchTermMetrics?.length) {
    out.source = "poe";
    const terms = poe.searchTermMetrics;
    // spec 032. Объём запроса «в месяц» — это СРЕДНИЙ месяц года: год / 12 у прежнего формата Amazon,
    // 30 дней × коэффициент приведения у нового. Если у нового формата нет годового объёма (меньше двенадцати
    // месячных точек), месячного объёма НЕТ — ноль дал бы подпункту 1c красный статус вместо «нет данных».
    const total = sum(terms.map((t) => termSv(t)));
    const mo = (t) => termMonthlySv(t, poe);
    const noMonthly = isV2(poe) && typeof poe.nicheSummary?.monthlyFactor !== "number";
    out.svCore = noMonthly ? null : (mo(terms[0]) ?? 0);
    out.adjSv = noMonthly ? null : out.svCore + 0.4 * sum(terms.slice(1).map((t) => mo(t) ?? 0));
    out.clusterSv = noMonthly ? null : isV2(poe) ? sum(terms.map((t) => mo(t) ?? 0)) : total / 12; out.clusterCount = terms.length;
    out.top2Share = safeDiv(sum(terms.slice(0, 2).map((t) => termSv(t))), total);
    out.relevantCount = terms.length; out.groups = null;
    out.cluster = terms.slice(0, 40).map((t) => ({ phrase: t.term, sv: noMonthly ? null : Math.round(mo(t) ?? 0), svTrend: termYoy(t) !== null ? termYoy(t) * 100 : null, bid: null, competingProducts: null, abaClickShare: termShare(t), conv: termConv(t) }));
    out.status = out.top2Share !== null && out.top2Share > th.traffic.top2ShareMax ? "warn" : "ok";
  }
  if (poe) {
    const terms = poe.searchTermMetrics || [];
    const totalSv = sum(terms.map((t) => termSv(t))) || 1;
    const conv = terms.length ? sum(terms.map((t) => (termConv(t) ?? 0) * (termSv(t) ?? 0))) / totalSv : null;
    const sponsored = statCurrent(poe, "sponsoredPct");
    // Ключ роста называет СВОЙ период: у нового формата Amazon (spec 032) годовой рост выведен из месячных
    // точек («двенадцать месяцев против предыдущих двенадцати»), а квартального нет вовсе.
    const growth = isV2(poe) ? { svGrowth12m: annualSvGrowth(poe) ?? null } : { svGrowthT360: annualSvGrowth(poe) ?? null, svGrowthT90: recentSvGrowth(poe) ?? null };
    out.poeConcentration = {
      top5Brands: statCurrent(poe, "top5Brands"), top20Brands: statCurrent(poe, "top20Brands"),
      top5Products: statCurrent(poe, "top5Products"), top20Products: statCurrent(poe, "top20Products"),
      sponsoredPct: sponsored, searchConv: conv, returnRate: returnRate(poe) ?? null,
      ...growth,
      flags: {
        unmetDemand: conv !== null && conv < th.poe.searchConvLow,
        adWar: sponsored !== null && sponsored > th.poe.sponsoredHigh,
        top20Heavy: (statCurrent(poe, "top20Products") ?? 0) > th.poe.top20ProductsHigh,
      },
    };
  }
  return out;
}

/** Критерий 3: Brand Loyalty = SV(бренд + core) / SV(core).
 *  spec 023: имя бренда ищется ОБЩИМ матчером — тем же, что размечает брендовые запросы.
 *  Прежде здесь стояла своя подстрочная проверка, то есть второе правило «что такое брендовый запрос»
 *  в том же приложении; две копии одного правила расходятся при первой же правке (урок спек 020 и 022).
 *  Замер двумя отдельными процессами: вердикт не меняется ни у одного из 69 анализов,
 *  число зелёных в Критерии 5 — тоже, статус подпункта меняется у одного (warn → ok). */
export function brandLoyalty(cerebro, brand, svCore, coreKeyword = "") {
  if (!cerebro?.keywords?.length || !brand || !svCore) return null;
  // «Голова» двухсловного имени здесь ВЫКЛЮЧЕНА намеренно. Она нужна, чтобы ОТСЕИВАТЬ фразы из кластера,
  // где лишняя строгость дёшева. В измеряемой доле она даёт чушь: у лидера «Fresh Products» голова «fresh»
  // затянула бы «fresh wave odor removing gel» (чужая марка) и «lemon fresh» (просто слово) — замер дал 397,8 %
  // при прежних 5,5 %. Доля с именем бренда обязана считаться по ИМЕНИ, а не по его первому слову.
  const isBrand = brandMatcher([brand], coreKeyword, { heads: false });
  const brandedSv = sum(cerebro.keywords.filter((k) => !k.isAsin && isBrand(k.phrase)).map((k) => k.sv));
  return { brandedSv, ratio: brandedSv / svCore };
}
