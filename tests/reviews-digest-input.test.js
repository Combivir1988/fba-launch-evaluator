// spec 030 — ВХОД МОДЕЛИ. Проверяется на настоящем образце, а не на выдуманных строках.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildDigestInput, canDigest, MIN_REVIEWS, scopeOf } from "../server/reviews-digest.js";
import { parseReviews, PERSONAL_FIELDS } from "../shared/reviews-parse.js";

const SAMPLE = JSON.parse(readFileSync(new URL("./fixtures/reviews-sample.json", import.meta.url), "utf8"));
const parsed = parseReviews(SAMPLE);
const asRows = parsed.reviews.map((r) => ({ id: r.externalId, rating: r.rating, title: r.title, body: r.body }));

test("FR-026: во вход модели не попадает НИ ОДНО поле автора", () => {
  // В образце Reviewer, ReviewerId, ReviewerProfileUrl пусты в 90 записях из 90 — НО ПОЛЯ ЕСТЬ.
  // Значит проверять надо при КАЖДОМ разборе, а не один раз и навсегда.
  for (const f of PERSONAL_FIELDS) {
    assert.ok(Object.prototype.hasOwnProperty.call(SAMPLE[0], f),
      `поле ${f} пропало из образца — проверка перестала что-либо доказывать`);
  }
  const { payload } = buildDigestInput({ asin: "A1" }, asRows, { ratings: [1, 2, 3, 4, 5] });
  const txt = JSON.stringify(payload);
  for (const f of PERSONAL_FIELDS) {
    assert.ok(!txt.includes(f), `поле автора ${f} уехало в модель`);
  }
  for (const r of payload.reviews) {
    assert.deepEqual(Object.keys(r).sort(), ["body", "id", "rating", "title"],
      "в модель уходят ровно четыре поля — всё остальное либо лишнее, либо личное");
  }
});

test("FR-020: модели не дают ни оценок товара, ни выручки, ни чужих выводов", () => {
  const { payload } = buildDigestInput(
    { asin: "A1", brand: "B", title: "T", revenue: 12345, averageRating: 4.3, customersSay: "чужой вывод" },
    asRows, { ratings: [1, 2] });
  const txt = JSON.stringify(payload);
  assert.ok(!txt.includes("12345"), "выручка модели не нужна и сдвинула бы её выводы");
  assert.ok(!txt.includes("чужой вывод"), "сводка источника — это пересказ; дав её, мы получили бы пересказ пересказа");
  assert.deepEqual(Object.keys(payload.products[0]).sort(), ["asin", "brand", "title"]);
});

test("И-14: дедупликация идёт ДО модели — 90 записей образца дают 60", () => {
  const raw = SAMPLE.map((r) => ({ id: r.ReviewId, rating: 5, title: "", body: "x" }));
  const { given, dupes } = buildDigestInput({ asin: "A1" }, raw, { ratings: [1, 2, 3, 4, 5] });
  assert.equal(given.length, 60, "без дедупликации модель получила бы каждый отзыв дважды");
  assert.equal(dupes, 30, "число снятых дублей называется, а не прячется");
});

test("объём не влез — сначала остаются НИЗКИЕ оценки, отброшенное названо числом", () => {
  const rows = [
    { id: "A", rating: 5, title: "", body: "x".repeat(400) },
    { id: "B", rating: 1, title: "", body: "y".repeat(400) },
    { id: "C", rating: 2, title: "", body: "z".repeat(400) },
  ];
  const { given, dropped } = buildDigestInput({ asin: "A1" }, rows, { ratings: [1, 2, 3, 4, 5], maxChars: 900 });
  assert.deepEqual(given.map((x) => x.id), ["B", "C"], "уцелеть обязаны жалобы, а не похвалы: ради них разбор и делается");
  assert.equal(dropped, 1);
});

test("ОТСЕВА ПО ДЛИНЕ НЕТ ВОВСЕ (D1): короткий отзыв 1★ доезжает до модели", () => {
  const rows = [{ id: "S", rating: 1, title: "", body: "Мал" }, { id: "L", rating: 5, title: "", body: "o".repeat(900) }];
  const { given } = buildDigestInput({ asin: "A1" }, rows, { ratings: [1, 2, 3, 4, 5] });
  assert.ok(given.some((x) => x.id === "S"),
    "трёхбуквенная жалоба обязана доехать: замер показал, что при пороге 200 знаков не остаётся НИ ОДНОГО отзыва 1–2★, а экономия порога 50 — 5 % текста");
});

test("FR-014 (И-21): мало отзывов — разбор не запускается, и порог НАЗВАН числом", () => {
  const three = [{ id: "1" }, { id: "2" }, { id: "3" }];
  const r = canDigest(three);
  assert.equal(r.ok, false);
  assert.equal(r.n, 3);
  assert.ok(r.reason.includes(String(MIN_REVIEWS)), "человеку называется порог, а не «недостаточно данных»");
  assert.ok(/остаётся на месте/.test(r.reason), "прежний разбор отказом не стирается (FR-018)");
  assert.equal(canDigest(Array.from({ length: MIN_REVIEWS }, (_, i) => ({ id: "r" + i }))).ok, true);
  // дубли порог НЕ набирают: десять копий одного отзыва — это один голос
  assert.equal(canDigest(Array.from({ length: 20 }, () => ({ id: "same" }))).ok, false,
    "двадцать копий одного отзыва не делают выборку представительной");
});

test("SC-003: подпись состава различает три случая", () => {
  assert.match(scopeOf([1, 2]), /недовольн/);
  assert.match(scopeOf([4, 5]), /довольн/);
  assert.equal(scopeOf([1, 2, 3, 4, 5]), "по всем оценкам");
  assert.equal(scopeOf([]), "по всем оценкам");
  assert.match(scopeOf([2, 4]), /по оценкам 2, 4/);
});

test("порог помечен в коде как ПРЕДВАРИТЕЛЬНЫЙ, а не выдан за измеренный", () => {
  const src = readFileSync(new URL("../server/reviews-digest.js", import.meta.url), "utf8");
  assert.match(src, /ПРЕДВАРИТЕЛЬНОЕ/, "число выбрано рассуждением, и это обязано быть написано рядом с ним");
  assert.match(src, /ОПРОВЕРГ/, "опровергнутое замером предположение FR-015 записано в коде, а не молча заменено");
});
