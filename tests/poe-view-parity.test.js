// spec 032 — ВОРОТА И-8: для файла ПРЕЖНЕГО формата слой доступа возвращает ровно то же значение,
// что читалось из поля напрямую, включая null и undefined. На этом держится условие «старые анализы
// не сдвинулись ни на цифру»: расчёт переведён на слой доступа, и слой обязан быть прозрачным.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePoe } from "../shared/parse-poe.js";
import * as V from "../shared/poe-view.js";
import { readJson, POE } from "./helpers.js";

const p = parsePoe(readJson(POE));

test("ВОРОТА И-8: товары — доля и клики равны прямому чтению по каждой строке", () => {
  assert.ok(p.asinMetrics.length > 0);
  for (const a of p.asinMetrics) {
    assert.strictEqual(V.shareLong(a), a.clickShareT360);
    assert.strictEqual(V.shareRecent(a), a.clickShareT90);
    assert.strictEqual(V.clicksLong(a), a.clickCountT360);
    assert.strictEqual(V.clicksTermPeriod(a), a.clickCountT360);
    assert.strictEqual(V.shareLongKey(a), "clickShareT360");
  }
  const holes = { asin: "X", clickShareT360: null, clickShareT90: undefined, clickCountT360: null };
  assert.strictEqual(V.shareLong(holes), null); assert.strictEqual(V.shareRecent(holes), undefined); assert.strictEqual(V.clicksLong(holes), null);
});

test("ВОРОТА И-8: запросы — объём, доля, конверсия, рост и месячный объём равны прежним выражениям", () => {
  for (const t of p.searchTermMetrics) {
    assert.strictEqual(V.termSv(t), t.svT360);
    assert.strictEqual(V.termShare(t), t.clickShareT360);
    assert.strictEqual(V.termConv(t), t.convT360);
    assert.strictEqual(V.termYoy(t), t.growthT360Yoy);
    assert.strictEqual(V.termTopClicked(t), t.topClicked);
    assert.strictEqual(V.termMonthlySv(t, p) ?? 0, (t.svT360 ?? 0) / 12);
  }
  assert.strictEqual(V.termMonthlySv({ term: "x", svT360: null }, p), null);
});

test("ВОРОТА И-8: показатели ниши и готовые показатели — те же объекты и значения", () => {
  const s = p.nicheSummary, lp = p.launchPotential;
  assert.strictEqual(V.annualSv(p), s.searchVolumeT360);
  assert.strictEqual(V.annualSvGrowth(p), s.searchVolumeGrowthT360);
  assert.strictEqual(V.recentSvGrowth(p), s.searchVolumeGrowthT90);
  assert.strictEqual(V.returnRate(p), s.returnRateT360);
  assert.deepEqual(V.unitsRange(p), { min: s.minUnitsT360, max: s.maxUnitsT360 });
  assert.strictEqual(V.readyStat(p, "top5Brands"), lp.top5BrandsClickShareT360);
  assert.strictEqual(V.readyStat(p, "top20Brands"), lp.top20BrandsClickShareT360);
  assert.strictEqual(V.readyStat(p, "avgReviewCount"), lp.avgReviewCount);
  assert.strictEqual(V.readyStat(p, "brandCount"), lp.brandCountT360 || lp.brandCount);
  assert.strictEqual(V.readyStat(p, "newProducts"), lp.newProductsLaunchedT360);
  assert.strictEqual(V.readyStat(p, "successfulLaunches"), lp.successfulLaunchesT360);
  assert.strictEqual(V.trendStat(p, "top5Brands"), lp.top5BrandsClickShareT360, "для прежнего формата — готовый показатель из файла, ничего не выводится");
  assert.strictEqual(V.readyStat({ nicheSummary: {} }, "top5Brands"), undefined);
  assert.strictEqual(V.formatOf(p), 1); assert.deepEqual(V.missingParts(p), []);
});
