// spec 030 — разбор моделью через ЖИВУЮ базу: хранение, замещение, устаревание, неудача.
//
// Проверяется НЕ вызов ядра, а путь целиком: прочитать собранное → отдать модели → проверить
// опознаватели → записать. Урок spec 029: тесты, зовущие ядро напрямую, не видят дыр в проводке.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./helpers/db.js";
import { createReviewsStore } from "../server/reviews-store.js";
import { reviewsDigestStream, isStale, MIN_REVIEWS } from "../server/reviews-digest.js";

let db, store;
const CFG = { mock: false, openrouterModel: "test-model" };

const run = async (body, deps) => {
  const events = [];
  for await (const ev of reviewsDigestStream(body, CFG, { store, ...deps })) events.push(ev);
  return events;
};
const last = (events, name) => events.filter((e) => e.event === name).at(-1);

before(async () => {
  db = await testDb();
  store = createReviewsStore(db);
  await store.saveSummary({
    asin: "PAID1", familyKey: "FAM1", brand: "B", title: "Товар",
    totalRatings: 100, textReviews: 40, averageRating: 4.1, starShares: { 5: 60, 1: 40 },
    customersSay: "сводка", aspects: [{ aspect_name: "Size(10)", positiv: "1", negativ: "9" }],
  }, "US");
  // ДЕСЯТЬ НИЗКИХ ОЦЕНОК — НЕ СЛУЧАЙНОСТЬ ФИКСТУРЫ: порог разбора равен десяти, и набор «1–2★»
  // обязан его набрать сам, иначе проверка замещения по набору оценок доказывала бы не то.
  await store.saveReviews(Array.from({ length: 12 }, (_, i) => ({
    asin: "PAID1", familyKey: "FAM1", externalId: "RV" + i,
    rating: i < 10 ? 1 : 5, title: "t" + i, body: "текст отзыва номер " + i,
  })), "US");
});
after(async () => { await db.close(); });

const answer = (ids, extra = []) => ({
  claims: [{ text: "Размер меньше заявленного", reviewIds: [...ids, ...extra] }],
  praise: [{ text: "Нравится в целом", reviewIds: ["RV5"] }],
});

test("разбор доходит до базы, и число отзывов за выводом считаем МЫ", async () => {
  const ev = await run({ familyKey: "FAM1", market: "US", ratings: [1, 2, 3, 4, 5] },
    { aiJson: async () => answer(["RV0", "RV1"], ["RV-НЕТ-ТАКОГО"]) });
  const done = last(ev, "done");
  assert.ok(done, JSON.stringify(ev));
  assert.equal(done.data.droppedIds, 1, "выдуманный опознаватель обязан быть отброшен и посчитан");

  const got = await store.insightsByAsins(["FAM1"], "US");
  const size = got.find((x) => x.text === "Размер меньше заявленного");
  assert.equal(size.support, 2, "support = длина ПРОВЕРЕННОГО списка, а не то, что назвала модель");
  assert.deepEqual(size.reviewIds, ["RV0", "RV1"]);
  assert.equal(size.reviewsUsed, 12);
});

test("FR-018 (И-17): НЕУДАЧА РАЗБОРА НИЧЕГО НЕ СТИРАЕТ", async () => {
  const before_ = await store.insightsByAsins(["FAM1"], "US");
  assert.ok(before_.length, "прежний разбор есть — иначе проверка пустая");

  const ev = await run({ familyKey: "FAM1", market: "US", ratings: [1, 2, 3, 4, 5] },
    { aiJson: async () => { const e = new Error("модель не ответила"); e.code = "upstream"; throw e; } });
  const err = last(ev, "error");
  assert.ok(err, "отказ обязан быть назван");
  assert.match(err.data.message, /не ответила/, "причина названа, а не скрыта за «ошибка»");
  assert.deepEqual(await store.insightsByAsins(["FAM1"], "US"), before_,
    "упавший разбор стёр прежний: без него человек остаётся вообще без разбора — хуже, чем со вчерашним");
});

test("модель назвала только несуществующие отзывы — не сохраняем НИЧЕГО и говорим почему", async () => {
  const before_ = await store.insightsByAsins(["FAM1"], "US");
  const ev = await run({ familyKey: "FAM1", market: "US", ratings: [1, 2, 3, 4, 5] },
    { aiJson: async () => ({ claims: [{ text: "Выдумка", reviewIds: ["НЕТ1", "НЕТ2"] }], praise: [] }) });
  const err = last(ev, "error");
  assert.equal(err.data.code, "empty");
  assert.match(err.data.message, /оставлен на месте/);
  assert.deepEqual(await store.insightsByAsins(["FAM1"], "US"), before_);
});

test("замещение идёт по паре «товар + набор оценок»: разбор по 1–2★ не затирает разбор по всем", async () => {
  await run({ familyKey: "FAM1", market: "US", ratings: [1, 2] },
    { aiJson: async () => ({ claims: [{ text: "Только про недовольных", reviewIds: ["RV0"] }], praise: [] }) });
  const got = await store.insightsByAsins(["FAM1"], "US");
  const sets = new Set(got.map((x) => JSON.stringify(x.ratings)));
  assert.equal(sets.size, 2, "два набора оценок — два разбора: это разные ответы на разные вопросы");
  assert.ok(got.some((x) => x.text === "Размер меньше заявленного"), "разбор по всем оценкам уцелел");
  assert.ok(got.some((x) => x.text === "Только про недовольных"));
});

test("FR-014: меньше порога — разбор не запускается, модель не вызывается, порог НАЗВАН", async () => {
  let calls = 0;
  const ev = await run({ familyKey: "ПУСТО", market: "US", ratings: [1, 2, 3, 4, 5] },
    { aiJson: async () => { calls++; return answer(["RV0"]); } });
  const err = last(ev, "error");
  assert.equal(err.data.code, "too_few");
  assert.ok(err.data.message.includes(String(MIN_REVIEWS)));
  assert.equal(calls, 0, "модель не вызывается, когда разбирать нечего — квота не тратится впустую");
});

test("D11 (И-9): устаревание СЧИТАЕТСЯ, а не хранится отдельным полем", async () => {
  const [one] = await store.insightsByAsins(["FAM1"], "US");
  assert.equal(isStale(one, { ratings: one.ratings, reviewsUsed: one.reviewsUsed }), false);
  assert.equal(isStale(one, { ratings: one.ratings, reviewsUsed: one.reviewsUsed + 5 }), true,
    "добрали отзывов — разбор посчитан по другому составу");
  assert.equal(isStale(one, { ratings: [1, 2], reviewsUsed: one.reviewsUsed }), true,
    "сменили набор оценок — разбор отвечает уже на другой вопрос");
  const cols = await db.query(
    `SELECT column_name FROM information_schema.columns WHERE table_name = 'review_insight'`);
  const names = cols.rows.map((x) => x.column_name);
  for (const bad of ["stale", "is_stale", "outdated"]) {
    assert.ok(!names.includes(bad),
      `в схеме есть поле ${bad}: его пришлось бы вовремя ставить, и первый же пропущенный путь дал бы разбор, который выглядит свежим и им не является`);
  }
});

test("FR-027b: раскрытие строки идёт по ТЕМ ЖЕ опознавателям и не трогает платный источник", async () => {
  const got = await store.insightsByAsins(["FAM1"], "US");
  const one = got.find((x) => x.reviewIds.length >= 2);
  const texts = await store.textsByIds(one.reviewIds, "US");
  assert.equal(texts.length, one.reviewIds.length,
    "под утверждением показываются РОВНО те отзывы, на которых оно держится (D9), а не «похожие»");
  assert.ok(texts.every((t) => t.body), "тексты есть в нашей базе — платить за них второй раз незачем");
});

// ======================================================================================
// T057 — spec 027: разбор входит в реестр операций. Два одновременных разбора одного товара
// дают ОДИН; разбор по другому набору оценок — другая операция.
// ======================================================================================
import { jobKey, paramsOf, diffParams } from "../server/job-params.js";

test("FR-019: ключ операции разбора различает товар, набор оценок и модель", () => {
  const a = { analysisId: "an1", familyKey: "FAM1", ratings: [1, 2, 3, 4, 5], market: "US", model: "m1" };
  const b = { ...a, familyKey: "fam1" };                       // тот же товар, иной регистр
  const c = { ...a, ratings: [1, 2] };                          // ДРУГОЙ вопрос
  const d = { ...a, model: "m2" };

  assert.equal(jobKey({ type: "reviews_digest", analysisId: "an1" }), jobKey({ type: "reviews_digest", analysisId: "an1" }));
  assert.deepEqual(paramsOf("reviews_digest", a), paramsOf("reviews_digest", b),
    "регистр товара не делает операцию другой — иначе два человека оплатили бы две одинаковые квоты модели");
  assert.deepEqual(diffParams(paramsOf("reviews_digest", a), paramsOf("reviews_digest", a)), [],
    "на одинаковых параметрах расхождений НОЛЬ — иначе сообщение о присоединении перестанет что-либо значить");
  assert.ok(diffParams(paramsOf("reviews_digest", a), paramsOf("reviews_digest", c)).length,
    "разбор по 1–2★ и разбор по всем оценкам — разные операции, и человек обязан это увидеть");
  assert.ok(diffParams(paramsOf("reviews_digest", a), paramsOf("reviews_digest", d)).length);

  // тело запроса в сравнение не входит вовсе (D5 spec 027): лишние поля операцию не меняют
  assert.deepEqual(paramsOf("reviews_digest", { ...a, niche: "другая подпись" }), paramsOf("reviews_digest", a));
});
