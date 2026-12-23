// spec 032 — ВОРОТА SC-006 (уровень ядра): «части нет в файле» и «часть есть, но пуста» — разные состояния.
// Список товаров Amazon грузит на отдельной вкладке страницы; файл без него принять можно, но расчёт
// не имеет права выдать по нему «конкурентов нет».
import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePoeV2 } from "../shared/parse-poe-v2.js";
import { missingParts } from "../shared/poe-view.js";
import { fixtureAnalysisV2, rawV2With } from "./helpers/fixture-analysis-v2.js";

const noProducts = () => rawV2With((o, ops) => { delete ops.GetPurchaseIntentAsinMetrics; });
const emptyProducts = () => rawV2With((o, ops) => { ops.GetPurchaseIntentAsinMetrics.data.purchaseIntentAsinMetrics = []; });

test("ВОРОТА SC-006 (пример B): операции со списком товаров в файле нет — часть «отсутствует»", () => {
  const p = parsePoeV2(noProducts());
  assert.equal(p.parts.products, "missing"); assert.deepEqual(missingParts(p), ["products"]);
  assert.equal(p.asinMetrics.length, 0);
  const R = fixtureAnalysisV2({ raw: noProducts() }).results;
  assert.deepEqual(R.poeInfo.missing, ["products"]);
  assert.equal(R.poeInfo.parts.products, "missing");
});

test("ВОРОТА SC-006 (пример C): список товаров в файле есть, но пуст — это «пусто», а не «отсутствует»", () => {
  const p = parsePoeV2(emptyProducts());
  assert.equal(p.parts.products, "empty"); assert.deepEqual(missingParts(p), []);
  assert.deepEqual(fixtureAnalysisV2({ raw: emptyProducts() }).results.poeInfo.missing, []);
});

test("то же для трендов, отзывов и метрик", () => {
  const p = parsePoeV2(rawV2With((o, ops) => { delete ops.getPurchaseIntentTrendsMetrics; delete ops.GetPurchaseIntentCustomerReviewInsights; }));
  assert.deepEqual(missingParts(p).sort(), ["reviews", "trends"]);
  assert.equal(p.nicheSummary.searchVolume12m, null); assert.equal(p.nicheSummary.avgPrice, null);
  const q = parsePoeV2(rawV2With((o, ops) => { delete ops.getPurchaseIntent; }));
  assert.deepEqual(missingParts(q), ["metrics"]); assert.equal(q.searchTermMetrics.length, 0);
  assert.equal(q.meta.nicheTitle, "bubble mat", "название берётся из шапки файла, если метрик нет");
  const e = parsePoeV2(rawV2With((o, ops) => { ops.getPurchaseIntentTrendsMetrics.data.purchaseIntentTrendsMetrics.t30.dataPoints = []; }));
  assert.equal(e.parts.trends, "empty");
});

test("расчёт по неполному файлу не падает ни при одной отсутствующей части", () => {
  for (const drop of ["GetPurchaseIntentAsinMetrics", "getPurchaseIntentTrendsMetrics", "GetPurchaseIntentCustomerReviewInsights", "getPurchaseIntent"]) {
    const R = fixtureAnalysisV2({ raw: rawV2With((o, ops) => { delete ops[drop]; }) }).results;
    assert.ok(R.verdict, drop); assert.equal(R.poeInfo.missing.length, 1, drop);
  }
});
