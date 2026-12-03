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

test("FR-030 — видно, что ASIN вариация и сколько всего вариаций у товара", () => {
  const box = draw(pickFor());
  const txt = box.textContent;
  assert.match(txt, /вариация/i, "родство названо словами");
  assert.match(txt, /всего вариаций\s*2/i, "и сказано, сколько их");
  assert.match(txt, /4\s*ASIN ниши — это\s*3\s*товаров/i, "сказано, во что сжался выбор");
  assert.ok(!/карточк/i.test(txt), "слово «карточка» в приложении не употребляется: везде листинг, вариация, родина вариаций");
});

test("FR-031/FR-032 — выбор двух вариантов одной карточки: платим за один, и это СКАЗАНО", () => {
  const one = draw(pickFor([asin(1)]));
  const two = draw(pickFor([asin(1), asin(2)]));
  const money = (el) => (el.textContent.match(/Собрать за \$(\d+\.\d\d)/) || [])[1];
  assert.ok(money(one), "кнопка называет сумму");
  assert.equal(money(two), money(one), "второй вариант той же карточки сумму не увеличивает");
  assert.match(two.textContent, /платим за одну/i, "и человеку сказано, ПОЧЕМУ она не выросла — молча схлопывать нельзя");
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

/** СТОРОЖ, РОЖДЁННЫЙ ОШИБКОЙ 2026-12-03. Подсветка рекомендованных ставила класс `hl`, которого
 *  в css НЕ СУЩЕСТВОВАЛО, — на экране не подсвечивалось ничего. Тест этого не ловил, потому что
 *  проверял ТЕКСТ причины, а jsdom css не применяет вовсе. Ровно та же беда была в spec 025
 *  с видимостью секции по этапам. Поэтому класс проверяется ПО ФАЙЛУ СТИЛЕЙ, а не по разметке. */
test("класс подсветки рекомендованных ОБЪЯВЛЕН в css, а не выдуман", () => {
  const css = readFileSync(new URL("../public/css/app.css", import.meta.url), "utf8");
  const m = RENDER.match(/<tr class="\$\{rec \? "([a-z-]+)" : ""\}">/);
  assert.ok(m, "строка таблицы отзывов подсвечивается классом по признаку рекомендации");
  const cls = m[1];
  assert.ok(css.includes("tr." + cls + " td"), `класс tr.${cls} обязан быть объявлен в app.css — иначе подсветки не видно, а тест по разметке этого не заметит`);
});

/** Причина рекомендации обязана стоять В ПЕРВОМ столбце: последним она уезжает за край узкого
 *  экрана, и человек видит только галочки — именно это хозяин и увидел на живом анализе. */
test("причина рекомендации стоит в том же столбце, что и ASIN", () => {
  const box = draw(pickFor());
  const hot = box.querySelector("tr.rec");
  assert.ok(hot, "хотя бы одна строка подсвечена как рекомендованная");
  const first = hot.querySelector("td");
  assert.match(first.textContent, /покупают, но ругаются|продаёт, а отзывов мало/i,
    "причина обязана быть в первом столбце, рядом с ASIN, а не последним столбцом");
});

/** СТОРОЖ, РОЖДЁННЫЙ ЖАЛОБОЙ 2026-12-03: «коли виділяю чекбокс у списку асинів постійно кидає
 *  до гори списку». Секция рисуется заново целиком, и прокрутка списка вместе с фокусом слетала
 *  в начало на КАЖДОЙ галочке. Тот же урок, что с ползунками «Живой экономики»: короткий путь
 *  пересчёта обязан сохранять то, с чем человек сейчас взаимодействует.
 *  Проверяется по файлу: app.js в тестах не исполняется, зато порядок действий виден. */
test("перерисовка списка сохраняет прокрутку и фокус", () => {
  const APP = readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  assert.match(RENDER, /id="reviews-scroll"/, "у прокручиваемого списка есть опознаватель");
  const from = APP.indexOf("function redrawReviewsPick()");
  assert.ok(from > 0, "функция перерисовки на месте");
  const body = APP.slice(from, APP.indexOf("dash.addEventListener", from));
  const read = body.indexOf("scrollTop");
  const upd = body.indexOf("update(dash");
  const back = body.lastIndexOf("scrollTop =");
  assert.ok(read >= 0 && upd > read, "позиция прокрутки снимается ДО перерисовки");
  assert.ok(back > upd, "и возвращается ПОСЛЕ неё — иначе список прыгает в начало на каждой галочке");
  assert.match(body, /\.focus\(\)/, "фокус на галочке возвращается тоже");
});

test("общий переключатель «выделить рекомендованные»: называет их число и отражает состояние", () => {
  const P0 = pickFor();
  const recs = P0.cards.filter((c) => P0.recommended[c.key]);
  assert.ok(recs.length, "в фикстуре есть что рекомендовать");

  const none = draw(P0);
  const box = none.querySelector("[data-review-rec-all]");
  assert.ok(box, "переключатель на месте");
  assert.equal(box.checked, false, "ничего не выбрано — он снят");
  assert.ok(none.textContent.includes("выделить рекомендованные (" + recs.length + ")"),
    "число рекомендованных названо, а не оставлено угадывать");

  const all = draw(pickFor(recs.map((c) => c.representative)));
  assert.equal(all.querySelector("[data-review-rec-all]").checked, true, "выбраны все рекомендованные — отмечен");

  if (recs.length > 1) {
    const part = draw(pickFor(recs.slice(1).map((c) => c.representative)));
    assert.equal(part.querySelector("[data-review-rec-all]").checked, false,
      "одну сняли вручную — переключатель гаснет, а не продолжает утверждать «все»");
  }
});

/** Снятие общего переключателя обязано убирать ТОЛЬКО рекомендованные: ручной выбор человек
 *  не поручал трогать, а восстановить его он не сможет — список длинный. app.js в тестах
 *  не исполняется, поэтому проверяется по файлу. */
test("снятие общего переключателя не стирает выбор, сделанный руками", () => {
  const APP = readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  const from = APP.indexOf("const recAll = e.target.closest");
  assert.ok(from > 0, "ветка общего переключателя на месте");
  const body = APP.slice(from, APP.indexOf("const star = e.target.closest", from));
  assert.ok(!/RV\.sel\.clear\(\)/.test(body), "выбор целиком не стирается");
  assert.match(body, /recs/, "снятие идёт по списку рекомендованных, а не по всем товарам");
});

/** ЖАЛОБА 2026-12-03: «нажав Собрать, але нычого не змынилось, не зрозумыло запущен процес чи ні».
 *  Кнопка запускала задачу и не передавала НИ ОДНОГО обработчика хода, хотя runReviewsJob их умеет.
 *  Экран, не изменившийся после нажатия, человек читает как «не сработало» и жмёт второй раз —
 *  а это второй платёж. */
test("пока сбор идёт — это видно, и кнопка нажата второй раз быть не может", () => {
  const base = pickFor([asin(1)]);
  const idle = draw(base);
  assert.ok(!idle.querySelector("#reviews-status"), "до запуска строки состояния нет");
  assert.ok(!idle.querySelector('[data-action="reviews-collect"]').hasAttribute("disabled"), "кнопка доступна");

  const busy = draw({ ...base, busy: { text: "страница 2 из 5" } });
  const line = busy.querySelector("#reviews-status");
  assert.ok(line, "идёт сбор — на экране есть строка состояния");
  assert.match(line.textContent, /страница 2 из 5/, "и в ней сказано, что именно происходит");
  const btn = busy.querySelector('[data-action="reviews-collect"]');
  assert.ok(btn.hasAttribute("disabled"), "кнопка заблокирована: второе нажатие — второй платёж");
  assert.match(btn.textContent, /Идёт сбор/, "и сама кнопка говорит, что работа идёт");
});

/** Ход выполнения обязан жить в СОСТОЯНИИ, а не в DOM: секция перерисовывается на каждой галочке,
 *  и надпись, записанная прямо в разметку, исчезла бы при первой же перерисовке. */
test("обработчики хода передаются в запуск сбора", () => {
  const APP = readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  const from = APP.indexOf("async function startReviewsCollect");
  assert.ok(from > 0, "запуск сбора на месте");
  const body = APP.slice(from).split(/^\}/m)[0];   // ровно тело этой функции: иначе в срез попадает соседняя, где onStage тоже есть
  for (const h of ["onStage", "onReconnect", "onJoined"]) {
    assert.ok(body.includes(h), `обработчик ${h} передаётся — иначе экран молчит всё время работы`);
  }
  assert.match(body, /RV\.busy = null/, "и по завершении состояние снимается, иначе кнопка останется заблокированной навсегда");
});


// ---------- Что собрано: ТОЛЬКО ОБОБЩЁННО (решение хозяина 2026-12-03) ----------

const digestRow = (a, n, avg, extra = {}) => ({
  asin: a, n, avg_rating: avg, r5: n - 3, r4: 2, r3: 1, r2: 0, r1: 0,
  verified: n - 1, with_text: n, first_at: "2026-01-04", last_at: "2026-11-30", ...extra,
});

function drawWith(opts) {
  const dom = new JSDOM(`<!doctype html><html><body><div id="d"></div></body></html>`, { pretendToBeVisual: true, runScripts: "outside-only" });
  const w = dom.window; w.matchMedia = () => ({ matches: false }); w.HTMLCanvasElement.prototype.getContext = () => ({});
  class Chart { constructor() {} destroy() {} } Chart.defaults = { color: "", borderColor: "", font: {}, plugins: { legend: { labels: {} } } }; w.Chart = Chart;
  w.eval(RENDER);
  const a = entryFixture(); a.results = compute(a);
  const el = w.document.getElementById("d");
  w.FBARender.render(el, a, { static: false, reviewsPick: pickFor(), ...opts });
  return el.querySelector("#sec-reviews") || el;
}

const fetchRow = (extra = {}) => ({
  id: "f1", status: "done", fail_reason: null, actual_usd: "0.57",
  started_at: "2026-12-03T10:00:00.000Z", finished_at: "2026-12-03T10:04:00.000Z", ...extra,
});

test("собранное видно на экране — сколько, какие оценки, за какой срок", () => {
  const el = drawWith({ reviewsData: { summary: { fetches: [fetchRow()], items: [] }, digest: [digestRow(asin(1), 60, 4.35), digestRow(asin(3), 30, 3.1)] } });
  const txt = el.textContent;
  assert.match(txt, /Собранные отзывы/, "раздел назван");
  assert.match(txt, /90/, "общее число собранных отзывов названо");
  assert.match(txt, /2 товар/, "и по скольким товарам");
  assert.match(txt, /0[.,]57/, "фактический расход назван — иначе непонятно, во что обошлось");
  assert.ok(el.textContent.includes(asin(1)) && el.textContent.includes(asin(3)), "каждый товар показан отдельной строкой");
});

/** Главное требование хозяина: наружу идёт ОБОБЩЕНИЕ, а не тексты. Проверяется тем,
 *  что разметка не содержит ни одного поля с текстом отзыва, даже если его подсунуть. */
test("тексты отзывов на экран не выводятся вовсе", () => {
  const el = drawWith({ reviewsData: {
    summary: { fetches: [fetchRow()], items: [] },
    digest: [{ ...digestRow(asin(1), 10, 4.0), body: "СЕКРЕТНЫЙ ТЕКСТ ОТЗЫВА", title: "ЗАГОЛОВОК ОТЗЫВА" }],
    reviews: [{ asin: asin(1), body: "ВТОРОЙ СЕКРЕТНЫЙ ТЕКСТ", title: "ВТОРОЙ ЗАГОЛОВОК" }],
  } });
  for (const bad of ["СЕКРЕТНЫЙ ТЕКСТ ОТЗЫВА", "ЗАГОЛОВОК ОТЗЫВА", "ВТОРОЙ СЕКРЕТНЫЙ ТЕКСТ"]) {
    assert.ok(!el.innerHTML.includes(bad), `текст отзыва «${bad}» не должен попадать в разметку: выводим только обобщённую информацию`);
  }
  assert.match(el.textContent, /Собрано отзывов/, "при этом счётная картина показана");
});

test("SC-003 — в снимок (публичная ссылка, скачанный HTML) собранное не едет", () => {
  const el = drawWith({ static: true, reviewsPick: null, reviewsData: { summary: { fetches: [fetchRow()], items: [] }, digest: [digestRow(asin(1), 60, 4.35)] } });
  assert.ok(!el.textContent.includes("Собранные отзывы"), "раздела собранного в снимке нет");
  assert.ok(!el.textContent.includes(asin(1)) || !el.textContent.includes("Собрано отзывов"), "и ни одной его цифры");
});

test("прогон прошёл, а отзывов ноль — сказано прямо, а не показано пусто", () => {
  const el = drawWith({ reviewsData: { summary: { fetches: [fetchRow({ status: "failed", fail_reason: "источник вернул ошибку" })], items: [] }, digest: [] } });
  assert.match(el.textContent, /ни одного отзыва не сохранилось/, "молчать здесь нельзя: человек заплатил");
  assert.match(el.textContent, /источник вернул ошибку/, "и причина названа");
});

test("обобщение считает база, а не браузер — наружу идут счётные поля", () => {
  const SRV = readFileSync(new URL("../server/index.js", import.meta.url), "utf8");
  const from = SRV.indexOf('app.get("/api/reviews"');
  assert.ok(from > 0, "маршрут обобщения на месте");
  const body = SRV.slice(from, from + 1200);
  assert.ok(body.includes("reviewsStore.digest("), "маршрут отдаёт обобщение");
  assert.ok(!body.includes("byAsins"), "и не отдаёт тексты отзывов наружу");
});


// ---------- Остаток месячной квоты источника ----------

test("остаток месячной квоты виден на экране вместе с тратой", () => {
  const P = pickFor([asin(1)], { quotaLeft: 3.12 });
  P.quota = { usedUsd: 1.88, capUsd: 5, leftUsd: 3.12 };
  const el = draw(P);
  const txt = el.textContent;
  assert.match(txt, /Осталось в этом месяце/, "остаток назван");
  assert.match(txt, /\$3[.,]12/, "и показан числом");
  assert.match(txt, /1[.,]88/, "потрачено тоже видно");
  assert.match(txt, /\$5/, "и потолок месяца");
});

test("источник не сказал остаток — так и написано, а не показан ноль", () => {
  const el = draw(pickFor([asin(1)], { quotaLeft: null }));
  assert.match(el.textContent, /неизвестно/, "неизвестное называется неизвестным");
  assert.ok(!/Осталось в этом месяце[\s\S]{0,40}\$0[.,]00/.test(el.textContent), "ноль остатка не выдумывается: он заблокировал бы возможный сбор");
  assert.ok(!el.querySelector('[data-action="reviews-collect"]').hasAttribute("disabled"), "и сбор не запрещён");
});

/** Тот же урок, что с классом подсветки: разметка может ставить класс, которого в css нет,
 *  и jsdom этого не заметит никогда. */
test("класс нехватки остатка ОБЪЯВЛЕН в css, а не выдуман", () => {
  const css = readFileSync(new URL("../public/css/app.css", import.meta.url), "utf8");
  const m = RENDER.match(/class="big \$\{P\.quotaLeft !== null && P\.quotaLeft < e\.usd \? "([a-z-]+)" : ""\}"/);
  assert.ok(m, "нехватка остатка помечается классом");
  assert.ok(new RegExp("\\.big\\." + m[1] + "\\s*\\{").test(css), `класс .big.${m[1]} обязан быть объявлен в app.css — иначе нехватку не видно`);
});

test("ключ источника в разметку не попадает никогда", () => {
  const P = pickFor([asin(1)], { quotaLeft: 3.12 });
  P.quota = { usedUsd: 1.88, capUsd: 5, leftUsd: 3.12 };
  const html = draw(P).innerHTML;
  for (const bad of ["apify", "Bearer", "token", "apify_api"]) {
    assert.ok(!html.toLowerCase().includes(bad.toLowerCase()), `слова «${bad}» в разметке быть не должно`);
  }
});
