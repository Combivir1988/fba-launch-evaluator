// spec 030 — ВОРОТА SC-012. Написаны ДО реализации.
//
// ОБЕ ПОЛОВИНЫ ПРОВЕРЯЮТСЯ ВМЕСТЕ, и это не формальность: факты технического задания
// ИЗМЕНИЛИСЬ и вердикт НЕ СДВИНУЛСЯ. Первая половина без второй означала бы, что работа
// не сделана; вторая без первой — что сделана не туда.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildTzPayload } from "../shared/tz-payload.js";
import { entryFixture } from "./helpers/entry-fixture.js";
import { compute } from "../shared/compute.js";
import { paramsOf } from "../server/job-params.js";

const CTX = {
  reviewsSummary: {
    products: 2,
    aspects: [
      { name: "Size", positivePct: 19, negativePct: 81, mentions: 48 },
      { name: "Material", positivePct: 28, negativePct: 72, mentions: 36 },
    ],
    claims: [{ text: "Размер меньше заявленного", support: 7 }],
    basis: { reviews: 162, ratings: [1, 2, 3, 4, 5] },
  },
};

const withResults = () => { const a = entryFixture(); a.results = compute(a); return a; };

test("ВОРОТА SC-012, половина 1: факты технического задания ИЗМЕНИЛИСЬ", () => {
  const a = withResults();
  const before = JSON.stringify(buildTzPayload(a));
  const after = JSON.stringify(buildTzPayload(a, CTX));
  assert.notEqual(before, after,
    "обобщение собранных отзывов не доехало до фактов технического задания (FR-028). " +
    "buildTzPayload обязан принимать вторым аргументом контекст — приём spec 022, где доля возвратов заходит в economics.js так же");
  assert.ok(after.includes("81") || after.includes("Size"),
    "в фактах обязано быть то, ради чего всё затевалось: «размер ругают в 81 % упоминаний» — готовое требование к товару");
});

test("ВОРОТА SC-012, половина 2: вердикт, Критерий 1 и Scorecard НЕ СДВИНУЛИСЬ", () => {
  const a = withResults();
  const before = JSON.stringify({
    v: a.results.verdict, c1: a.results.criterion1, sc: a.results.scorecard,
  });
  // построение фактов не имеет права ничего пересчитывать
  buildTzPayload(a, CTX);
  const after = JSON.stringify({
    v: a.results.verdict, c1: a.results.criterion1, sc: a.results.scorecard,
  });
  assert.equal(before, after, "построение фактов ТЗ изменило результаты расчёта — это нарушение SC-004 и FR-023");

  const fresh = compute(a);
  assert.equal(JSON.stringify(fresh.verdict), JSON.stringify(a.results.verdict),
    "пересчёт после построения фактов даёт другой вердикт — значит обобщение всё-таки попало в расчёт");
});

test("FR-028c: техническое задание пишется и БЕЗ собранных отзывов", () => {
  const a = withResults();
  const p = buildTzPayload(a);                      // контекста нет вовсе
  assert.ok(p && typeof p === "object", "задание обязано строиться как раньше");
  const s = JSON.stringify(p);
  assert.ok(!/collected/.test(s), "блок обобщения обязан отсутствовать целиком, а не приходить пустым");
  assert.ok(!/null|не передан/.test(s.slice(0, 4000)) || !/не передан/.test(s),
    "строк про внутренности приложения в задании быть не должно — прецедент 2026-10-30: «патентный скан не передан (null)»");
});

test("spec 027 НЕ ЛОМАЕТСЯ: ключ операции ТЗ сравнивает только модель — проверено, а не предположено", () => {
  const body = { model: "m1", analysisId: "a1", payload: { huge: "x".repeat(1000) } };
  const other = { model: "m1", analysisId: "a1", payload: { huge: "y".repeat(1000) } };
  assert.deepEqual(paramsOf("config_tz", body), paramsOf("config_tz", other),
    "пейлоад не входит в сравнение параметров ТЗ, поэтому добавление фактов обобщения не трогает ключ операции spec 027");
  const src = readFileSync(new URL("../server/job-params.js", import.meta.url), "utf8");
  assert.match(src, /config_tz:\s*\(b\)\s*=>\s*\(\{\s*model:\s*model\(b\)\s*\}\)/,
    "config_tz обязан сравнивать ТОЛЬКО модель; если набор расширили, spec 027 придётся перепроверять заново");
});

test("FR-028a: обобщение НЕ уходит в AI-вердикт", () => {
  const src = readFileSync(new URL("../shared/ai-payload.js", import.meta.url), "utf8");
  for (const w of ["reviewsSummary", "customersSay", "badShare", "negativePct"]) {
    assert.ok(!src.includes(w),
      `shared/ai-payload.js упоминает ${w}: решение владельца 2026-12-03 — обобщение идёт в ТЗ и НЕ идёт в AI-вердикт`);
  }
});
