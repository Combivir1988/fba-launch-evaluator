// spec 030 — ВОРОТА SC-002 и SC-003. Написаны ДО реализации.
//
// Модуль разбора ещё не существует, поэтому он подгружается ДИНАМИЧЕСКИ: статический импорт
// уронил бы весь файл ошибкой загрузки, и падение означало бы «файла нет», а не «правило нарушено».
// Так падение читается по существу — именно это и требуется от ворот.
import test from "node:test";
import assert from "node:assert/strict";

const load = async () => {
  try { return await import("../server/reviews-digest.js"); }
  catch { return null; }
};

/** Отзывы, отданные модели. Опознаватели настоящие только эти пять. */
const GIVEN = [
  { id: "RV001", rating: 1, title: "Мал", body: "Тарелка оказалась на два сантиметра меньше, чем в описании" },
  { id: "RV002", rating: 2, title: "Размер", body: "Размер не тот, в микроволновку не влезает" },
  { id: "RV003", rating: 5, title: "Отлично", body: "Отличный набор, всем доволен" },
  { id: "RV004", rating: 2, title: "Царапины", body: "Царапается от обычной вилки за неделю" },
  { id: "RV005", rating: 4, title: "Нормально", body: "В целом нормально, но край тонковат" },
];

/** Ответ модели, в котором ЧАСТЬ опознавателей не существует. Это и есть предмет ворот. */
const MODEL_ANSWER = {
  claims: [
    { text: "Размер меньше заявленного", reviewIds: ["RV001", "RV002", "RV999"] },   // RV999 выдуман
    { text: "Поверхность царапается", reviewIds: ["RV004"] },
    { text: "Крышка не держится", reviewIds: ["RV777", "RV888"] },                   // НИ ОДНОГО настоящего
  ],
  praise: [
    { text: "Нравится набор в целом", reviewIds: ["RV003"] },
  ],
};

test("ВОРОТА SC-002: число отзывов за утверждением считаем МЫ, а не называет модель", async () => {
  const mod = await load();
  assert.ok(mod?.insightsFromModel, "server/reviews-digest.js с функцией insightsFromModel ещё не написан — ворота обязаны падать до реализации");

  const out = mod.insightsFromModel(MODEL_ANSWER, GIVEN, { ratings: [1, 2, 3, 4, 5], model: "test" });

  const size = out.insights.find((x) => x.text === "Размер меньше заявленного");
  assert.ok(size, "утверждение с настоящими отзывами обязано сохраниться");
  assert.equal(size.support, 2, "RV999 не существует среди отданных модели отзывов — он обязан быть отброшен, support = 2, а не 3");
  assert.deepEqual(size.reviewIds, ["RV001", "RV002"], "в сохранённом утверждении остаются только проверенные опознаватели (И-16)");

  assert.equal(size.reviewIds.length, size.support, "длина списка опознавателей равна support (И-6)");
});

test("ВОРОТА SC-002: утверждение с нулевой опорой не существует вовсе", async () => {
  const mod = await load();
  assert.ok(mod?.insightsFromModel, "server/reviews-digest.js ещё не написан");

  const out = mod.insightsFromModel(MODEL_ANSWER, GIVEN, { ratings: [1, 2, 3, 4, 5], model: "test" });
  assert.ok(!out.insights.some((x) => x.text === "Крышка не держится"),
    "ни один опознаватель этого утверждения не существует — утверждение обязано быть выброшено целиком, а не показано с нулём");
  assert.ok(out.insights.every((x) => x.support > 0), "утверждения с нулевой опорой не существует (И-5)");
  assert.equal(out.droppedIds, 3, "число отброшенных несуществующих опознавателей обязано быть названо: RV999, RV777, RV888");
});

test("ВОРОТА SC-002: у КАЖДОГО утверждения есть названное число отзывов — доля 100 %", async () => {
  const mod = await load();
  assert.ok(mod?.insightsFromModel, "server/reviews-digest.js ещё не написан");
  const out = mod.insightsFromModel(MODEL_ANSWER, GIVEN, { ratings: [1, 2, 3, 4, 5], model: "test" });
  assert.ok(out.insights.length > 0, "хоть одно утверждение обязано пережить проверку");
  for (const x of out.insights) {
    assert.equal(typeof x.support, "number", "число отзывов названо у каждого утверждения (FR-013)");
    assert.ok(x.support > 0);
  }
});

test("ВОРОТА SC-003: разбор по 1–2★ ПРЯМО говорит, что он о недовольных", async () => {
  const mod = await load();
  assert.ok(mod?.insightsFromModel, "server/reviews-digest.js ещё не написан");

  const angry = mod.insightsFromModel(MODEL_ANSWER, GIVEN, { ratings: [1, 2], model: "test" });
  assert.deepEqual(angry.ratings, [1, 2], "набор оценок обязан сохраняться вместе с разбором");
  assert.ok(/недовольн/i.test(angry.scopeLabel || ""),
    `разбор по 1–2★ обязан СЛОВАМИ сказать, что он о недовольных, а не выдавать себя за картину товара целиком. Получено: ${JSON.stringify(angry.scopeLabel)}`);

  const all = mod.insightsFromModel(MODEL_ANSWER, GIVEN, { ratings: [1, 2, 3, 4, 5], model: "test" });
  assert.ok(!/недовольн/i.test(all.scopeLabel || ""),
    "разбор по всем оценкам не должен называть себя разбором недовольных — иначе подпись перестаёт что-либо значить");
});
