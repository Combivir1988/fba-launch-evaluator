// spec 030 — ВОРОТА SC-006 и SC-009 через ЖИВОЙ СЕРВЕР, а не через вызов ядра.
//
// УРОК spec 029, СТОИВШИЙ $1.31: все тесты звали collect() напрямую и подсовывали хранилище сами.
// Ядро было исправно, проводка маршрута — дырой, и живой сбор записал ноль строк. Поэтому
// показ проверяется ЗАПРОСАМИ к серверу: платный источник подменён счётчиком, и он обязан
// остаться на нуле, сколько бы раз раздел ни открывали.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { startApp } from "./helpers/app.js";

let T, H, calls;

before(async () => {
  calls = 0;
  // Подменённый платный источник. Если показ его тронет — счётчик это покажет.
  T = await startApp({}, { reviewsDeps: { fetcher: async () => { calls++; return { rows: [], status: "SUCCEEDED", actualUsd: 0, runRef: null }; } } });
  H = (await T.userWithSession({ login: "rv-user" })).headers;

  const store = (await import("../server/reviews-store.js")).createReviewsStore(T.db);
  await store.saveSummary({
    asin: "PAID1", familyKey: "FAM9", brand: "TestBrand", title: "Товар",
    totalRatings: 2002, textReviews: 433, averageRating: 4.3,
    starShares: { 1: 6, 2: 4, 3: 8, 4: 13, 5: 69 }, customersSay: "сводка",
    aspects: [{ aspect_name: "Size(48)", positiv: "9", negativ: "39" },
      { aspect_name: "Quality(178)", positiv: "145", negativ: "33" }],
  }, "US");
  await store.saveReviews([
    { asin: "PAID1", familyKey: "FAM9", externalId: "RV001", rating: 1, title: "Мал", body: "секретный текст отзыва" },
  ], "US");
});
after(async () => { await T.close(); });

test("ВОРОТА SC-006: показ раздела и свод по нише — НОЛЬ обращений к платному источнику", async () => {
  const before_ = calls;
  for (let i = 0; i < 5; i++) {
    const r = await T.call("GET", "/api/reviews?market=US&asins=FAM9,PAID1", H);
    assert.equal(r.status, 200);
    const d = await r.json();
    assert.equal(d.summaries.length, 1, "обобщение обязано читаться из базы");
    assert.equal(d.niche.length, 2, "свод по нише считает сервер, а не браузер");
  }
  await T.call("GET", "/api/reviews/texts?market=US&ids=RV001", H);
  assert.equal(calls, before_, `показ обратился к платному источнику ${calls - before_} раз — за просмотр уже оплаченного платить нельзя`);
});

test("ВОРОТА SC-011 на сервере: тексты приходят ТОЛЬКО отдельным запросом", async () => {
  const d = await (await T.call("GET", "/api/reviews?market=US&asins=FAM9", H)).json();
  assert.ok(!JSON.stringify(d).includes("секретный текст отзыва"),
    "текст отзыва уехал в обычный ответ раздела: тексты отдаются только по явному запросу человека");

  const t = await (await T.call("GET", "/api/reviews/texts?market=US&ids=RV001", H)).json();
  assert.equal(t.reviews.length, 1);
  assert.equal(t.reviews[0].body, "секретный текст отзыва", "по явному запросу текст обязан прийти — иначе раскрытие бессмысленно");

  const none = await (await T.call("GET", "/api/reviews/texts?market=US&ids=НЕТТАКОГО", H)).json();
  assert.deepEqual(none.reviews, [], "несуществующий опознаватель не выдумывается");
});

test("вход обязателен, и тело отказа — ровно {error, message}, без единой цифры раздела", async () => {
  for (const p of ["/api/reviews?asins=FAM9", "/api/reviews/texts?ids=RV001"]) {
    const r = await fetch(T.base + p);
    assert.equal(r.status, 401, p);
    const body = await r.text();
    assert.deepEqual(Object.keys(JSON.parse(body)).sort(), ["error", "message"]);
    assert.ok(!/\d/.test(JSON.parse(body).message), "в отказе нет чисел раздела");
  }
});

test("ВОРОТА SC-009: обобщение не прибавляет анализу НИ ОДНОГО БАЙТА", async () => {
  // Обобщение живёт в СВОИХ таблицах, как и тексты отзывов (решение миграции 008): анализ весит
  // до 1994 КБ при потолке около 3 МБ, а история версий хранит его КОПИИ.
  //
  // Проверяется не словами, а пересчётом строк ВО ВСЕХ таблицах: сохранение обобщения обязано
  // тронуть ровно две из них и не тронуть ни analyses, ни analysis_versions.
  const counts = async () => {
    const t = await T.db.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`);
    const out = {};
    for (const { table_name } of t.rows) {
      const r = await T.db.query(`SELECT count(*)::int AS n FROM "${table_name}"`);
      out[table_name] = r.rows[0].n;
    }
    return out;
  };
  const before_ = await counts();
  assert.ok("analyses" in before_ && "analysis_versions" in before_, "таблицы анализа существуют — иначе проверка пустая");

  const store = (await import("../server/reviews-store.js")).createReviewsStore(T.db);
  await store.saveSummary({
    asin: "PAID2", familyKey: "FAM10", brand: "B", title: "T", totalRatings: 10, textReviews: 5,
    averageRating: 4, starShares: { 5: 100 }, customersSay: "x".repeat(500),
    aspects: [{ aspect_name: "Size(10)", positiv: "1", negativ: "9" }],
  }, "US");
  const after_ = await counts();

  const moved = Object.keys(after_).filter((k) => after_[k] !== before_[k]);
  assert.deepEqual(moved.sort(), ["review_aspect", "review_summary"],
    `сохранение обобщения тронуло лишние таблицы: ${moved.join(", ")}. Оно обязано жить отдельно от анализа`);
  assert.equal(after_.analyses, before_.analyses);
  assert.equal(after_.analysis_versions, before_.analysis_versions);
});
