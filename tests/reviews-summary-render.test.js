// spec 030 — ВОРОТА SC-011 (тексты отзывов только по явному действию) и сторож CSS.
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
const CSS = readFileSync(new URL("../public/css/app.css", import.meta.url), "utf8");

/** Настоящий текст отзыва — ровно его и ищем в разметке. */
const SECRET = "Тарелка оказалась на два сантиметра меньше, чем в описании";

const DATA = {
  summary: null,
  digest: [],
  quota: null,
  summaries: [{
    familyKey: "TESTASIN01", asin: "TESTASIN01", brand: "TestBrand", productTitle: "Товар TESTASIN01",
    totalRatings: 2002, textReviews: 433, averageRating: 4.3,
    starShares: { 1: 6, 2: 4, 3: 8, 4: 13, 5: 69 },
    customersSay: "Customers find the dishware set to be of good quality.",
    fetchedAt: "2026-12-03T09:45:00.000Z",
    aspects: [
      { nameRaw: "Size", mentions: 48, positive: 9, negative: 39 },
      { nameRaw: "Quality", mentions: 178, positive: 145, negative: 33 },
    ],
  }],
  insights: [{
    familyKey: "TESTASIN01", kind: "claim", text: "Размер меньше заявленного", support: 2,
    reviewIds: ["RV001", "RV002"], ratings: [1, 2, 3, 4, 5],
    reviews: [{ id: "RV001", rating: 1, title: "Мал", body: SECRET }],
  }],
};

function draw(opts = {}) {
  const dom = new JSDOM(`<!doctype html><html><body><div id="d"></div></body></html>`, { pretendToBeVisual: true, runScripts: "outside-only" });
  const w = dom.window; w.matchMedia = () => ({ matches: false }); w.HTMLCanvasElement.prototype.getContext = () => ({});
  class Chart { constructor() { } destroy() { } } Chart.defaults = { color: "", borderColor: "", font: {}, plugins: { legend: { labels: {} } } }; w.Chart = Chart;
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
