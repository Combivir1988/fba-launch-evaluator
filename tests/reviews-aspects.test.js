// spec 030 — ядро признаков. Чистые функции, проверяются на живом образце.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseAspect, aspectSkipReason, aspectsOf, nicheAspects, dedupeReviews, dupeCount, rollUp } from "../shared/reviews-aspects.js";

const SAMPLE = JSON.parse(readFileSync(new URL("./fixtures/reviews-sample.json", import.meta.url), "utf8"));

test("СТРОКИ: «хвалят» и «ругают» приходят строками, и наивное сложение даёт чушь", () => {
  const a = parseAspect({ aspect_name: "Quality(178)", positiv: "145", negativ: "33" });
  assert.equal(a.mentions, 178);
  assert.equal(a.positive, 145);
  assert.equal(a.negative, 33);
  // именно это и ловится: "145" + "33" === "14533" — ошибка правдоподобная и не падающая
  assert.notEqual(String(a.positive) + String(a.negative), String(a.mentions));
  assert.equal(a.positive + a.negative, a.mentions);
});

test("ЦЕЛОСТЬ: сумма не сходится — признак пропускается, причина названа", () => {
  const bad = { aspect_name: "Size(48)", positiv: "9", negativ: "40" };
  assert.equal(parseAspect(bad), null);
  assert.match(aspectSkipReason(bad), /9 \+ 40 не равна 48/);
});

test("ЦЕЛОСТЬ: название не вида Name(N) — пропускается, а не чинится догадкой", () => {
  assert.equal(parseAspect({ aspect_name: "Quality", positiv: "1", negativ: "1" }), null);
  assert.match(aspectSkipReason({ aspect_name: "Quality", positiv: "1", negativ: "1" }), /не вида Name\(N\)/);
  assert.equal(parseAspect({ aspect_name: "(12)", positiv: "6", negativ: "6" }), null);
  assert.equal(parseAspect({ aspect_name: "X(0)", positiv: "0", negativ: "0" }), null, "ноль упоминаний — признака нет");
  assert.equal(parseAspect({ aspect_name: "X(5)", positiv: "x", negativ: "5" }), null, "не число — пропуск");
});

test("ПОРЯДОК отвечает на вопрос «что сломано», а не повторяет среднюю оценку (SC-008)", () => {
  const one = SAMPLE.find((r) => Array.isArray(r.ReviewAspects) && r.ReviewAspects.length >= 6);
  const list = aspectsOf(one.ReviewAspects);
  assert.ok(list.length >= 6, "в образце у крупного товара 8 признаков");

  // средняя оценка товара — 4,3, то есть «всё хорошо». Признаки говорят другое.
  assert.ok(Number(one.AverageRating) >= 4.2, "товар со средней 4,3 — на нём и видно расхождение");

  const first = list[0];
  assert.ok(first.badShare >= 0.7, `первым обязан стоять признак с высокой долей недовольных, получено ${first.nameRaw} ${first.badShare}`);

  const quality = list.find((x) => x.nameRaw === "Quality");
  assert.ok(quality, "Quality в образце есть");
  assert.ok(quality.badShare < 0.25, "у Quality недовольных 19 %");
  assert.ok(list.indexOf(quality) > 0,
    "Quality со 178 упоминаниями НЕ должен стоять первым: порядок по доле недовольных, а не по числу упоминаний");

  // SC-008 по существу: порядок по доле НЕ совпадает с порядком по числу упоминаний
  const byMentions = [...list].sort((a, b) => b.mentions - a.mentions).map((x) => x.nameRaw);
  assert.notDeepEqual(list.map((x) => x.nameRaw), byMentions,
    "если оба порядка совпадают, новый раздел не различает ничего — ровно то, что ищут ворота SC-008");
});

test("СВОД по нише складывает поперёк товаров, доля — от суммы, а не среднее", () => {
  const s1 = { aspects: [{ aspect_name: "Size(10)", positiv: "1", negativ: "9" }] };   // 90 % недовольных, мелкий
  const s2 = { aspects: [{ aspect_name: "Size(990)", positiv: "891", negativ: "99" }] }; // 10 % недовольных, крупный
  const [size] = nicheAspects([s1, s2]);
  assert.equal(size.mentions, 1000);
  assert.equal(size.negative, 108);
  assert.equal(size.cards, 2);
  assert.ok(Math.abs(size.badShare - 0.108) < 1e-9,
    "доля считается от суммы (108/1000 = 10,8 %), а не усредняется по товарам (это дало бы 50 %)");
});

test("СВОД: признак у одного товара помечен числом товаров (FR-022)", () => {
  const out = nicheAspects([
    { aspects: [{ aspect_name: "Size(10)", positiv: "1", negativ: "9" }, { aspect_name: "Thickness(4)", positiv: "0", negativ: "4" }] },
    { aspects: [{ aspect_name: "Size(10)", positiv: "5", negativ: "5" }] },
  ]);
  assert.equal(out.find((x) => x.nameRaw === "Thickness").cards, 1, "встретился у одного товара");
  assert.equal(out.find((x) => x.nameRaw === "Size").cards, 2);
});

test("ДЕДУПЛИКАЦИЯ (И-14): на образце 90 записей → 60, лишних ровно 30", () => {
  const rows = SAMPLE.map((r) => ({ id: r.ReviewId, asin: r.ASIN }));
  assert.equal(rows.length, 90);
  assert.equal(dedupeReviews(rows).length, 60,
    "число пересчитано ПО САМОМУ ОБРАЗЦУ: план говорил 59, и ошибка на единицу была бы закреплена этим тестом");
  assert.equal(dupeCount(rows), 30);

  // и главное: база эти дубли НЕ ловит, потому что asin у вариантов разный
  const pairs = new Set(SAMPLE.map((r) => r.ASIN + "\u0000" + r.ReviewId));
  assert.equal(pairs.size, 90,
    "уникальных пар (ASIN, опознаватель) — 90 из 90: ограничение UNIQUE (asin, market, external_id) пропускает их ВСЕ");
});

test("ДЕДУПЛИКАЦИЯ: запись без опознавателя не проходит вовсе", () => {
  assert.equal(dedupeReviews([{ id: "a" }, { id: "" }, { id: null }, {}]).length, 1);
});

test("ДОЛЯ СЧИТАЕТСЯ ОТ ВСЕХ ЖАЛОБ НИШИ, И ПО НЕЙ ЖЕ ПОРЯДОК", () => {
  // ЖИВОЙ СЛУЧАЙ 2026-12-03, найден владельцем на экране: «доля незадоволених повинна бути від
  // загальної кількості незадоволених, а то 43 відсотка, це по факту всього 3».
  // Наверху таблицы стояли «Протечки» — 43 % недовольных и ТРИ жалобы, — а «Эффективность»
  // с её 26 % и СОРОКА ОДНОЙ жалобой стояла четвёртой. Знаменатели были разные (упоминания
  // своего признака), то есть числа соседних строк сравнивать было нельзя, а таблица именно
  // сравнением строк и занята. Числа ниже — с живого прода, жалоб всего 72.
  const niche = rollUp([[
    { nameRaw: "Leakage", mentions: 7, positive: 4, negative: 3 },
    { nameRaw: "Effectiveness", mentions: 159, positive: 118, negative: 41 },
    { nameRaw: "Drainage cleaning", mentions: 38, positive: 25, negative: 13 },
    { nameRaw: "Value for money", mentions: 40, positive: 31, negative: 9 },
    { nameRaw: "Odorless", mentions: 10, positive: 8, negative: 2 },
    { nameRaw: "Scent", mentions: 7, positive: 5, negative: 2 },
    { nameRaw: "Drainage", mentions: 12, positive: 11, negative: 1 },
    { nameRaw: "Compatibility", mentions: 9, positive: 8, negative: 1 },
    { nameRaw: "Ease of use", mentions: 21, positive: 21, negative: 0 },
  ]]);
  assert.equal(niche[0].nameRaw, "Effectiveness",
    "наверху обязан стоять признак, на который пришлось больше всего жалоб, а не самый проблемный из редких");
  assert.equal(Math.round(niche[0].complaintShare * 100), 57, "41 жалоба из 72 — это 57 % всех жалоб");
  const leak = niche.find((x) => x.nameRaw === "Leakage");
  assert.equal(Math.round(leak.complaintShare * 100), 4, "три жалобы из 72 — это 4 %, а не 43 %");
  assert.equal(Math.round(leak.badShare * 100), 43,
    "доля недовольных ВНУТРИ признака не выбрасывается: она отвечает на другой вопрос и остаётся рядом");
  assert.ok(niche.indexOf(leak) > 2, "признак с тремя жалобами обязан уйти из начала таблицы");
  assert.equal(niche.at(-1).nameRaw, "Ease of use", "признак без единой жалобы — в конце");

  // ЗНАМЕНАТЕЛЬ ОДИН НА ВСЮ ТАБЛИЦУ — это и делает строки сравнимыми.
  const sum = niche.reduce((a, x) => a + x.complaintShare, 0);
  assert.ok(Math.abs(sum - 1) < 1e-9, "доли всех признаков обязаны давать ровно единицу: иначе знаменатель не общий");
});
