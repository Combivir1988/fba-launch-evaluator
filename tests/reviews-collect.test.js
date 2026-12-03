// spec 029 — ворота проводки и разбор ответа.
//
// Форма записей взята с ОПЛАЧЕННОЙ пробы 2026-12-03 (90 настоящих отзывов, 29 полей),
// но сами тексты и марки заменены: чужие отзывы незачем класть в публичный репозиторий.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { collect, buildInput, readQuota } from "../server/reviews.js";
import { parseReviews, personalLeaks, textShareFrom } from "../shared/reviews-parse.js";

const asin = (i) => "B0" + String(i).padStart(8, "0");
const row = (a, id, score, extra = {}) => ({
  ASIN: a, Brand: "Marka" + a.slice(-1), ProductTitle: "Товар " + a,
  ReviewId: id, ReviewScore: String(score) + ".0", ReviewDate: "2026-08-23",
  ReviewTitle: "Заголовок " + id, ReviewContent: "Текст отзыва " + id,
  Verified: "True", VariantASIN: a, Variant: ["Цвет: белый", "What's this?"],
  HelpfulVotes: 3, Images: [], ReviewCountry: "United States",
  ReviewUrl: "https://example.invalid/" + id,
  RatingTypeTotalReviewsCount: 433, TotalRatings: 2002, AverageRating: 4.3,
  StarDistribution: { 1: 6, 2: 4, 3: 8, 4: 13, 5: 69 },
  CustomersSay: "Покупатели хвалят качество", ReviewAspects: [{ aspect_name: "Quality(178)", positiv: "145", negativ: "33" }],
  Reviewer: null, ReviewerId: null, ReviewerProfileUrl: null,
  ...extra,
});

const niche = () => [
  { asin: asin(1), parentAsin: asin(1), isVariation: false, asinRevenue: 90000, asinSales: 900, reviews: 400, rating: 4.2 },
  { asin: asin(2), parentAsin: asin(1), isVariation: true, asinRevenue: 50000, asinSales: 500, reviews: 400, rating: 4.2 },
  { asin: asin(3), parentAsin: asin(3), isVariation: false, asinRevenue: 60000, asinSales: 600, reviews: 100, rating: 4.8 },
];

test("SC-001 — без подтверждения источник не вызывается НИ РАЗУ", async () => {
  let calls = 0;
  const fetcher = async () => { calls++; return { rows: [], status: "SUCCEEDED", actualUsd: 0, runRef: "" }; };
  const r = await collect({ asins: niche(), selected: [asin(1)], ratings: [1, 2], cap: 30, confirmed: false, fetcher });
  assert.equal(calls, 0, "подтверждения не было — платить не за что");
  assert.equal(r.ok, false);
  assert.match(r.reason, /подтвержд/i);
  assert.ok(r.estimate.usd > 0, "но сумму человек уже видит");
});

test("SC-001 — пустой выбор: источник не вызывается и говорить не о чем", async () => {
  let calls = 0;
  const r = await collect({ asins: niche(), selected: [], ratings: [1], cap: 30, confirmed: true, fetcher: async () => { calls++; } });
  assert.equal(calls, 0);
  assert.equal(r.ok, false);
});

test("SC-013 — выбор двух вариантов одной карточки даёт ОДИН товар в платном запросе", async () => {
  let input = null, calls = 0;
  const fetcher = async (i) => { calls++; input = i; return { rows: [row(asin(1), "r1", 5)], status: "SUCCEEDED", actualUsd: 0.04, runRef: "x" }; };
  await collect({ asins: niche(), selected: [asin(1), asin(2)], ratings: [1, 2, 3, 4, 5], cap: 30, confirmed: true, fetcher });
  assert.equal(calls, 1);
  assert.deepEqual(input.ASIN_or_URL, [asin(1)], "второй вариант той же карточки в запрос не уходит");
});

test("по ОДНОМУ значению каждого фильтра: умолчание источника дороже нашего выбора", () => {
  const i = buildInput({ asins: [asin(1)], ratings: [1, 2], cap: 30, market: "US" });
  assert.deepEqual(i.filter_by_ratings, ["one_star", "two_star"], "запрашиваем ровно выбранные оценки");
  assert.deepEqual(i.filter_by_verified_purchase_only, ["all_reviews"]);
  assert.deepEqual(i.filter_by_mediaType, ["all_contents"]);
  assert.equal(i.unique_only, true);
  assert.equal(i.include_personal_data, false, "GDPR: личные данные не запрашиваются никогда");
  // «все звёзды» одним значением допустимо ТОЛЬКО когда выбраны все пять
  assert.deepEqual(buildInput({ asins: [asin(1)], ratings: [1, 2, 3, 4, 5], cap: 30 }).filter_by_ratings, ["all_stars"]);
});

test("разбор: служебный вариант выброшен, типы приведены, дубли отсечены", () => {
  const rows = [row(asin(1), "r1", 5), row(asin(1), "r1", 5), row(asin(1), "r2", 2)];
  const p = parseReviews(rows);
  assert.equal(p.reviews.length, 2, "повтор одного и того же отзыва не удваивается");
  assert.equal(p.reviews[0].variant, "Цвет: белый", "служебный элемент списка вариантов выброшен");
  assert.equal(p.reviews[0].rating, 5);
  assert.equal(p.reviews[0].verified, true);
  assert.equal(p.products.length, 1);
  assert.equal(p.products[0].textReviews, 433, "число отзывов С ТЕКСТОМ — отсюда уточняется поправка");
  assert.equal(p.products[0].collected, 2);
});

test("разбор: отбор по оценке НА НАШЕЙ стороне — источник может вернуть лишнее, и оно уже оплачено", () => {
  const rows = [row(asin(1), "r1", 5), row(asin(1), "r2", 2), row(asin(1), "r3", 1)];
  const p = parseReviews(rows, { ratings: [1, 2] });
  assert.deepEqual(p.reviews.map((x) => x.rating).sort(), [1, 2]);
});

test("SC-003 — личные данные: пусто пропускаем, заполненное НАЗЫВАЕМ поимённо", () => {
  assert.deepEqual(personalLeaks([row(asin(1), "r1", 5)]), [], "проба: пусты в 90 записях из 90");
  const leaked = row(asin(1), "r2", 4, { Reviewer: "Иван", ReviewerProfileUrl: "https://example.invalid/u" });
  assert.deepEqual(personalLeaks([leaked]).sort(), ["Reviewer", "ReviewerProfileUrl"]);
});

test("поправка уточняется ПОПУТНО, без отдельных трат", () => {
  const p = parseReviews([row(asin(1), "r1", 5)]);
  const t = textShareFrom(p.products, { [asin(1)]: 1946 });
  assert.ok(t && t.share > 0.2 && t.share < 0.3, `замер пробы: 433 из 1946 ≈ 0,22, получено ${t?.share}`);
  assert.equal(t.samples, 1);
  assert.equal(textShareFrom([], {}), null, "нечего считать — не выдумываем");
});

test("карточка без отзывов — это НЕ ошибка, и остальные не теряются", async () => {
  const fetcher = async () => ({ rows: [row(asin(1), "r1", 5)], status: "SUCCEEDED", actualUsd: 0.04, runRef: "x" });
  const marks = [];
  const store = {
    fresh: async () => new Map(),
    openFetch: async () => "f1",
    markItem: async (_f, a, s) => marks.push([a, s]),
    saveReviews: async (l) => l.length,
    // spec 030: сохранение обобщения зовётся СТРОГО, без `?.` — хранилище без него обязано падать
    // громко, а не терять оплаченное молча (урок $1.31 из spec 029).
    saveSummary: async () => ({ id: "s1", aspects: 0, skipped: [] }),
    closeFetch: async () => {},
  };
  const r = await collect({ asins: niche(), selected: [asin(1), asin(3)], ratings: [1, 2, 3, 4, 5], cap: 30, confirmed: true, fetcher, store });
  assert.equal(r.ok, true);
  assert.deepEqual(marks.find((m) => m[0] === asin(3)), [asin(3), "empty"], "вторая карточка — «отзывов нет», не ошибка");
  assert.deepEqual(marks.find((m) => m[0] === asin(1)), [asin(1), "ok"]);
});

test("свежесобранное не оплачивается повторно", async () => {
  let calls = 0;
  const store = {
    fresh: async () => new Map([[asin(1), new Date()]]),
    openFetch: async () => "f1", markItem: async () => {}, saveReviews: async () => 0,
    saveSummary: async () => ({ id: "s1", aspects: 0, skipped: [] }), closeFetch: async () => {},
  };
  const r = await collect({ asins: niche(), selected: [asin(1)], ratings: [1], cap: 30, confirmed: true, store, fetcher: async () => { calls++; } });
  assert.equal(calls, 0, "всё выбранное уже собрано и свежо — платить не за что");
  assert.equal(r.nothingToPay, true);
  assert.equal(r.cached, 1);
});


/** СТОРОЖ, НАПИСАННЫЙ НА СОБСТВЕННУЮ ОШИБКУ 2026-12-03, И ОНА СТОИЛА ДЕНЕГ.
 *  `reviewsStream` принимает хранилище третьим аргументом и при его отсутствии МОЛЧА
 *  ничего не сохраняет: `const store = deps.store || null`. В маршруте хранилище не передали —
 *  живой сбор прошёл, $1.31 списались, в базе осталось НОЛЬ строк, и ни один тест этого не поймал,
 *  потому что все тесты зовут collect() напрямую и подсовывают хранилище сами.
 *  Тест читает проводку, а не поведение, и это сознательно: поведение здесь проверяется
 *  только настоящей базой, а дыра была именно в одной строке маршрута. */
test("маршрут сбора передаёт хранилище — иначе собранное пропадает молча", () => {
  const SRV = readFileSync(new URL("../server/index.js", import.meta.url), "utf8");
  const i = SRV.indexOf("reviewsStream(");
  assert.ok(i > 0, "запуск сбора на месте");
  const call = SRV.slice(i, i + 400);
  assert.ok(/store:\s*reviewsStore/.test(call), "в reviewsStream обязано уходить store: reviewsStore — без него собранное никуда не записывается");
  assert.ok(SRV.includes("createReviewsStore"), "и само хранилище обязано быть создано");
});


// ---------- Остаток квоты ----------

test("остаток квоты читается со счёта аккаунта и считается вычитанием", async () => {
  let seen = null;
  const fetchImpl = async (url, opts) => { seen = { url, auth: opts.headers.Authorization }; return {
    ok: true, json: async () => ({ data: { current: { monthlyUsageUsd: 1.8781709 }, limits: { maxMonthlyUsageUsd: 5 } } }),
  }; };
  const q = await readQuota("КЛЮЧ", { fetchImpl });
  assert.deepEqual(q, { usedUsd: 1.88, capUsd: 5, leftUsd: 3.12 });
  assert.match(seen.url, /\/users\/me\/limits$/, "читается счётчик аккаунта, а не запускается прогон");
  assert.ok(!/runs|acts/.test(seen.url), "ни одного платного запуска");
});

test("источник ответил отказом или бессмыслицей — остаток НЕИЗВЕСТЕН, а не ноль", async () => {
  const no = await readQuota("КЛЮЧ", { fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({}) }) });
  assert.equal(no, null, "отказ источника не превращается в ноль остатка");
  const junk = await readQuota("КЛЮЧ", { fetchImpl: async () => ({ ok: true, json: async () => ({ data: {} }) }) });
  assert.equal(junk, null, "непонятный ответ тоже не превращается в ноль");
});

// ======================================================================================
// ЖИВОЙ СЛУЧАЙ 2026-12-03, 15:44 — ПРОГОН «УСПЕШЕН», А СОБРАНО НОЛЬ, И ЭТО СТОИТ МЕСЯЦА.
//
// Источник отработал со статусом SUCCEEDED, списал стартовые $0.03 и отдал НОЛЬ записей по всем
// семи карточкам: в его журнале «Risk control page detected (redirected to login/captcha)» и
// ложное «this product does not exist» про ASIN, с которого восемью часами раньше собрали
// тридцать отзывов. То есть источник НЕ РАЗЛИЧАЕТ «товара нет» и «Amazon меня не пустил».
//
// Цена этой записи — не три цента, а ТРИДЦАТЬ ДНЕЙ: `fresh()` смотрит только на статус прогона
// и ни разу не спрашивает, легло ли что-нибудь в базу. Запись `done` с нулём отзывов объявляет
// карточки собранными на месяц, и следующее нажатие честно ответит «платить не за что» — при
// пустой базе. Ровно тот род дефекта, против которого написана вся эта спецификация.
// ======================================================================================

test("пусто у ВСЕХ карточек — прогон НЕ считается сбором и карточки не становятся свежими", async () => {
  const closed = [];
  const store = {
    fresh: async () => new Map(),
    openFetch: async () => "f1", markItem: async () => {}, saveReviews: async () => 0,
    saveSummary: async () => ({ id: "s1", aspects: 0, skipped: [] }),
    closeFetch: async (_id, v) => closed.push(v),
  };
  // источник отвечает УСПЕХОМ и пустотой — ровно как 2026-12-03
  const fetcher = async () => ({ rows: [], status: "SUCCEEDED", actualUsd: 0.03, runRef: "r" });
  const r = await collect({ asins: niche(), selected: [asin(1), asin(3)], ratings: [1, 2, 3], cap: 30, confirmed: true, fetcher, store });

  assert.equal(r.nothingReturned, true, "ноль по всем карточкам — это отказ источника, и назвать его надо");
  assert.equal(r.emptyCards, 2);
  assert.equal(closed.length, 1);
  assert.notEqual(closed[0].status, "done",
    "статус `done` объявил бы эти карточки собранными на 30 дней вперёд — при нулевой базе");
  assert.ok(closed[0].failReason && /ноль отзывов/.test(closed[0].failReason),
    "причина обязана быть названа: иначе через неделю никто не поймёт, почему прогон не состоялся");
  assert.equal(r.actualUsd, 0.03, "деньги за запуск всё равно ушли, и это показывается");
});

test("пусто у ЧАСТИ карточек — это нормальная жизнь, и прогон состоялся", async () => {
  const closed = [];
  const store = {
    fresh: async () => new Map(),
    openFetch: async () => "f1", markItem: async () => {}, saveReviews: async (l) => l.length,
    saveSummary: async () => ({ id: "s1", aspects: 0, skipped: [] }),
    closeFetch: async (_id, v) => closed.push(v),
  };
  const fetcher = async () => ({ rows: [row(asin(1), "r1", 5)], status: "SUCCEEDED", actualUsd: 0.1, runRef: "r" });
  const r = await collect({ asins: niche(), selected: [asin(1), asin(3)], ratings: [1, 2, 3, 4, 5], cap: 30, confirmed: true, fetcher, store });
  assert.equal(r.nothingReturned, false, "у товара может не быть отзывов выбранных оценок — это не отказ источника");
  assert.equal(r.emptyCards, 1);
  assert.equal(closed[0].status, "done");
});
