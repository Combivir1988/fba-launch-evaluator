// spec 029 — что человек ВИДИТ. Проверяется содержимым разметки, а не наличием кода.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { families, recommend, estimate, payableOf } from "../shared/reviews-pick.js";
import { entryFixture } from "./helpers/entry-fixture.js";
import { compute } from "../shared/compute.js";

const RENDER = readFileSync(new URL("../public/js/render.js", import.meta.url), "utf8");
const asin = (i) => "B0" + String(i).padStart(8, "0");

function pickFor(selected = [], { cap = 30, ratings = [1, 2, 3, 4, 5], quotaLeft = null } = {}) {
  const mk = (i, parent, rev, reviews, rating, sales) => ({
    asin: asin(i), parentAsin: parent, isVariation: parent !== asin(i),
    asinRevenue: rev, asinSales: sales, reviews, rating,
  });
  const asins = [
    mk(1, asin(1), 90000, 400, 4.2, 900), mk(2, asin(1), 50000, 400, 4.2, 500),
    mk(3, asin(3), 60000, 100, 4.8, 1200), mk(4, asin(4), 1000, 60, 4.7, 20),
  ];
  const cards = families(asins, { selected });
  const rec = {}; for (const r of recommend(cards)) rec[r.key] = r.why;
  const payable = {}; for (const c of cards) payable[c.key] = payableOf(c, cap);
  return { asins: asins.length, cards, recommended: rec, payable, ratings, cap, quotaLeft,
    estimate: estimate(cards.filter((c) => c.chosen), { ratings, cap }) };
}

function draw(reviewsPick) {
  const dom = new JSDOM(`<!doctype html><html><body><div id="d"></div></body></html>`, { pretendToBeVisual: true, runScripts: "outside-only" });
  const w = dom.window; w.matchMedia = () => ({ matches: false }); w.HTMLCanvasElement.prototype.getContext = () => ({});
  class Chart { constructor() {} destroy() {} } Chart.defaults = { color: "", borderColor: "", font: {}, plugins: { legend: { labels: {} } } }; w.Chart = Chart;
  w.eval(RENDER);
  const a = entryFixture(); a.results = compute(a);
  const el = w.document.getElementById("d");
  w.FBARender.render(el, a, { static: false, reviewsPick });
  return el.querySelector("#sec-reviews") || el;
}

test("FR-030 — видно, что товар вариант карточки и сколько вариантов всего", () => {
  const box = draw(pickFor());
  const txt = box.textContent;
  assert.match(txt, /вариант карточки/i, "родство названо словами");
  assert.match(txt, /всего вариантов\s*2/i, "и сказано, сколько их");
  assert.match(txt, /4\s*товаров ниши — это\s*3\s*карточек/i, "сказано, во что сжался выбор");
});

test("FR-031/FR-032 — выбор двух вариантов одной карточки: платим за один, и это СКАЗАНО", () => {
  const one = draw(pickFor([asin(1)]));
  const two = draw(pickFor([asin(1), asin(2)]));
  const money = (el) => (el.textContent.match(/Собрать за \$(\d+\.\d\d)/) || [])[1];
  assert.ok(money(one), "кнопка называет сумму");
  assert.equal(money(two), money(one), "второй вариант той же карточки сумму не увеличивает");
  assert.match(two.textContent, /платим за один/i, "и человеку сказано, ПОЧЕМУ она не выросла — молча схлопывать нельзя");
});

test("подсветка названа причиной, а не цветом", () => {
  const box = draw(pickFor());
  assert.match(box.textContent, /покупают, но ругаются|продаёт, а отзывов мало/i);
});

test("пустой выбор — кнопка выключена и собирать нечего", () => {
  const box = draw(pickFor([]));
  const btn = box.querySelector('[data-action="reviews-collect"]');
  assert.ok(btn, "кнопка на месте");
  assert.ok(btn.hasAttribute("disabled"), "но нажать нельзя: платить не за что");
  assert.match(box.textContent, /Отметьте товары/i);
});

test("не влезает в остаток месяца — сказано прямо и кнопка заблокирована", () => {
  const box = draw(pickFor([asin(1), asin(3)], { quotaLeft: 0.01 }));
  assert.match(box.textContent, /не влезает в остаток месяца/i);
  assert.ok(box.querySelector('[data-action="reviews-collect"]').hasAttribute("disabled"));
});

test("величина названа ВЕРХНЕЙ ГРАНИЦЕЙ прямо на экране", () => {
  const box = draw(pickFor([asin(1)]));
  assert.match(box.textContent, /Верхняя граница расхода/i);
  assert.match(box.textContent, /Обычно меньше/i);
});

test("SC-003 — в публичной ссылке и выгруженном HTML блока нет вовсе", () => {
  const dom = new JSDOM(`<!doctype html><html><body><div id="d"></div></body></html>`, { pretendToBeVisual: true, runScripts: "outside-only" });
  const w = dom.window; w.matchMedia = () => ({ matches: false }); w.HTMLCanvasElement.prototype.getContext = () => ({});
  class Chart { constructor() {} destroy() {} } Chart.defaults = { color: "", borderColor: "", font: {}, plugins: { legend: { labels: {} } } }; w.Chart = Chart;
  w.eval(RENDER);
  const a = entryFixture(); a.results = compute(a);
  const el = w.document.getElementById("d");
  w.FBARender.render(el, a, { static: true, reviewsPick: pickFor([asin(1)]) });
  assert.ok(!el.querySelector('[data-action="reviews-collect"]'), "управление платной операцией в снимок не едет");
  assert.ok(!/Собрать настоящие отзывы/.test(el.textContent));
});
