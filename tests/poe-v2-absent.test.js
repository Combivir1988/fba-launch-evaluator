// spec 032 — ВОРОТА SC-004: чего в новом формате нет, то отсутствует, а не равно нулю.
// Ноль вместо «не знаем» дал бы экономику без возвратов и рынок без продаж — правдоподобно и неверно
// (прецедент spec 020 D3). Ворота обязаны падать при подстановке `?? 0` в слое доступа.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePoeV2 } from "../shared/parse-poe-v2.js";
import { parsePoe, poeRevenueProxy } from "../shared/parse-poe.js";
import * as V from "../shared/poe-view.js";
import { readJson, POE } from "./helpers.js";

const raw = readJson("POE2_bubble_mat_2026-12-23.json");
const p2 = parsePoeV2(raw);
const short = (() => { const o = JSON.parse(JSON.stringify(raw)); const t = o.data.purchaseIntentOps.getPurchaseIntentTrendsMetrics.data.purchaseIntentTrendsMetrics.t30; t.dataPoints = t.dataPoints.slice(-11); return parsePoeV2(o); })();

test("ВОРОТА SC-004: доля возвратов, проданные единицы и квартальный рост в новом формате — null, строго не ноль", () => {
  assert.strictEqual(V.returnRate(p2), null);
  assert.strictEqual(V.unitsRange(p2), null);
  assert.strictEqual(V.recentSvGrowth(p2), null);
  assert.strictEqual(poeRevenueProxy(p2), null, "оценка выручки по Amazon для нового формата не строится");
});

test("ВОРОТА SC-004: без годового объёма месячный объём запроса отсутствует, а не равен сырому числу за 30 дней", () => {
  const t = short.searchTermMetrics[0];
  assert.strictEqual(V.termMonthlySv(t, short), null);
  assert.notStrictEqual(V.termMonthlySv(t, short), t.svT30);
  assert.strictEqual(V.annualSv(short), null);
  assert.strictEqual(V.annualSvGrowth(short), null);
});

test("приведение к среднему месяцу: главный запрос 707 → 753, значение помечено как выведенное", () => {
  const t = p2.searchTermMetrics[0];
  assert.equal(Math.round(V.termMonthlySv(t, p2)), 753);
  assert.equal(V.monthlySvDerived(p2), true);
  assert.equal(V.annualSv(p2), 20275);
  assert.equal(V.termYoy(t), null, "рост за 30 дней годовым ростом запроса не считается");
});

test("И-6: «квартал назад» и «год назад» берутся из точки ровно на 3 и 12 месяцев раньше; нет точки — null", () => {
  const b = V.trendStat(p2, "brandCount");
  assert.deepEqual(b, { current: 111, qoq: 137, yoy: 93, derived: true });
  const top5 = V.trendStat(p2, "top5Brands");
  assert.equal(top5.current, 0.435088); assert.equal(top5.yoy, 0.37535);
  assert.strictEqual(V.trendStat(short, "brandCount").yoy, null, "ряд короче года — значения «год назад» нет");
  assert.strictEqual(V.trendStat(p2, "successfulLaunches"), undefined, "успешных запусков в новом формате нет вовсе");
  assert.strictEqual(V.readyStat(p2, "top5Brands"), undefined, "готовых показателей у нового формата нет — работает запасная ветка расчёта");
});

test("периоды названы: новый формат — 180 / 90 / 30 дней и месячный ряд, прежний — 360 дней и недели", () => {
  assert.deepEqual(V.periodsOf(p2), { share: "T180", shareRecent: "T90", term: "T30", annualSv: "12m", trendStep: "month" });
  const p1 = parsePoe(readJson(POE));
  assert.equal(V.periodsOf(p1).share, "T360"); assert.equal(V.trendStep(p1), "week");
  assert.equal(V.periodLabel("T180"), "за 180 дн."); assert.equal(V.periodLabel("12m"), "сумма 12 месяцев");
});
