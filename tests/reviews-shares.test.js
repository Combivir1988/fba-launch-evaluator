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
