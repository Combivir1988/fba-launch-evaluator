// spec 030 — ПРАВИЛА ДЕРЖИТ БАЗА, А НЕ ДОГОВОРЁННОСТЬ В КОДЕ.
//
// Каждое ограничение миграции 009 проверяется ПРЯМЫМ INSERT, который база обязана отклонить.
// Прецедент spec 029: `uq_review` — именно так и проверялся, и именно поэтому правило против
// дублей пережило все последующие правки кода.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { testDb } from "./helpers/db.js";

const db = await testDb();

const mkSummary = async (over = {}) => {
  const id = randomUUID();
  const v = { family_key: "FAM1", asin: "A1", market: "US", ...over };
  await db.query(
    `INSERT INTO review_summary (id, family_key, asin, market, total_ratings, text_reviews, average_rating, star_shares)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [id, v.family_key, v.asin, v.market, 2002, 433, 4.3, JSON.stringify({ 1: 6, 2: 4, 3: 8, 4: 13, 5: 69 })]);
  return id;
};

const rejects = async (fn, re, why) => {
  await assert.rejects(fn, (e) => { assert.match(String(e.message), re, why); return true; }, why);
};

test("И-1: одно обобщение на пару «ключ родства + рынок» — второе база НЕ ПРИМЕТ", async () => {
  await db.query("DELETE FROM review_summary");
  await mkSummary();
  await rejects(() => mkSummary({ asin: "A2" }), /uq_review_summary|unique|duplicate/i,
    "два обобщения на один товар — это SC-010, и ловить его обязана база");
});

test("И-19: пустой ключ родства не существует", async () => {
  await db.query("DELETE FROM review_summary");
  await rejects(() => mkSummary({ family_key: "" }), /ck_summary_family|check/i,
    "без ключа родства запись сиротеет при новой выгрузке (D16)");
});

test("И-3: positive + negative = mentions — равенство держит БАЗА", async () => {
  await db.query("DELETE FROM review_summary");
  const sid = await mkSummary();
  await db.query(`INSERT INTO review_aspect (id, summary_id, name_raw, mentions, positive, negative) VALUES ($1,$2,'Size',48,9,39)`, [randomUUID(), sid]);
  await rejects(
    () => db.query(`INSERT INTO review_aspect (id, summary_id, name_raw, mentions, positive, negative) VALUES ($1,$2,'Quality',178,145,99)`, [randomUUID(), sid]),
    /ck_aspect_sum|check/i,
    "если источник пришлёт расхождение, запись не ляжет — и это станет видно сразу, а не через месяц через неверную долю");
});

test("И-4: отрицательных «хвалят/ругают» не бывает", async () => {
  await db.query("DELETE FROM review_summary");
  const sid = await mkSummary();
  await rejects(
    () => db.query(`INSERT INTO review_aspect (id, summary_id, name_raw, mentions, positive, negative) VALUES ($1,$2,'X',0,-1,1)`, [randomUUID(), sid]),
    /ck_aspect|check/i, "отрицательное число упоминаний смысла не имеет");
});

test("И-2: один признак у товара — один раз", async () => {
  await db.query("DELETE FROM review_summary");
  const sid = await mkSummary();
  await db.query(`INSERT INTO review_aspect (id, summary_id, name_raw, mentions, positive, negative) VALUES ($1,$2,'Size',48,9,39)`, [randomUUID(), sid]);
  await rejects(
    () => db.query(`INSERT INTO review_aspect (id, summary_id, name_raw, mentions, positive, negative) VALUES ($1,$2,'Size',10,5,5)`, [randomUUID(), sid]),
    /uq_aspect|unique|duplicate/i, "повтор признака удвоил бы его вклад в свод по нише");
});

const mkInsight = (over = {}) => {
  const v = { support: 2, ids: ["RV1", "RV2"], kind: "claim", family_key: "FAM1", ...over };
  return db.query(
    `INSERT INTO review_insight (id, family_key, market, ratings, reviews_used, kind, text, review_ids, support)
     VALUES ($1,$2,'US',$3,60,$4,'Размер меньше заявленного',$5,$6)`,
    [randomUUID(), v.family_key, JSON.stringify([1, 2, 3, 4, 5]), v.kind, JSON.stringify(v.ids), v.support]);
};

test("И-5 (ВОРОТА SC-002 в базе): утверждение с нулевой опорой НЕ ЛЯЖЕТ", async () => {
  await db.query("DELETE FROM review_insight");
  await mkInsight();
  await rejects(() => mkInsight({ support: 0, ids: [] }), /ck_insight_support|check/i,
    "вывод без отзывов под ним — это пересказ, и база не даёт его сохранить даже при ошибке в коде");
});

test("И-6: длина списка опознавателей равна support — расхождение база НЕ ПРИМЕТ", async () => {
  await db.query("DELETE FROM review_insight");
  await rejects(() => mkInsight({ support: 7, ids: ["RV1", "RV2"] }), /ck_insight_ids|check/i,
    "число и список не имеют права разойтись: иначе «7 отзывов» стояло бы над двумя");
});

test("kind — только claim или praise", async () => {
  await db.query("DELETE FROM review_insight");
  await rejects(() => mkInsight({ kind: "idea" }), /check/i, "третьего вида утверждения не существует");
});

test("И-8: доли недовольных в схеме НЕТ — она считается, а не хранится", async () => {
  const r = await db.query(
    `SELECT column_name FROM information_schema.columns WHERE table_name = 'review_aspect'`);
  const cols = r.rows.map((x) => x.column_name);
  for (const bad of ["bad_share", "badshare", "negative_share"]) {
    assert.ok(!cols.includes(bad),
      `в схеме есть поле ${bad}: доля недовольных — производная величина, и хранить её значит завести второе место, где она может разойтись с первым`);
  }
});

test("D16: у отзывов первого выпуска появился ключ родства, и пустым он быть не может", async () => {
  const r = await db.query(
    `SELECT column_name, is_nullable FROM information_schema.columns WHERE table_name = 'review' AND column_name = 'family_key'`);
  assert.equal(r.rows.length, 1, "миграция 009 обязана добавить family_key и в review: иначе ОТЗЫВЫ теряются ровно так же, как обобщение");
  assert.equal(r.rows[0].is_nullable, "NO");
});

// ======================================================================================
// КРУГОВОЙ ПРОГОН ЧЕРЕЗ ЖИВОЕ ХРАНИЛИЩЕ. Выше проверялись ограничения базы, здесь — что
// записанное находится, и находится ИМЕННО в тех случаях, ради которых заведён ключ родства.
// ======================================================================================
import { createReviewsStore } from "../server/reviews-store.js";

const store = createReviewsStore(db);

const product = (over = {}) => ({
  asin: "PAID1", familyKey: "FAM9", brand: "TestBrand", title: "Товар",
  totalRatings: 2002, textReviews: 433, averageRating: 4.3,
  starShares: { 1: 6, 2: 4, 3: 8, 4: 13, 5: 69 }, customersSay: "сводка источника",
  aspects: [
    { aspect_name: "Size(48)", positiv: "9", negativ: "39" },
    { aspect_name: "Quality(178)", positiv: "145", negativ: "33" },
    { aspect_name: "Сломанный(10)", positiv: "1", negativ: "2" },   // целостность не сходится — пропуск
  ],
  ...over,
});

test("SC-010: два варианта одной карточки дают ОДНУ запись обобщения, а не две", async () => {
  await db.query("DELETE FROM review_summary");
  await store.saveSummary(product({ asin: "PAID1" }), "US");
  await store.saveSummary(product({ asin: "PAID2" }), "US");   // второй вариант той же карточки
  const r = await db.query(`SELECT count(*)::int AS n FROM review_summary`);
  assert.equal(r.rows[0].n, 1, "ключ родства один — запись одна; иначе свод по нише посчитал бы карточку дважды");
});

test("замещающая запись: признаки переписываются целиком, а не досыпаются (FR-005)", async () => {
  await db.query("DELETE FROM review_summary");
  const a = await store.saveSummary(product(), "US");
  assert.equal(a.aspects, 2, "третий признак не прошёл проверку целостности и в базу не лёг");
  assert.equal(a.skipped.length, 1);
  assert.match(a.skipped[0], /1 \+ 2 не равна 10/);

  await store.saveSummary(product({ aspects: [{ aspect_name: "Size(10)", positiv: "1", negativ: "9" }] }), "US");
  const got = await store.summaryByAsins(["FAM9"], "US");
  assert.equal(got.length, 1);
  assert.deepEqual(got[0].aspects.map((x) => x.name_raw), ["Size"],
    "старый набор признаков — это прошлое состояние товара, а не дополнение к нынешнему");
});

test("И-15 (D16): обобщение находится по варианту, за который НЕ платили", async () => {
  await db.query("DELETE FROM review_summary");
  await store.saveSummary(product({ asin: "PAID1", familyKey: "FAM9" }), "US");

  // в выгрузке лежат оба варианта карточки — находим по родителю
  assert.equal((await store.summaryByAsins(["FAM9", "OTHER"], "US")).length, 1, "поиск по ключу родства");
  // оплаченный вариант СНЯТ С ПРОДАЖИ и из новой выгрузки исчез целиком
  assert.equal((await store.summaryByAsins(["FAM9"], "US")).length, 1,
    "без ASIN плательщика запись обязана находиться по ключу родства — иначе оплаченное осиротеет");
  // и наоборот: родителя в срезе нет, зато плательщик есть
  assert.equal((await store.summaryByAsins(["PAID1"], "US")).length, 1);
  assert.equal((await store.summaryByAsins(["NOBODY"], "US")).length, 0, "чужое не находится");
});

test("И-15 для ОТЗЫВОВ: это починка дефекта первого выпуска, а не страховка нового", async () => {
  await db.query("DELETE FROM review");
  await store.saveReviews([
    { asin: "PAID1", familyKey: "FAM9", externalId: "RV1", rating: 2, body: "мало" },
    { asin: "PAID1", familyKey: "FAM9", externalId: "RV2", rating: 5, body: "хорошо" },
  ], "US");
  assert.equal((await store.byAsins(["FAM9"], "US")).length, 2,
    "отзывы теряются ровно в тех же двух случаях, что и обобщение — миграция 008 родства не хранила вовсе");
  assert.equal((await store.digest(["FAM9"], "US")).length, 1);
  assert.equal((await store.byAsins(["PAID1"], "US")).length, 2);
});

test("доли по звёздам возвращаются как есть — проценты, а не штуки", async () => {
  await db.query("DELETE FROM review_summary");
  await store.saveSummary(product(), "US");
  const [got] = await store.summaryByAsins(["FAM9"], "US");
  const sum = Object.values(got.star_shares).reduce((a, b) => a + Number(b), 0);
  assert.equal(sum, 100);
  assert.equal(got.total_ratings, 2002, "а оценок у товара 2002 — спутать одно с другим нельзя");
});
