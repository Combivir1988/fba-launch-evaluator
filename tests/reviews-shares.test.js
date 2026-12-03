// spec 030 — РАЗБИВКА ПО ЗВЁЗДАМ ЭТО ПРОЦЕНТЫ, А НЕ ШТУКИ.
//
// Ошибка, которую ловит этот файл, не падает и не выглядит ошибкой: сложить
// {"1":6,"2":4,"3":8,"4":13,"5":69} как число отзывов можно, получится 100,
// и человек прочтёт «у товара 100 отзывов» при 2002 оценках. Заметить это было бы некому.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseReviews, sharesOf, sharesSum } from "../shared/reviews-parse.js";

const SAMPLE = JSON.parse(readFileSync(new URL("./fixtures/reviews-sample.json", import.meta.url), "utf8"));

test("на живом образце доли дают 100, а не число оценок", () => {
  const { products } = parseReviews(SAMPLE);
  assert.ok(products.length >= 3, "в образце три товара");
  for (const p of products) {
    assert.ok(p.starShares, `у ${p.asin} нет разбивки`);
    const sum = sharesSum(p.starShares);
    assert.ok(Math.abs(sum - 100) <= 1,
      `сумма долей ${sum} — это не проценты; если она близка к числу оценок (${p.totalRatings}), источник сменил форму и показывать это как проценты нельзя`);
    assert.ok(p.totalRatings === null || sum < p.totalRatings / 2,
      "доли обязаны быть МЕНЬШЕ числа оценок: совпадение означало бы, что это штуки");
  }
});

test("разбор приводит значения к числам и отбрасывает пустое", () => {
  assert.deepEqual(sharesOf({ 1: "6", 2: 4, 3: 8, 4: 13, 5: 69 }), { 1: 6, 2: 4, 3: 8, 4: 13, 5: 69 });
  assert.equal(sharesOf(null), null);
  assert.equal(sharesOf({}), null);
  assert.equal(sharesOf({ 1: "x" }), null);
  assert.equal(sharesSum({ 1: 6, 2: 4, 3: 8, 4: 13, 5: 69 }), 100);
});

test("D16: ключ родства приходит снаружи, а без него товар сам себе родитель", () => {
  const rows = SAMPLE.slice(0, 40);
  const bare = parseReviews(rows);
  for (const p of bare.products) assert.equal(p.familyKey, p.asin, "без карты родства ключ равен ASIN — честное «родство неизвестно»");
  for (const r of bare.reviews) assert.equal(r.familyKey, r.asin);

  const first = bare.products[0].asin;
  const withMap = parseReviews(rows, { familyOf: { [first]: "PARENT1" } });
  assert.equal(withMap.products.find((p) => p.asin === first).familyKey, "PARENT1");
  for (const r of withMap.reviews.filter((x) => x.asin === first)) assert.equal(r.familyKey, "PARENT1");
});

// ======================================================================================
// ЖИВОЙ СЛУЧАЙ 2026-12-03: «МЫ НЕ ЗНАЕМ» ПРЕВРАТИЛОСЬ В НОЛЬ И ВЫГЛЯДЕЛО КАК ФАКТ.
//
// Источник прислал по всем пяти товарам ниши `TotalRatings: null` и `AverageRating: null`,
// а в базу легли НОЛЬ и НОЛЬ: `Number(null)` равен 0, и `Number.isFinite(0)` — правда.
// На экране получилось бы «оценок 0 · средняя 0.0» у товара, отзывы которого только что
// оплачены: не пропуск данных, а правдоподобная ложь, возразить которой нечем.
//
// Это ровно запрет D3 из spec 020 («?? 0 превращает «мы не знаем» в «их нет» молча»),
// только там речь шла о доле возвратов, а здесь — об оценках товара.
// ======================================================================================
test("пустое значение источника — это НЕ ноль (живой случай 2026-12-03)", () => {
  const r = {
    ASIN: "TESTASIN01", Brand: "B", ProductTitle: "T",
    TotalRatings: null, AverageRating: null, RatingTypeTotalReviewsCount: 10,
    StarDistribution: {}, CustomersSay: "say", ReviewAspects: [],
    ReviewId: "RV1", ReviewScore: 5, ReviewContent: "x",
  };
  const p = parseReviews([r]).products[0];
  assert.equal(p.totalRatings, null, "источник прислал null — ноль здесь был бы ложью о товаре");
  assert.equal(p.averageRating, null, "«средняя 0.0» у товара с отзывами — худший вид ошибки: правдоподобный");
  assert.equal(p.textReviews, 10, "а то, что прислано, остаётся числом");
  assert.equal(p.starShares, null, "пустой объект разбивки — это отсутствие разбивки, а не нули");

  // ПОСЛЕДСТВИЕ БЫЛО НЕ ТОЛЬКО ПОКАЗНОЕ: оценка null превращалась в 0, и при выборе 1–4★
  // такой отзыв МОЛЧА отбрасывался — ноль ни в один набор оценок не входит.
  const noScore = parseReviews([{ ...r, ReviewScore: null }], { ratings: [1, 2, 3, 4] });
  assert.equal(noScore.reviews.length, 1, "отзыв без оценки оплачен и обязан сохраниться, а не исчезнуть");
  assert.equal(noScore.reviews[0].rating, null);
});
