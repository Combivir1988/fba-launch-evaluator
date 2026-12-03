// spec 030 — РАЗБОР ЧЕРЕЗ ЖИВОЙ МАРШРУТ, а не вызовом ядра.
//
// ПОЧЕМУ ЭТОТ ФАЙЛ ПОЯВИЛСЯ ТОЛЬКО СЕЙЧАС, И ЭТО ТРЕТИЙ РАЗ ОДНА И ТА ЖЕ ОШИБКА.
// В spec 029 все тесты звали `collect()` напрямую и подсовывали хранилище сами: ядро было
// исправно, проводка маршрута — дырой, и живой сбор записал ноль строк за $1.31. Здесь было
// ровно то же: `reviewsDigestStream` проверен со всех сторон, а маршрут `POST /api/reviews/digest`
// не вызывал НИ ОДИН тест. Владелец нажал кнопку на проде и сказал «не працює» — и доказать
// обратное было нечем.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { startApp } from "./helpers/app.js";

let T, H;

/** Тело функции до её закрывающей скобки.
 *  КОНЦЫ СТРОК ЗДЕСЬ — НЕ МЕЛОЧЬ. Прежний срез искал конец функции подстрокой с переводами
 *  строк и на файле с CRLF не находил НИЧЕГО: он молча растягивался до конца файла, и сторож
 *  читал чужие функции. Один раз это уже случилось — он упал на `if (!box) return;` из совсем
 *  другого места, то есть всё это время проверял не то, что обещает его название. */
function bodyOf(src, name) {
  const LF = String.fromCharCode(10), CR = String.fromCharCode(13);
  const fn = src.slice(src.indexOf("async function " + name));
  const lines = fn.split(LF);
  const end = lines.findIndex((x, k) => k > 0 && x.split(CR).join("") === "}");
  if (end < 0) throw new Error("не нашёл конца функции " + name + " — срез читал бы весь файл");
  return lines.slice(0, end).join(LF);
}

before(async () => {
  T = await startApp({});
  H = (await T.userWithSession({ login: "dg-user" })).headers;
  const store = (await import("../server/reviews-store.js")).createReviewsStore(T.db);
  for (const k of ["FAM1", "FAM2"]) {
    await store.saveSummary({
      asin: k, familyKey: k, brand: "B", title: "Товар " + k,
      totalRatings: 100, textReviews: 50, averageRating: 4.1,
      starShares: { 1: 6, 2: 4, 3: 8, 4: 13, 5: 69 }, customersSay: "сводка",
      aspects: [{ aspect_name: "Size(48)", positiv: "9", negativ: "39" }],
    }, "US");
    await store.saveReviews(Array.from({ length: 12 }, (_, i) => ({
      asin: k, familyKey: k, externalId: `${k}-RV${i}`, rating: (i % 5) + 1,
      title: "t" + i, body: "текст отзыва номер " + i,
    })), "US");
  }
});
after(async () => { await T.close(); });

/** Дождаться конца задачи тем же путём, каким её ждёт браузер. */
async function run(body) {
  const r = await T.call("POST", "/api/reviews/digest", H, body);
  const started = await r.json();
  assert.equal(r.status, 202, "маршрут обязан принять запрос: " + JSON.stringify(started));
  assert.ok(started.jobId, "маршрут обязан вернуть опознаватель задачи: " + JSON.stringify(started));
  for (let i = 0; i < 100; i++) {
    const j = await (await T.call("GET", "/api/jobs/" + started.jobId, H)).json();
    if (j.status === "done" || j.status === "error") return j;
    await new Promise((res) => setTimeout(res, 50));
  }
  throw new Error("задача не завершилась");
}

test("ПРОВОДКА МАРШРУТА: нажатие кнопки доводит разбор до базы", async () => {
  const j = await run({ familyKeys: ["FAM1", "FAM2"], ratings: [1, 2, 3, 4, 5], market: "US", analysisId: "an-dg-1", model: "m" });
  assert.equal(j.status, "done", "разбор не дошёл до конца: " + JSON.stringify(j.error || j));
  assert.ok(j.result.insights > 0, "утверждений ноль — значит через маршрут ничего не легло");

  // САМОЕ ВАЖНОЕ: разбор обязан быть ВИДЕН там же, откуда его читает экран.
  const d = await (await T.call("GET", "/api/reviews?market=US&asins=FAM1,FAM2", H)).json();
  assert.ok(d.nicheKey, "ответ обязан нести ключ набора — иначе экран не найдёт разбор");
  const mine = (d.insights || []).filter((x) => String(x.familyKey) === String(d.nicheKey));
  assert.ok(mine.length, "разбор лёг в базу, но экран его не видит: ровно дыра проводки, а не ядра");
  assert.ok(mine.some((x) => x.kind === "summary"), "связный вывод обязан доехать до экрана");
});

test("маршрут принимает и ОДИН товар (старая форма тела не ломается)", async () => {
  const j = await run({ familyKey: "FAM1", ratings: [1, 2, 3, 4, 5], market: "US", analysisId: "an-dg-2", model: "m" });
  assert.equal(j.status, "done", JSON.stringify(j.error || j));
});

test("товаров не указано — отказ ПОНЯТЕН, а не пустое молчание", async () => {
  const j = await run({ familyKeys: [], ratings: [1, 2], market: "US", analysisId: "an-dg-3", model: "m" });
  assert.equal(j.status, "error");
  assert.match(String(j.error?.message || ""), /не указаны товары/);
});

test("СТОРОЖ: кнопка разбора не имеет права вернуться МОЛЧА", () => {
  // Владелец нажал кнопку на проде и сказал «не працює». Маршрут и вызов модели оказались
  // исправны — молчать могла только проверка на клиенте. Причина отказа обязана быть названа:
  // кнопка, которая ничего не делает и ничего не говорит, читается как сломанная, и человек
  // жмёт её второй и третий раз.
  const src = readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  const body = bodyOf(src, "startReviewsDigest");
  const silent = body.split("\n").filter((l) => /^\s*if \(.*\)\s*return;\s*$/.test(l));
  assert.deepEqual(silent, [], "в запуске разбора остался молчаливый `return;`: " + silent.join(" | "));
  assert.match(body, /toast\(/, "отказ обязан быть сказан словами");
});

test("СТОРОЖ: разбор берёт оценки СОБРАННОГО, а не галочки закупки", () => {
  // Живой случай 2026-12-03: в базе 1★ 46 · 2★ 34 · 3★ 109 · 4★ 19 и НИ ОДНОЙ пятёрки.
  // Галочки управляют тем, что покупать дальше; разбор идёт по уже оплаченному. Взяв галочки,
  // разбор честно находил ноль отзывов и отказывался, а человек видел кнопку, которая не работает.
  const src = readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  const body = bodyOf(src, "startReviewsDigest");
  assert.ok(!/ratings:\s*RV\.stars\b/.test(body),
    "разбор снова берёт набор оценок из галочек закупки — это разные величины");
  assert.match(body, /RV\.data\?\.digest/, "набор обязан считаться по счётной картине собранного");
});

test("СОСТАВ РАЗБОРА — ВСЁ СОБРАННОЕ, А НЕ ТОВАРЫ С СОХРАНЁННЫМ ОБОБЩЕНИЕМ", () => {
  // ЖИВОЙ СЛУЧАЙ 2026-12-03, найден замером сразу после первого разбора на проде: в базе лежало
  // 208 отзывов по 14 товарам и ВСЕГО 5 обобщений — обобщения появляются только у товаров,
  // собранных уже после починки потери данных. Состав брался из обобщений, и разбор «по всему
  // собранному» посчитался по 46 отзывам из 208. Число 46 случайно совпало с числом
  // однозвёздочных, то есть ошибка выглядела правдоподобным объяснением.
  const src = readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  const body = bodyOf(src, "startReviewsDigest");
  assert.match(body, /RV\.data\?\.digest \|\| \[\]\)\.map\(\(x\) => x\.asin\)/,
    "состав обязан строиться по счётной картине собранного: она считается базой по самим отзывам");
  assert.ok(!/const keys = \[\.\.\.new Set\(\(RV\.data\?\.summaries/.test(body),
    "состав снова берётся только из сохранённых обобщений — товары, собранные раньше, выпадут молча");
});

test("КЛЮЧ РАЗБОРА И КЛЮЧ ПОКАЗА СЧИТАЮТСЯ ОДНИМ ПРАВИЛОМ (D16)", async () => {
  // Экран шлёт то, что у него есть, — опознаватели ВАРИАНТОВ из счётной картины (она группирует
  // по asin). Разбор же принадлежит набору КАРТОЧЕК. Если два конца считают ключ по-разному,
  // разбор ложится под одним ключом, а показ ищет под другим — и выглядит это как «разбор не
  // сохранился», хотя он в базе есть.
  const store = (await import("../server/reviews-store.js")).createReviewsStore(T.db);
  await store.saveReviews(Array.from({ length: 12 }, (_, i) => ({
    asin: "VAR9", familyKey: "FAM3", externalId: "V9-RV" + i, rating: (i % 4) + 1,
    title: "t" + i, body: "отзыв варианта номер " + i,
  })), "US");
  // Товар БЕЗ сохранённого обобщения: собран раньше, чем починка начала их сохранять.
  const before = await (await T.call("GET", "/api/reviews?market=US&asins=VAR9,FAM3", H)).json();
  assert.equal((before.summaries || []).length, 0, "обобщения у него нет — ровно живой случай");
  assert.ok((before.digest || []).some((x) => x.asin === "VAR9"), "а отзывы есть, и счётная картина их видит");

  // Шлём ровно то, что шлёт экран: опознаватель варианта.
  const j = await run({ familyKeys: ["VAR9"], ratings: [1, 2, 3, 4, 5], market: "US", analysisId: "an-dg-4", model: "m" });
  assert.equal(j.status, "done", JSON.stringify(j.error || j));
  assert.equal(j.result.reviewsUsed, 12, "отзывы товара без обобщения обязаны попасть в разбор");

  const after = await (await T.call("GET", "/api/reviews?market=US&asins=VAR9,FAM3", H)).json();
  const mine = (after.insights || []).filter((x) => String(x.familyKey) === String(after.nicheKey));
  assert.ok(mine.length, "разбор лёг под одним ключом, а показ ищет под другим: на экране его не будет");
});
