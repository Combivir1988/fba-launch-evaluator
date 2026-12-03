// spec 030, правка владельца 2026-12-03: разбор моделью — ОДИН НА ВЕСЬ СБОР, плюс отзывы
// по признаку. Ворота на оба куска: ключ набора и поиск по словам.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { nicheKeyOf, buildDigestInput, insightsFromModel, DIGEST_SCHEMA } from "../server/reviews-digest.js";
import { aspectWords, matchAspect } from "../server/reviews-aspect-search.js";

test("ключ набора ДЕТЕРМИНИРОВАН: тот же состав — тот же ключ, иной порядок — тот же ключ", () => {
  const a = nicheKeyOf(["FAM2", "FAM1", "FAM3"]);
  const b = nicheKeyOf(["fam1", "fam3", "fam2"]);
  assert.equal(a, b, "иначе повторный разбор не замещал бы прежний, а копился рядом с ним");
  assert.notEqual(a, nicheKeyOf(["FAM1", "FAM2"]),
    "другой состав обязан дать другой ключ: разбор по трём товарам, выданный за разбор по двум, — это неправда");
  assert.ok(a.startsWith("NICHE:"), "ключ набора обязан быть отличим от ключа родства товара");
  assert.equal(nicheKeyOf([]), "", "пустой набор ключа не имеет — и запускать по нему нечего");
});

test("набор из ОДНОГО товара — ключ равен его ключу родства", () => {
  assert.equal(nicheKeyOf(["FAM1"]), "FAM1",
    "синтетический опознаватель для единственного товара прятал бы очевидное и ломал бы прежние разборы");
});

test("вход модели складывает признаки ПОПЕРЁК товаров, а не отдаёт ей восемь списков", () => {
  const products = [
    { asin: "A1", aspects: [{ name_raw: "Size", positive: 9, negative: 39 }] },
    { asin: "A2", aspects: [{ name_raw: "Size", positive: 1, negative: 5 }, { name_raw: "Quality", positive: 10, negative: 2 }] },
  ];
  const rows = Array.from({ length: 12 }, (_, i) => ({ id: "R" + i, rating: 2, title: "", body: "мал" }));
  const { payload } = buildDigestInput(products, rows, { ratings: [1, 2, 3, 4, 5] });
  assert.equal(payload.products.length, 2, "в модель уходит весь набор товаров");
  const size = payload.aspects.find((x) => x.nameRaw === "Size");
  assert.deepEqual([size.positive, size.negative], [10, 44],
    "признаки складываются нами: складывать числа модели не доверено ни в одном месте этого файла");
});

test("СВЯЗНЫЙ ВЫВОД ПРОВЕРЯЕТСЯ ТЕМ ЖЕ ПРАВИЛОМ, ЧТО И ПЕРЕЧЕНЬ (SC-002)", () => {
  const given = [{ id: "R1" }, { id: "R2" }];
  const out = insightsFromModel({
    summary: [
      { text: "Фраза без опоры.", reviewIds: ["ВЫДУМКА"] },
      { text: "Чаще всего жалуются на размер.", reviewIds: ["R1", "R2"] },
    ],
    claims: [{ text: "Мал на два сантиметра", reviewIds: ["R1"] }],
    praise: [],
  }, given, { ratings: [1, 2, 3, 4, 5], model: "test" });

  const sum = out.insights.filter((x) => x.kind === "summary");
  assert.equal(sum.length, 1, "гладкая фраза без существующих отзывов выбрасывается так же целиком, как выдуманное утверждение");
  assert.equal(sum[0].support, 2, "число отзывов под фразой считаем МЫ, как длину проверенного списка");
  assert.equal(out.insights[0].kind, "summary", "связный вывод идёт первым: это ответ, а перечень — его разбивка");
  assert.ok(DIGEST_SCHEMA.required.includes("summary"), "схема ответа обязана требовать связный вывод");
});

test("база допускает третий вид строки и ТРЕБУЕТ опоры под ним", () => {
  const sql = readFileSync(new URL("../server/db/migrations/010_niche_digest.sql", import.meta.url), "utf8");
  assert.match(sql, /kind IN \('claim', 'praise', 'summary'\)/, "связный вывод обязан иметь право лечь в базу");
  const m9 = readFileSync(new URL("../server/db/migrations/009_review_summary.sql", import.meta.url), "utf8");
  assert.match(m9, /CHECK \(support > 0\)/,
    "правило «без отзывов под выводом вывода нет» держит база, и оно действует и на связный вывод — иначе красивый абзац без опоры лёг бы молча");
});

// ======================================================================================
// ОТЗЫВЫ ПО ПРИЗНАКУ. Это НАШ поиск по словам, а не разметка источника.
// ======================================================================================

test("слова признака берутся из его же названия — незнакомый признак работает без правки кода", () => {
  assert.deepEqual(aspectWords("Durability").includes("durability"), true);
  assert.deepEqual(aspectWords("Wobbliness"), ["wobbliness"],
    "признак, которого нет в таблице синонимов, ищется своим же названием, а не выпадает из показа");
  assert.ok(aspectWords("Value for money").includes("price"),
    "никто не пишет в отзыве «value for money» — таблица нужна ровно там, где название и слово покупателя расходятся");
  assert.ok(!aspectWords("Value for money").includes("for"), "служебные слова ищут что угодно");
});

test("ГРАНИЦА СЛОВА ОБЯЗАТЕЛЬНА: «fit» не находится внутри «benefit»", () => {
  // Та же ошибка, что бренд MET внутри helmet в spec 023: подборка набирается отзывами ни о чём,
  // и выглядит это как работающий поиск.
  const rows = [
    { external_id: "A", rating: 5, title: "", body: "The main benefit is the color" },
    { external_id: "B", rating: 1, title: "", body: "It does not fit my sink" },
  ];
  const r = matchAspect(rows, "Compatibility");
  assert.deepEqual(r.matched.map((x) => x.external_id), ["B"]);
});

test("первыми идут ЖАЛОБЫ: искали «что сломано»", () => {
  const rows = [
    { external_id: "H", rating: 5, title: "", body: "great size" },
    { external_id: "L", rating: 1, title: "", body: "wrong size" },
    { external_id: "M", rating: 3, title: "", body: "size is odd" },
  ];
  const r = matchAspect(rows, "Size");
  assert.deepEqual(r.matched.map((x) => x.external_id), ["L", "M", "H"]);
  assert.equal(r.scanned, 3, "сколько отзывов просмотрено — часть ответа: экран обязан сказать, что выборка НАША, а не источника");
});

test("ничего не нашлось — это НЕ значит «проблемы нет», и поиск отдаёт свои слова", () => {
  const r = matchAspect([{ external_id: "A", rating: 5, title: "", body: "nice" }], "Leakage");
  assert.equal(r.matched.length, 0);
  assert.ok(r.words.includes("leak"), "слова поиска уезжают наружу, чтобы человек видел, ЧЕМ искали");
});

test("словарь поиска лежит ВНЕ shared/ — одно слово не должно стоить пересчёта статистики", () => {
  const src = readFileSync(new URL("../server/reviews-aspect-search.js", import.meta.url), "utf8");
  assert.match(src, /НАШ ПОИСК|поиск по словам/i,
    "граница («это не разметка источника») обязана быть записана рядом с кодом, а не только на экране");
});
