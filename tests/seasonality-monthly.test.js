// spec 032 — ВОРОТА SC-007: сезонность на МЕСЯЧНОМ ряду нового формата Amazon.
//
// Параметры выбраны замером на 60 живых недельных рядах, свёрнутых в месяцы (research.md, D6):
// окно 12 точек, слабая точка ниже 70 % медианы, просадка с ОДНОЙ точки, статус в месяцах —
// не больше одного слабого месяца OK, три и больше НЕ OK. Недельное правило к месячному ряду
// не применяется: «не короче двух точек подряд» на месяцах смягчало статус у 8 ниш из 60.
import { test } from "node:test";
import assert from "node:assert/strict";
import { seasonality, seasonalityMonthly } from "../shared/seasonality.js";
import { DEFAULT_THRESHOLDS } from "../shared/thresholds.js";
import { fixtureAnalysisV2, rawV2With } from "./helpers/fixture-analysis-v2.js";
import { fixtureAnalysis } from "./helpers/fixture-analysis.js";

/** Двенадцать месячных точек: ровный спрос 1000, слабые месяцы — по номерам (1…12). */
const year = (weak = [], level = 400) => Array.from({ length: 12 }, (_, i) => ({ date: `2026-${String(i + 1).padStart(2, "0")}-28`, sv: weak.includes(i + 1) ? level : 1000 }));
/** Статус 1g для ряда: файл образца с подменённым рядом месячных точек. */
const status1g = (pts) => fixtureAnalysisV2({ raw: rawV2With((o, ops) => { ops.getPurchaseIntentTrendsMetrics.data.purchaseIntentTrendsMetrics.t30.dataPoints = pts.map((p) => ({ datasetDate: p.date, searchVolume: p.sv })); }) }).results.criterion1.items["1g"];

test("ВОРОТА SC-007 (пример K): один слабый месяц — OK, два — погранично, три — НЕ OK", () => {
  assert.equal(status1g(year([])).status, "ok");
  assert.equal(status1g(year([2])).status, "ok", "один слабый месяц из двенадцати сезоном не считается");
  assert.equal(status1g(year([2, 3])).status, "warn");
  assert.equal(status1g(year([2, 7])).status, "warn", "два слабых месяца порознь — тоже два: считается сумма");
  assert.equal(status1g(year([1, 2, 3])).status, "fail");
  assert.equal(status1g(year([1, 6, 11])).status, "fail");
});

test("ВОРОТА SC-007: одна слабая месячная точка — уже просадка (недельное «не короче двух подряд» сюда не переносится)", () => {
  const s = seasonalityMonthly(year([5]));
  assert.equal(s.downMonths, 1); assert.equal(s.dips, 1); assert.equal(s.longest, 1); assert.equal(s.step, "month");
  assert.equal(s.monthsLabel, "май");
  // то же самое недельным правилом дало бы ноль — в этом и разница
  assert.equal(seasonality(year([5]), { lowOf: 0.7, minRun: 2, minWeeks: 8 }).downWeeks, 0);
});

test("граница принадлежит норме: месяц ровно на 70 % медианы слабым не считается", () => {
  assert.equal(seasonalityMonthly(year([4], 700)).downMonths, 0);
  assert.equal(seasonalityMonthly(year([4], 699)).downMonths, 1);
});

test("пример D: одиннадцать месячных точек — «нет данных», а не суждение по короткому ряду", () => {
  const it = status1g(year([]).slice(1));
  assert.equal(it.status, "na"); assert.match(it.note, /месячных точек 11, нужно 12/);
  assert.equal(seasonalityMonthly(year([]).slice(1)).reason, "short_history");
});

test("окно — двенадцать ПОСЛЕДНИХ точек: слабый месяц двухлетней давности в счёт не идёт", () => {
  const old = Array.from({ length: 12 }, (_, i) => ({ date: `2025-${String(i + 1).padStart(2, "0")}-28`, sv: i < 4 ? 100 : 1000 }));
  assert.equal(seasonalityMonthly([...old, ...year([])]).downMonths, 0);
});

test("образец нового формата: один слабый месяц из двенадцати (февраль) → OK, длительность названа в месяцах", () => {
  const it = fixtureAnalysisV2().results.criterion1.items["1g"];
  assert.equal(it.status, "ok"); assert.equal(it.extra.step, "month"); assert.equal(it.extra.downMonths, 1);
  assert.equal(it.extra.monthsLabel, "февраль");
  assert.match(it.note, /1 месяц из 12 ниже обычного спроса/); assert.doesNotMatch(it.note, /нед\./);
  assert.match(it.threshold, /слабых месяцев из 12/);
});

test("ручной ввод доли в месячном режиме судится по порогам долей", () => {
  const a = fixtureAnalysisV2({ inputs: { manualOverrides: { "1g": { value: 0.3 } } } });
  assert.equal(a.results.criterion1.items["1g"].status, "fail");
});

test("файл прежнего формата: недельное правило и результат прежние", () => {
  const it = fixtureAnalysis().results.criterion1.items["1g"];
  assert.notEqual(it.extra?.step, "month"); assert.match(it.threshold, /% года OK/);
  assert.equal(DEFAULT_THRESHOLDS.criterion1.seasonMinRun, 2); assert.equal(DEFAULT_THRESHOLDS.criterion1.seasonDownOk, 0.08);
});

test("в «пограничных значениях» месячная сезонность не показывается: целое число месяцев «почти» не бывает", () => {
  const ids = (fixtureAnalysisV2({ raw: rawV2With((o, ops) => { ops.getPurchaseIntentTrendsMetrics.data.purchaseIntentTrendsMetrics.t30.dataPoints = year([2]).map((p) => ({ datasetDate: p.date, searchVolume: p.sv })); }) }).results.borderline?.items || []).map((x) => x.id);
  assert.equal(ids.includes("1g"), false); assert.equal(ids.includes("1g-high"), false);
});
