// spec 032 — ВОРОТА SC-008 и объединение ниш нового формата Amazon (примеры G и H контракта).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mergePoe, upsertPoePart, mergedPoeNotes, FORMAT_MISMATCH_TEXT } from "../shared/merge-poe.js";
import { parsePoeV2 } from "../shared/parse-poe-v2.js";
import { parsePoe } from "../shared/parse-poe.js";
import { rawV2, rawV2With } from "./helpers/fixture-analysis-v2.js";
import { readJson, POE } from "./helpers.js";
import { newAnalysis } from "../shared/analysis.js";
import { compute } from "../shared/compute.js";
import { yearlyNamed } from "./helpers/yearly-named.js";

const a = parsePoeV2(rawV2());
const old = parsePoe(readJson(POE));
/** Вторая ниша: другой идентификатор, половина товаров и запросов — свои, половина — общие с первой. */
const second = () => parsePoeV2(rawV2With((o, ops) => {
  const pi = ops.getPurchaseIntent.data.purchaseIntent; pi.id = "ffffffffffffffffffffffffffffffff"; pi.title = "bath rug";
  pi.purchaseIntentSearchTerms.forEach((t, i) => { if (i % 2) t.keywords = "other " + t.keywords; });
  ops.GetPurchaseIntentAsinMetrics.data.purchaseIntentAsinMetrics.forEach((x, i) => { if (i % 2) x.asin = "Z" + x.asin.slice(1); });
}));

test("ВОРОТА SC-008 (пример G): файл другого формата в анализ не добавляется, состав не меняется", () => {
  const before = [old];
  const r = upsertPoePart(before, a);
  assert.equal(r.action, "rejected"); assert.equal(r.reason, "format_mismatch");
  assert.deepEqual(r.parts, before, "состав прежний"); assert.equal(r.parts.length, 1);
  assert.match(r.message, /отдельный анализ/);
  // и в обратную сторону
  const r2 = upsertPoePart([a], old);
  assert.equal(r2.action, "rejected"); assert.equal(r2.parts.length, 1); assert.equal(r2.parts[0], a);
});

test("ВОРОТА SC-008: объединение частей разных форматов невозможно и мимо upsertPoePart — ядро отказывает само", () => {
  assert.throws(() => mergePoe([old, a]), (e) => e.message === FORMAT_MISMATCH_TEXT);
});

test("одна ниша нового формата возвращается как есть; та же ниша с новой датой — обновление, а не дубль", () => {
  assert.equal(mergePoe([a]), a);
  const later = parsePoeV2(rawV2With((o) => { o.meta.capturedAt = "2027-01-15T10:00:00.000Z"; }));
  const r = upsertPoePart([a], later);
  assert.equal(r.action, "updated"); assert.equal(r.parts.length, 1); assert.equal(r.parts[0], later);
  assert.equal(upsertPoePart([a], second()).action, "added");
});

test("пример H: две ниши нового формата объединяются на полях своего периода", () => {
  const b = second(); const m = mergePoe([a, b]);
  assert.equal(m.format, 2); assert.equal(m.merged.count, 2); assert.equal(m.merged.step, "month");
  assert.equal(m.meta.nicheTitle, "bubble mat + bath rug");
  // товары без дублей: 200 + 100 своих у второй
  assert.equal(m.asinMetrics.length, 300); assert.equal(m.merged.overlapAsins, 100);
  assert.equal(new Set(m.asinMetrics.map((x) => x.asin)).size, 300);
  // доли за 180 дней пересчитаны от суммы кликов обеих ниш и снова дают 100 %
  assert.ok(Math.abs(m.asinMetrics.reduce((s, x) => s + x.clickShareT180, 0) - 1) < 1e-6);
  assert.ok(Math.abs(m.asinMetrics.reduce((s, x) => s + x.clickShareT30, 0) - 1) < 1e-6);
  // общий запрос учтён один раз: 21 + 10 своих у второй; объём за 30 дней меньше суммы двух ниш
  assert.equal(m.searchTermMetrics.length, 31); assert.equal(m.merged.overlapTerms, 11);
  assert.ok(m.nicheSummary.searchVolumeT30 < 1586 * 2 && m.nicheSummary.searchVolumeT30 > 1586);
  // тренды — по общим месяцам, объём сложен
  assert.equal(m.trends.length, 25); assert.equal(m.merged.trendsFrom, "common");
  assert.equal(m.trends.at(-1).sv, 1582 * 2);
  // годовой объём — по объединённому ряду, уменьшен в той же доле, что и объём за 30 дней
  const dedup = m.nicheSummary.searchVolumeT30 / (1586 * 2);
  assert.ok(Math.abs(m.nicheSummary.searchVolume12m - 20275 * 2 * dedup) < 1e-6);
  assert.ok(Math.abs(m.nicheSummary.monthlyFactor - 1.0653) < 1e-4, "коэффициент приведения у одинаковых по сезонности ниш прежний");
  assert.deepEqual(Object.keys(m).filter((k) => /T360/i.test(k)), []);
  assert.ok(mergedPoeNotes(m).some((n) => n.id === "mergedTrends" && /Месячные тренды/.test(n.text)));
});

test("расчёт по объединённому рынку нового формата идёт, и годовых имён в результате нет", () => {
  const an = newAnalysis({ id: "m", niche: "merged", coreKeyword: "bubble mat" });
  const parts = [a, second()];
  an.aggregates = { poe: mergePoe(parts), poeParts: parts }; an.sources = { poe: { fileName: "x" } };
  Object.assign(an.inputs, { price: 24.99, cogs: 4.37, shippingPerUnit: 1.13, fbaFee: 5.41, cpc: 1.27, budget: 18750 });
  const R = compute(an);
  assert.deepEqual(yearlyNamed(R), []);
  assert.equal(R.poeInfo.format, 2); assert.equal(R.criterion1.items["1g"].extra.step, "month");
});

test("часть, отсутствующая хотя бы в одной нише, отсутствует и в объединённом рынке", () => {
  const noProducts = parsePoeV2(rawV2With((o, ops) => { delete ops.GetPurchaseIntentAsinMetrics; ops.getPurchaseIntent.data.purchaseIntent.id = "e".repeat(32); }));
  assert.equal(mergePoe([a, noProducts]).parts.products, "missing");
});

test("объединение ниш прежнего формата не затронуто", () => {
  const o2 = structuredClone(old); o2.meta.nicheId = "other"; o2.meta.nicheTitle = "other niche";
  const m = mergePoe([old, o2]);
  assert.equal(m.format, undefined); assert.ok("searchVolumeT360" in m.nicheSummary); assert.equal(m.merged.step, undefined);
});
