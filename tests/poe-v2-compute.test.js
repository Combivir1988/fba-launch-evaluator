// spec 032 — ВОРОТА SC-003b и расчёт по файлу нового формата Amazon.
//
// Главный риск работы — подстановка периода: число за 30 или 180 дней под именем годового. Объект нового
// формата годовых полей не имеет, но результат расчёта, данные для AI и для ТЗ собираются отдельно, и
// ключ с «T360» мог бы появиться уже там. Поэтому проверяется ВЕСЬ результат обходом, а не выборочно.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fixtureAnalysisV2, rawV2With } from "./helpers/fixture-analysis-v2.js";
import { fixtureAnalysis } from "./helpers/fixture-analysis.js";
import { buildAiPayload } from "../shared/ai-payload.js";
import { buildTzPayload } from "../shared/tz-payload.js";

/** Все скалярные значения под ключами, в имени которых есть «T360». */
export function yearlyNamed(obj) {
  const hits = [];
  const walk = (o, path) => {
    if (Array.isArray(o)) o.forEach((x, i) => walk(x, `${path}[${i}]`));
    else if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) {
      if (/T360/i.test(k) && v !== null && v !== undefined && typeof v !== "object") hits.push(`${path}.${k}=${v}`);
      walk(v, `${path}.${k}`);
    }
  };
  walk(obj, "");
  return hits;
}
const notFinite = (obj) => { const hits = []; const walk = (o, p) => { if (typeof o === "number" && !Number.isFinite(o)) hits.push(p); else if (Array.isArray(o)) o.forEach((x, i) => walk(x, `${p}[${i}]`)); else if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) walk(v, `${p}.${k}`); }; walk(obj, ""); return hits; };

for (const withHelium of [false, true]) {
  const label = withHelium ? "с выгрузками Xray и Cerebro" : "только файл Amazon";
  test(`ВОРОТА SC-003b (${label}): в результате расчёта, данных для AI и для ТЗ нет ни одного числа под годовым именем`, () => {
    const a = fixtureAnalysisV2({ withHelium });
    assert.deepEqual(yearlyNamed(a.results), [], "результат расчёта");
    assert.deepEqual(yearlyNamed(buildAiPayload(a)), [], "данные для AI");
    assert.deepEqual(yearlyNamed(buildTzPayload(a)), [], "данные для ТЗ");
    assert.deepEqual(notFinite(a.results), [], "ни одного NaN: отсутствующее поле не должно протечь в арифметику");
  });
}

test("сторож обхода сам работает: на файле прежнего формата годовые имена в результате ЕСТЬ", () => {
  assert.ok(yearlyNamed(fixtureAnalysis().results).length > 0, "иначе проверка выше ничего бы не доказывала");
});

test("расчёт по образцу нового формата: что считается, а что названо отсутствующим", () => {
  const R = fixtureAnalysisV2().results, c = R.criterion1.items;
  assert.deepEqual(R.poeInfo.periods, { share: "T180", shareRecent: "T90", term: "T30", annualSv: "12m", trendStep: "month" });
  assert.equal(R.poeInfo.format, 2); assert.deepEqual(R.poeInfo.missing, []);
  // конкуренция — по товарам, за 180 дней
  assert.equal(R.competition.source, "poe");
  assert.ok(Math.abs(R.competition.top5Share - 0.4824) < 1e-4, "доля топ-5 марок посчитана по товарам за 180 дней: " + R.competition.top5Share);
  assert.equal(R.competition.topBrand, "OLANLY");
  // объём — средний месяц, выведенный
  assert.equal(R.traffic.source, "poe");
  assert.equal(Math.round(R.traffic.svCore), 753, "главный запрос: 707 за 30 дней → 753 в средний месяц");
  assert.match(c["1c"].note, /выведено/);
  // рост — двенадцать месяцев против двенадцати, под своим именем
  assert.ok(Math.abs(R.traffic.poeConcentration.svGrowth12m - 0.1252) < 1e-4);
  assert.equal("svGrowthT360" in R.traffic.poeConcentration, false);
  // чего нет — того нет
  assert.strictEqual(R.traffic.poeConcentration.returnRate, null);
  assert.strictEqual(R.economics.returnRate ?? null, null, "доля возвратов неизвестна, а не ноль");
  assert.equal(c["1a"].status, "na", "оценки выручки по Amazon нет; без Xray подпункт — «нет данных»");
  assert.equal(c["1h"].status, "na"); assert.match(c["1h"].note, /не сообщает число успешных запусков/);
  // структура рынка — из месячных точек
  assert.equal(R.marketStructure.concentrationDirection.now, 0.435088);
  assert.equal(R.marketStructure.concentrationDirection.yearAgo, 0.37535);
});

test("пример D: меньше двенадцати месячных точек — объём запросов «нет данных», а не ноль и не красный статус", () => {
  const a = fixtureAnalysisV2({ raw: rawV2With((o, ops) => { const t = ops.getPurchaseIntentTrendsMetrics.data.purchaseIntentTrendsMetrics.t30; t.dataPoints = t.dataPoints.slice(-11); }) });
  const R = a.results;
  assert.strictEqual(R.traffic.svCore, null); assert.strictEqual(R.traffic.adjSv, null);
  assert.equal(R.criterion1.items["1c"].status, "na", "ноль дал бы подпункту красный статус вместо «нет данных»");
  assert.ok(R.traffic.cluster.every((k) => k.sv === null));
  assert.deepEqual(yearlyNamed(R), []);
});

test("данные для AI по новому формату: периоды названы, отсутствие названо отсутствием", () => {
  const p = buildAiPayload(fixtureAnalysisV2());
  assert.equal(p.poe.periods.term, "T30"); assert.match(p.poe.absent, /не нули/);
  assert.equal(p.poe.terms[0].svT30, 707); assert.equal(p.poe.terms[0].period, "T30");
  assert.equal(p.poe.launchPotential.brandCount.yoy, 93);
  // прежний формат — прежние ключи
  const old = buildAiPayload(fixtureAnalysis());
  assert.ok("svT360" in old.poe.terms[0]); assert.equal("periods" in old.poe, false); assert.equal("absent" in old.poe, false);
});
