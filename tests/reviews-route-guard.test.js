// spec 030 — СТОРОЖ ПРОВОДКИ МАРШРУТА. Читает ИСХОДНИК, а не зовёт ядро.
//
// ПОЧЕМУ ЭТОТ ФАЙЛ СУЩЕСТВУЕТ. В spec 029 все тесты звали collect() напрямую и подсовывали
// хранилище сами — то есть проверяли ядро и ни разу проводку. В маршруте хранилище не передали,
// `reviewsStream` взял `deps.store || null` и МОЛЧА не записал ничего: живой сбор отработал,
// квота ушла на $1.31, а в базе остался ноль строк. Те отзывы не восстановить, их нигде нет.
//
// Сторож читает ровно те строки, на которых это и сломалось.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const INDEX = readFileSync(new URL("../server/index.js", import.meta.url), "utf8");
const STORE = readFileSync(new URL("../server/reviews-store.js", import.meta.url), "utf8");
const COLLECT = readFileSync(new URL("../server/reviews.js", import.meta.url), "utf8");

test("маршрут сбора ПЕРЕДАЁТ хранилище — иначе собранное молча никуда не ляжет", () => {
  const line = INDEX.split(/\r?\n/).find((l) => l.includes("reviewsStream("));
  assert.ok(line, "маршрут сбора пропал");
  assert.match(line, /store:\s*reviewsStore/,
    "в reviewsStream не передано хранилище: прогон пройдёт, деньги спишутся, а в базе будет ноль строк — ровно случай 2026-12-03");
});

test("маршрут чтения отдаёт ОБОБЩЕНИЕ, а не только счётную картину", () => {
  assert.match(INDEX, /reviewsStore\.summaryByAsins\(/,
    "GET /api/reviews не читает обобщение: оно будет лежать в базе и никому не показываться — это ровно вторая дыра spec 029");
  assert.match(INDEX, /summary: safeSummary, digest, summaries, niche, quota, nicheKey,/,
    "обобщение и свод по нише обязаны уезжать в ответе рядом с digest (summary идёт через редакцию причины неудачи, spec 031)");
  assert.match(INDEX, /insights: \[\.\.\.insights, \.\.\.nicheInsights\]/,
    "разбор по ВСЕМУ сбору лежит под отдельным ключом и обязан уезжать тем же ответом — иначе он есть в базе и невидим на экране");
  assert.match(INDEX, /app\.get\("\/api\/reviews\/aspect"/,
    "отзывы по признаку обязаны искаться НА СЕРВЕРЕ: отдай мы тексты браузеру ради фильтрации, SC-011 была бы нарушена ровно тем способом, против которого написана");
  assert.match(INDEX, /app\.get\("\/api\/reviews\/texts"/,
    "тексты отзывов обязаны подтягиваться отдельным запросом: в обычной разметке их нет вовсе (SC-011)");
});

test("сбор ЗОВЁТ сохранение обобщения, а не только отзывов", () => {
  assert.match(COLLECT, /store\s*\?\s*await store\.saveSummary\(/,
    "collect() не сохраняет обобщение — ворота SC-001 держались бы только на памяти исполнителя");
  assert.match(COLLECT, /familyOf/,
    "ключ родства обязан строиться из тех же families(), которыми считали оплату (D16)");
});

test("хранилище ищет обобщение И по ключу родства, И по ASIN (D16)", () => {
  assert.match(STORE, /family_key = ANY\(\$2\) OR asin = ANY\(\$2\)/,
    "поиск только по оплаченному ASIN осиротит запись при смене представителя карточки");
  assert.match(STORE, /asin = ANY\(\$2\) OR family_key = ANY\(\$2\)/,
    "та же починка нужна ОТЗЫВАМ первого выпуска, а не только обобщению");
});

test("отзыв сохраняется ВМЕСТЕ с ключом родства", () => {
  assert.match(STORE, /INSERT INTO review \(id, asin, family_key, market/,
    "без family_key в INSERT колонка миграции 009 осталась бы равной asin навсегда");
});
