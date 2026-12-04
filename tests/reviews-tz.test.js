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

// FR-028a ОТМЕНЁН ВЛАДЕЛЬЦЕМ 2026-12-04, И ЭТО ЗАПИСАНО, А НЕ СТЁРТО МОЛЧА.
//
// 2026-12-03 решение было: обобщение идёт в ТЗ производителю и НЕ идёт в AI-вердикт (вариант A).
// 2026-12-04 владелец прочитал «Гипотезы дифференциации» и спросил: «цей аналіз враховує зібрані
// ревью? здається, що ні». Не учитывал — ровно по тому решению. Гипотезы строились на темах POE:
// около двадцати однословных ярлыков по всей нише с обрывками цитат по семнадцать знаков.
// Поэтому они и выходили общими.
//
// Прежний тест держал ОТСУТСТВИЕ фактов. Теперь он держит их ПРИСУТСТВИЕ — и ту половину прежнего
// правила, которая осталась в силе: связный текст источника (CustomersSay) и сами тексты отзывов
// в вердикт по-прежнему НЕ едут (D10), сверить их нечем.
test("собранные отзывы УЧИТЫВАЮТСЯ в AI-вердикте (отмена FR-028a, решение владельца 2026-12-04)", () => {
  const src = readFileSync(new URL("../shared/ai-payload.js", import.meta.url), "utf8");
  assert.match(src, /buildAiPayload\(analysis, ctx = null\)/,
    "пейлоад вердикта обязан принимать контекст: собранные отзывы живут в своей базе, а не в анализе");
  assert.match(src, /ctx\?\.reviewsSummary/, "факты собранных отзывов обязаны попадать в пейлоад");
  assert.match(src, /complaintSharePct/,
    "доля ВСЕХ жалоб обязана уехать к модели: без общего знаменателя она повторит ошибку с 43 % при трёх жалобах");
  // ИЩЕМ В КОДЕ, А НЕ В КОММЕНТАРИЯХ. Первая редакция этого сторожа падала на собственном
  // комментарии «CustomersSay НЕ уходит (D10)»: запрет, записанный словами рядом с кодом,
  // выглядел для теста нарушением запрета.
  const code = src.split(/\*[\s\S]*?\*\//g).join(" ").split("\n")
    .map((l) => l.replace(/\/\/.*$/, "")).join("\n");
  for (const w of ["customersSay", "CustomersSay"]) {
    assert.ok(!code.includes(w),
      `пейлоад вердикта несёт ${w}: связный текст источника без чисел нечем сверить (D10) — это пересказ пересказа`);
  }
  assert.ok(!/\bbody\b/.test(code), "тексты отзывов в вердикт не едут вовсе");
});

test("СТОРОЖ ПРОВОДКИ: браузер передаёт контекст и в AI-вердикт", () => {
  // Та же дыра, что стоила $1.31 в spec 029: ядро исправно, проводки нет, и ни один тест не видит.
  const app = readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  const line = app.split(/\r?\n/).find((l) => l.includes("runAi(S.a"));
  assert.ok(line, "запуск AI-анализа пропал");
  assert.match(line, /context:\s*tzContext\(\)/,
    "вердикт запускается без контекста: собранные отзывы лежали бы в базе и до модели не доходили");
  const ai = readFileSync(new URL("../public/js/ai.js", import.meta.url), "utf8");
  assert.match(ai, /buildAiPayload\(analysis, context \|\| null\)/, "контекст обязан доехать до сборки фактов");
});

test("НАСТОЯЩИЕ ОТЗЫВЫ — ОТДЕЛЬНЫЙ РАЗДЕЛ, А НЕ ВЕТКА POE", () => {
  // ЖИВОЙ СЛУЧАЙ 2026-12-04. Первая редакция положила их ВНУТРЬ poe, и модель честно ссылалась
  // на них как на «poe.collected». Владелец прочитал это как «вывод из POE» и сказал: «у гіпотезах
  // все одно залишились висновки тільки з пое, з зібраних там немає». Данные были из собранных
  // отзывов — врала подпись. Источники разные, и дерево фактов обязано это показывать.
  const src = readFileSync(new URL("../shared/ai-payload.js", import.meta.url), "utf8");
  const body = src.slice(src.indexOf("export function buildAiPayload"));
  const poe = body.slice(body.indexOf("poe: agg.poe ?"), body.indexOf("realReviews:"));
  assert.ok(!poe.includes("ctx?.reviewsSummary"),
    "собранные отзывы снова лежат внутри ветки poe: модель будет называть их «poe.…», и человек прочтёт это как POE");
  assert.match(body, /^\s*realReviews: ctx\?\.reviewsSummary/m,
    "настоящие отзывы обязаны быть разделом ВЕРХНЕГО уровня, рядом с poe, а не внутри него");
  assert.match(body, /name: a\.nameRu \|\| a\.name/,
    "в вердикт названия признаков обязаны уходить по-русски: его читает человек");
});

test("СТОРОЖ ЯЗЫКА: промпт вердикта запрещает имена полей JSON в тексте", () => {
  // В промпте ТЗ такой запрет есть с spec 010 и появился не от хорошей жизни. В промпте вердикта
  // его НЕ БЫЛО, и первый же прогон с новыми фактами выдал на экран «poe.collected»,
  // «complaintSharePct», «negativePct», «claims» — владелец увидел это сразу.
  const src = readFileSync(new URL("../server/prompt.js", import.meta.url), "utf8");
  assert.match(src, /ЯЗЫК/, "в промпте вердикта обязано быть правило о языке");
  for (const w of ["complaintSharePct", "realReviews"]) {
    assert.ok(src.includes(w), `правило обязано назвать запрещённое имя ${w} прямо: общих слов модель не слышит`);
  }
  assert.match(src, /ЗАПРЕЩЕНО/, "запрет обязан быть запретом, а не пожеланием");
  assert.match(src, /по-русски|ПО-РУССКИ/, "названия признаков в тексте обязаны быть русскими");
});


test("КЛЮЧ ОПЕРАЦИИ spec 027 НЕ ЛОМАЕТСЯ: вердикт сравнивает только модель", () => {
  const src = readFileSync(new URL("../server/job-params.js", import.meta.url), "utf8");
  assert.match(src, /analyze:\s*\(b\)\s*=>\s*\(\{\s*model:\s*model\(b\)\s*\}\)/,
    "analyze обязан сравнивать ТОЛЬКО модель; иначе добавление фактов развело бы два запуска одной операции");
});

test("СТОРОЖ ПРОВОДКИ: браузер действительно передаёт контекст в buildTzPayload", () => {
  // Урок spec 029, стоивший $1.31: ядро было исправно, а проводка — дырой, и ни один тест
  // этого не видел, потому что все звали ядро напрямую. Здесь читается ИСХОДНИК клиента.
  const app = readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  const line = app.split(/\r?\n/).find((l) => l.includes("buildTzPayload(S.a"));
  assert.ok(line, "вызов построения фактов ТЗ пропал");
  assert.match(line, /buildTzPayload\(S\.a,\s*tzContext\(\)\)/,
    "факты ТЗ строятся без контекста: обобщение лежало бы в базе и в задание не попадало — ровно вторая дыра spec 029");
  assert.match(app, /function tzContext\(\)/, "сборщик контекста обязан существовать");
  assert.ok(!/customersSay|customers_say/.test(app.slice(app.indexOf("function tzContext()"), app.indexOf("function tzContext()") + 1600)),
    "сводка источника в ТЗ не уходит (D10): связный текст без чисел нечем сверить, это был бы пересказ пересказа");
});

test("названия признаков уходят в ТЗ ИСХОДНЫЕ английские (D7)", () => {
  const a = withResults();
  const p = buildTzPayload(a, CTX);
  const names = p.reviews.collected.aspects.map((x) => x.name);
  assert.deepEqual(names, ["Size", "Material"], "в документе для производителя — те имена, которые прислал источник");
  for (const n of names) {
    assert.ok(!/[а-яё]/i.test(n),
      `имя признака «${n}» переведено: перевод — дело экрана, словарь живёт вне shared/ и может меняться, а задание уже ушло производителю`);
  }
  // утверждения модели при этом ПО-РУССКИ, и это не противоречие: их писала модель, а не источник
  assert.match(p.reviews.collected.claims[0].text, /[а-яё]/i);
});

test("FR-028b: факты называют, по СКОЛЬКИМ отзывам и по КАКОМУ набору оценок посчитаны", () => {
  const a = withResults();
  const all = buildTzPayload(a, CTX).reviews.collected;
  assert.deepEqual(all.basis, { reviews: 162, ratings: [1, 2, 3, 4, 5] },
    "задание без основания — это мнение: производитель обязан видеть, на чём оно стоит");

  const angry = JSON.parse(JSON.stringify(CTX));
  angry.reviewsSummary.basis = { reviews: 30, ratings: [1, 2] };
  const only = buildTzPayload(a, angry).reviews.collected;
  assert.deepEqual(only.basis.ratings, [1, 2],
    "задание, написанное по недовольным, обязано говорить это о себе — иначе оно выдаёт себя за картину по товару целиком");
});
