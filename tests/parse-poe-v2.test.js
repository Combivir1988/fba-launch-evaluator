// spec 032 — ворота SC-002 и инварианты контракта contracts/poe-v2.md.
// Контрольные значения сняты с НАСТОЯЩЕГО файла Amazon (ниша «bubble mat», 2026-12-23) и записаны
// в research.md: расхождение с ними — повод остановиться, а не поправить ожидание.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePoeV2, isPoeV2Json } from "../shared/parse-poe-v2.js";
import { parsePoe, isPoeJson } from "../shared/parse-poe.js";
import { parseAnyPoe, isAnyPoeJson } from "../shared/poe-any.js";
import { readJson, POE } from "./helpers.js";

export const POE2 = "POE2_bubble_mat_2026-12-23.json";
const raw = readJson(POE2);
const clone = (o) => JSON.parse(JSON.stringify(o));
const near = (a, b, eps = 1e-4) => Math.abs(a - b) <= eps;
/** Файл с изменённым рядом месячных точек. */
const withPoints = (fn) => { const o = clone(raw); const t = o.data.purchaseIntentOps.getPurchaseIntentTrendsMetrics.data.purchaseIntentTrendsMetrics.t30; t.dataPoints = fn(t.dataPoints); return o; };

test("ВОРОТА SC-002: контрольные значения образца нового формата", () => {
  assert.equal(isPoeV2Json(raw), true);
  assert.equal(isPoeJson(raw), false, "прежний разборщик новый файл не узнаёт — иначе он разобрал бы его как пустую нишу");
  const p = parsePoeV2(raw);
  assert.equal(p.format, 2);
  assert.equal(p.meta.nicheTitle, "bubble mat");
  assert.equal(p.meta.nicheId, "3f744a39ed7abd511d13e2d5ed0438ae");
  assert.equal(p.asinMetrics.length, 200);
  assert.equal(new Set(p.asinMetrics.map((a) => a.brand)).size, 115);
  assert.equal(p.searchTermMetrics.length, 21);
  assert.equal(p.nicheSummary.searchVolumeT30, 1586);
  assert.equal(p.searchTermMetrics.reduce((s, t) => s + t.svT30, 0), 1586, "сумма по запросам равна метрике ниши");
  assert.equal(p.trends.length, 25);
  assert.equal(p.trends[0].date, "2024-11-30"); assert.equal(p.trends.at(-1).date, "2026-11-30");
  assert.equal(p.nicheSummary.searchVolume12m, 20275, "годовой объём — сумма двенадцати месячных точек");
  assert.ok(near(p.nicheSummary.searchVolumeGrowth12m, 0.1252), String(p.nicheSummary.searchVolumeGrowth12m));
  assert.ok(near(p.nicheSummary.monthlyFactor, 1.0653), String(p.nicheSummary.monthlyFactor));
  assert.notEqual(p.nicheSummary.searchVolume12m, 1586 * 12, "«30 дней × 12» — выдуманный год");
  assert.equal(p.pdr.negative.length, 10); assert.equal(p.pdr.positive.length, 10); assert.equal(p.pdr.returns.length, 10);
  assert.equal(p.pdr.returns[0].topic, "Size-Overall"); assert.ok(near(p.pdr.returns[0].pct, 33.9647, 1e-3));
  assert.equal(p.asinMetrics.filter((a) => a.rating === null).length, 2, "товар без рейтинга остаётся в списке");
  assert.equal(p.asinMetrics.filter((a) => a.category === "").length, 2);
  assert.equal(p.asinMetrics.filter((a) => a.bsr === null).length, 1);
  assert.deepEqual(p.parts, { metrics: "present", products: "present", trends: "present", reviews: "present" });
  assert.equal(p.searchTermMetrics[0].term, "bubble mat"); assert.equal(p.searchTermMetrics[0].svT30, 707);
  assert.equal(p.nicheSummary.avgPrice, 37.78, "средняя цена — последней месячной точки");
});

test("И-1: в объекте нового формата нет ни одного ключа с T360", () => {
  const keys = new Set(); const walk = (o) => { if (Array.isArray(o)) o.forEach(walk); else if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) { keys.add(k); walk(v); } };
  walk(parsePoeV2(raw));
  assert.deepEqual([...keys].filter((k) => /T360/i.test(k)), []);
});

test("И-3: доли кликов дают 100 % в каждом из трёх периодов", () => {
  const p = parsePoeV2(raw);
  for (const k of ["clickShareT30", "clickShareT90", "clickShareT180"]) assert.ok(near(p.asinMetrics.reduce((s, a) => s + a[k], 0), 1, 1e-4), k);
  assert.equal(p.asinMetrics.reduce((s, a) => s + a.clickCountT30, 0), p.nicheSummary.clickCountT30);
  assert.ok(p.asinMetrics[0].clickShareT180 >= p.asinMetrics[1].clickShareT180, "сортировка по длинному периоду");
});

test("И-4, И-5 (пример D): одиннадцать точек — годового объёма и коэффициента НЕТ, частичной суммы не бывает", () => {
  const p = parsePoeV2(withPoints((pts) => pts.slice(-11)));
  assert.equal(p.nicheSummary.searchVolume12m, null);
  assert.equal(p.nicheSummary.monthlyFactor, null);
  assert.equal(p.nicheSummary.searchVolumeGrowth12m, null);
});

test("пример E: пропуск месяца среди последних двенадцати — годового объёма нет", () => {
  const p = parsePoeV2(withPoints((pts) => pts.filter((_, i) => i !== pts.length - 5)));
  assert.equal(p.nicheSummary.searchVolume12m, null, "двенадцать точек с дырой — это не год");
});

test("пример F: от 12 до 23 точек — годовой объём есть, годового роста нет", () => {
  const p = parsePoeV2(withPoints((pts) => pts.slice(-15)));
  assert.equal(p.nicheSummary.searchVolume12m, 20275);
  assert.equal(p.nicheSummary.searchVolumeGrowth12m, null);
});

test("точка без объёма поиска среди последних двенадцати — годового объёма нет, а не сумма одиннадцати", () => {
  const p = parsePoeV2(withPoints((pts) => pts.map((x, i) => (i === pts.length - 3 ? { ...x, searchVolume: null } : x))));
  assert.equal(p.nicheSummary.searchVolume12m, null);
});

test("одна операция дважды («имя» и «имя#2»): берётся ответ с большим числом строк", () => {
  const o = clone(raw); const ops = o.data.purchaseIntentOps;
  ops["getPurchaseIntentTrendsMetrics#2"] = clone(ops.getPurchaseIntentTrendsMetrics);
  ops.getPurchaseIntentTrendsMetrics.data.purchaseIntentTrendsMetrics.t30.dataPoints = ops.getPurchaseIntentTrendsMetrics.data.purchaseIntentTrendsMetrics.t30.dataPoints.slice(-3);
  assert.equal(parsePoeV2(o).trends.length, 25, "взят полный ряд из «#2», а не обрезанный");
});

test("незнакомая операция и незнакомые поля разбор не ломают и в объект не попадают", () => {
  const o = clone(raw); o.data.purchaseIntentOps.getPurchaseIntentSomethingNew = { data: { x: [1, 2, 3] } };
  o.data.purchaseIntentOps.getPurchaseIntent.data.purchaseIntent.brandNewField = 42;
  const p = parsePoeV2(o);
  assert.equal(p.asinMetrics.length, 200);
  assert.ok(!JSON.stringify(p).includes("brandNewField"));
  assert.ok(!JSON.stringify(p).includes("annualizedEntitlement"), "поле с неустановленным смыслом не переносится (FR-014)");
});

test("И-7: общий вход — прежний файл разбирается ровно как прежним разборщиком", () => {
  const old = readJson(POE);
  assert.equal(isAnyPoeJson(old), true); assert.equal(isAnyPoeJson(raw), true); assert.equal(isAnyPoeJson({ data: {} }), false);
  assert.equal(JSON.stringify(parseAnyPoe(old)), JSON.stringify(parsePoe(old)));
  assert.equal(parseAnyPoe(raw).format, 2);
  assert.equal(parseAnyPoe(old).format, undefined, "у объекта прежнего формата поля format нет — сохранённые анализы читаются как есть");
});
