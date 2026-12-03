// spec 030 — ВОРОТА SC-011 (тексты отзывов только по явному действию) и сторож CSS.
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
//
// SC-011 проверяется СОДЕРЖИМЫМ разметки, а не наличием кода.
//
// Отдельный сторож читает public/css/app.css и падает, если класс, на котором держится скрытие,
// в нём не объявлен. ПРЕЦЕДЕНТ ОБЯЗАТЕЛЕН К ПАМЯТИ: в spec 025 и в spec 029 разметка ставила класс,
// которого в css не было, тест смотрел в jsdom и докладывал, что всё хорошо — jsdom css НЕ ПРИМЕНЯЕТ,
// и видимость им не проверяется вообще. Оба раза ошибку нашёл господарь на живом экране.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { entryFixture } from "./helpers/entry-fixture.js";
import { compute } from "../shared/compute.js";

const RENDER = readFileSync(new URL("../public/js/render.js", import.meta.url), "utf8");
const LABELS = readFileSync(new URL("../public/js/reviews-labels.js", import.meta.url), "utf8");
// словарь — отдельный классический скрипт, он же подключён в public/index.html
new Function(LABELS)();
const CSS = readFileSync(new URL("../public/css/app.css", import.meta.url), "utf8");

/** Настоящий текст отзыва — ровно его и ищем в разметке. */
const SECRET = "Тарелка оказалась на два сантиметра меньше, чем в описании";

const DATA = {
  summary: null,
  digest: [],
  quota: null,
  // ФОРМА — РОВНО ТА, ЧТО ОТДАЁТ `GET /api/reviews`: строки базы, snake_case, как и у digest.
  // Первая редакция этой фикстуры была в camelCase, и ворота прошли ПО СЛУЧАЙНОСТИ: числа
  // назывались одинаково в обеих формах, а название признака просто не выводилось.
  summaries: [{
    family_key: "TESTASIN01", asin: "TESTASIN01", brand: "TestBrand", product_title: "Товар TESTASIN01",
    total_ratings: 2002, text_reviews: 433, average_rating: 4.3,
    star_shares: { 1: 6, 2: 4, 3: 8, 4: 13, 5: 69 },
    customers_say: "Customers find the dishware set to be of good quality.",
    fetched_at: "2026-12-03T09:45:00.000Z",
    aspects: [
      { name_raw: "Size", mentions: 48, positive: 9, negative: 39 },
      { name_raw: "Quality", mentions: 178, positive: 145, negative: 33 },
    ],
  }],
  niche: [
    { nameRaw: "Size", mentions: 48, positive: 9, negative: 39, cards: 1, badShare: 39 / 48 },
    { nameRaw: "Quality", mentions: 178, positive: 145, negative: 33, cards: 1, badShare: 33 / 178 },
  ],
  // В фикстуре утверждению НАРОЧНО приложены тексты отзывов: показ обязан их проигнорировать,
  // даже если они каким-то путём окажутся рядом. Проверка «сервер их не отдаёт» — отдельная.
  insights: [{
    familyKey: "TESTASIN01", kind: "claim", text: "Размер меньше заявленного", support: 2,
    reviewIds: ["RV001", "RV002"], ratings: [1, 2, 3, 4, 5], reviewsUsed: 60,
    reviews: [{ id: "RV001", rating: 1, title: "Мал", body: SECRET }],
  }],
};

function draw(opts = {}) {
  const dom = new JSDOM(`<!doctype html><html><body><div id="d"></div></body></html>`, { pretendToBeVisual: true, runScripts: "outside-only" });
  const w = dom.window; w.matchMedia = () => ({ matches: false }); w.HTMLCanvasElement.prototype.getContext = () => ({});
  class Chart { constructor() { } destroy() { } } Chart.defaults = { color: "", borderColor: "", font: {}, plugins: { legend: { labels: {} } } }; w.Chart = Chart;
  w.eval(LABELS);
  w.eval(RENDER);
  const a = entryFixture(); a.results = compute(a);
  const el = w.document.getElementById("d");
  w.FBARender.render(el, a, { static: false, reviewsData: DATA, ...opts });
  return el;
}

test("ВОРОТА SC-011: при обычном показе в разметке НИ ОДНОГО текста отзыва", () => {
  const el = draw();
  assert.ok(!el.innerHTML.includes(SECRET),
    "текст отзыва попал в разметку при обычном показе раздела. Тексты показываются ТОЛЬКО по явному действию человека (FR-027a): закрыл — и раздел снова числовой");
});

test("ВОРОТА SC-011: обобщение ПОКАЗАНО — иначе проверка проходит просто потому, что раздела нет", () => {
  const el = draw();
  const box = el.querySelector(".rv-summary");
  assert.ok(box, "блок обобщения (.rv-summary) обязан быть нарисован: без него SC-011 проходит по пустому месту, а не по правилу");
  const txt = box.textContent;
  assert.ok(/ругают/i.test(txt), "в блоке обязано быть слово «ругают» — это и есть ответ на вопрос «что сломано»");
  assert.ok(/\b39\b/.test(txt), "число «ругают» по признаку Size обязано быть именно в этом блоке");
  assert.ok(!/карточк/i.test(txt), "на экране — «товар», а не «карточка» (D18, решение владельца 2026-12-03)");

  // ИМЕНА ПРИЗНАКОВ ПЕРЕВЕДЕНЫ, И ЭТО ПРОВЕРЯЕТСЯ ОТДЕЛЬНО. Без этой проверки ворота проходили
  // по одним числам: при неверной форме данных название просто не выводилось, а числа совпадали.
  assert.ok(/Размер/.test(txt), "признак Size обязан быть показан по-русски — словарь лежит вне shared/ (D7)");
  assert.ok(/Качество/.test(txt), "признак Quality обязан быть показан по-русски");
  assert.ok(/81\s*%/.test(txt), "доля недовольных по признаку Размер (39 из 48) обязана быть названа числом");
});

test("незнакомый признак показывается как прислал источник, а не выдумывается", () => {
  const el = draw();
  assert.ok(!/Scratch-resistant/.test(el.textContent), "в этой фикстуре такого признака нет");
  const RL = globalThis.RVLABELS;
  assert.ok(RL, "словарь обязан быть загружен тестом");
  assert.equal(RL.label("Выдуманный"), "Выдуманный", "незнакомое имя остаётся как есть: догадка выглядит на экране так же, как перевод, и проверить её некому");
  assert.equal(RL.known("Выдуманный"), false);
  assert.equal(RL.label("Size"), "Размер");
});

test("СТОРОЖ CSS: класс, на котором держится скрытие текстов, ОБЪЯВЛЕН в app.css", () => {
  const m = RENDER.match(/class="(rv-texts[a-z-]*)"/);
  assert.ok(m, "в разметке обобщения обязан быть класс вида rv-texts, на котором держится скрытие");
  const cls = m[1];
  assert.ok(new RegExp("\\." + cls + "\\b").test(CSS),
    `класс .${cls} ставится в разметке, но в public/css/app.css НЕ ОБЪЯВЛЕН. ` +
    `jsdom css не применяет, поэтому разметочный тест этого не ловит — ровно так прошли мимо ошибки в spec 025 и в spec 029.`);
});

test("ВОРОТА SC-005: обобщение не едет в снимок — ни в публичную ссылку, ни в скачанный HTML", () => {
  const el = draw({ static: true });
  const html = el.innerHTML;
  assert.ok(!html.includes(SECRET), "текст отзыва не едет в снимок");
  assert.ok(!html.includes("Customers find the dishware set"), "сводка мнений источника не едет в снимок");
  assert.ok(!/ругают/i.test(el.textContent), "признаки не едут в снимок (FR-024)");
});

test("FR-004 (T041a): рядом с обобщением показана ДАТА его получения", () => {
  const txt = draw().querySelector(".rv-summary").textContent;
  assert.ok(/2026-12-03/.test(txt),
    "дата получения обобщения не показана: поле fetched_at в базе есть с первой задачи, а показать его не просила ни одна — дыра, найденная сверкой артефактов. Товар меняется, и число без даты через полгода врёт молча");
});

test("D7: словарь перевода лежит ВНЕ shared/ — иначе одно слово обесценивает всю статистику", () => {
  const { existsSync, readdirSync } = require("node:fs");
  assert.ok(existsSync(new URL("../public/js/reviews-labels.js", import.meta.url)), "словарь обязан лежать в public/js");
  const inShared = readdirSync(new URL("../shared/", import.meta.url)).filter((f) => /label|словар/i.test(f));
  assert.deepEqual(inShared, [],
    "словарь перевода оказался в shared/: признак версии методики — sha256 по всем файлам shared/*.js, и добавление одного названия через год сделало бы устаревшими все сохранённые итоги статистики ради перевода, который ни на одно число не влияет");
});

test("FR-011 (T041): товар без признаков говорит это СЛОВАМИ, а не показывает пустое место", () => {
  const bare = JSON.parse(JSON.stringify(DATA));
  bare.summaries[0].aspects = [];
  bare.summaries[0].customers_say = null;
  bare.niche = [];
  const el = draw({ reviewsData: bare });
  const txt = el.querySelector(".rv-summary").textContent;
  assert.match(txt, /не прислал/, "отсутствие признаков обязано быть названо, а не промолчано");
  assert.match(txt, /Признаков по нише нет/, "пустой свод по нише тоже обязан сказать это словами");
});

test("FR-022 (T045): признак у ОДНОГО товара помечен и не подан как свойство ниши", () => {
  const one = JSON.parse(JSON.stringify(DATA));
  one.niche = [
    { nameRaw: "Thickness", mentions: 4, positive: 0, negative: 4, cards: 1, badShare: 1 },
    { nameRaw: "Size", mentions: 48, positive: 9, negative: 39, cards: 2, badShare: 39 / 48 },
  ];
  const txt = draw({ reviewsData: one }).querySelector(".rv-summary").textContent;
  assert.match(txt, /у одного товара/, "встреченный у одного товара признак обязан быть помечен");
  assert.match(txt, /товаров\s*2/, "у остальных названо число товаров");
});

test("SC-003 на экране: разбор по 1–2★ ПРЯМО называет себя разбором недовольных", () => {
  const angry = JSON.parse(JSON.stringify(DATA));
  angry.insights[0].ratings = [1, 2];
  const txt = draw({ reviewsData: angry }).querySelector(".rv-ins").textContent;
  assert.match(txt, /недовольн/i,
    "разбор по 1–2★ обязан сказать это словами, а не выдавать себя за картину по товару целиком");

  const all = draw().querySelector(".rv-ins").textContent;
  assert.ok(!/недовольн/i.test(all), "разбор по всем оценкам так называться не вправе — иначе подпись не значит ничего");
  assert.match(all, /отзывов в разборе\s*60/, "число отзывов, по которым посчитан разбор, названо");
});

test("FR-013: у КАЖДОГО утверждения на экране названо число отзывов за ним", () => {
  const txt = draw().querySelector(".rv-ins").textContent;
  assert.match(txt, /отзывов за выводом:\s*2/, "вывод без названного числа отзывов — это пересказ, которому нельзя возразить");
});

test("FR-017 (T061): добрали отзывов — разбор помечен устаревшим, но НЕ СТЁРТ", () => {
  const d = JSON.parse(JSON.stringify(DATA));
  d.insights[0].reviewsUsed = 30;
  d.digest = [{ asin: "TESTASIN01", n: 60, avg_rating: 4.3, r5: 40, r4: 10, r3: 5, r2: 3, r1: 2, verified: 60, with_text: 60, first_at: "2026-01-01", last_at: "2026-12-01" }];
  const txt = draw({ reviewsData: d }).querySelector(".rv-ins").textContent;
  assert.match(txt, /оставлен на месте/, "прежний разбор не стирается — об этом сказано прямо");
  assert.match(txt, /Размер меньше заявленного/, "сам разбор остался на экране");
});

test("FR-012: товар без разбора предлагает его сделать и объясняет, зачем", () => {
  const d = JSON.parse(JSON.stringify(DATA));
  d.insights = [];
  const box = draw({ reviewsData: d }).querySelector(".rv-ins");
  assert.match(box.textContent, /не говорит, ЧТО именно не так/,
    "признак называет тему, а не содержание — человеку надо объяснить, что даст разбор");
  assert.ok(box.querySelector('[data-action="reviews-digest"]'), "кнопка разбора обязана быть");
});
