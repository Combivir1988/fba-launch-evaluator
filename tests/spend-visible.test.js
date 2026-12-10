// spec 031 · T012, T015, T019 — ТРАТА ОСТАЁТСЯ НА ВИДУ, А СТАРЫЕ ДАННЫЕ НЕ ДОДУМЫВАЮТСЯ.
//
// Работа прячет названия поставщиков. Она НЕ ИМЕЕТ ПРАВА заодно спрятать деньги: человек тратит их
// нажатием кнопки, и скрытый расход — это трата вслепую. Поэтому проверяется ОБЕ стороны:
// деньги видны, названия нет.
//
// И отдельно — правило про старые анализы (D6): где число страниц не сохранялось, не показывается
// НИЧЕГО. Кредиты, делённые на 30, дали бы правдоподобную неправду, а она хуже отсутствия
// (прецедент spec 030, где «сколько отзывов за выводом» считается длиной проверенного списка,
// а не словом модели).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { FORBIDDEN, scanText, visibleTextOf } from "./forbidden-words.js";
import { drawAll, vendorAnalysis } from "./vendor-hidden-user.test.js";

const APP = readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
const HELP = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const BASE = JSON.parse(readFileSync(new URL("./fixtures/baseline-031.json", import.meta.url), "utf8"));

test("T012: подтверждение перед платной загрузкой называет СТРАНИЦЫ и говорит, что это платно", () => {
  // Предупреждение о трате стоит ровно там, где человек нажимает кнопку. После перевода из кредитов
  // в страницы оно обязано остаться ПОНЯТНЫМ, иначе работа сделает хуже там, где тратятся деньги.
  // Берём СТРОКУ ИСХОДНИКА целиком, а не кусок от `confirm(` до первой обратной кавычки: внутри этих
  // подтверждений есть вложенные шаблоны, и выражение «до ближайшей кавычки» обрывало бы текст на середине.
  // Ровно эта ошибка сделала первую версию сторожа запрещённых слов слепой на четыре места из семи.
  const paid = APP.split("\n").filter((l) => l.includes("confirm(`") && /загружен/i.test(l));
  assert.ok(paid.length >= 2, `подтверждений перед платной загрузкой должно быть не меньше двух, найдено ${paid.length}`);
  for (const c of paid) {
    assert.match(c, /страниц/i, "подтверждение обязано называть число страниц: " + c.slice(0, 90));
    assert.match(c, /платно|платить/i, "подтверждение обязано говорить, что загрузка платная: " + c.slice(0, 90));
    assert.equal(scanText(c).length, 0, "в подтверждении не может быть названия сервиса: " + c.slice(0, 90));
  }
});

test("T012: сумма сбора отзывов в долларах остаётся видимой обычному пользователю", () => {
  // Сбор отзывов — единственное место, где человек тратит НАСТОЯЩИЕ доллары по своей кнопке.
  // Названия источника там нет и так (замер spec 029), а сумма обязана остаться.
  const render = readFileSync(new URL("../public/js/render.js", import.meta.url), "utf8");
  assert.match(render, /списано \$/, "фактически списанная сумма показывается");
  assert.match(render, /Сбор платный/, "про платность сбора сказано прямо");
});

test("T015: расход в кредитах виден только администратору, а старым анализам ничего не выдумывается", () => {
  const a = vendorAnalysis();
  const plain = drawAll(a, { admin: false, pageLoad: true });
  const boss = drawAll(a, { admin: true, pageLoad: true });
  assert.ok(!/кредитов:/.test(plain), "единица «кредит» принадлежит сервису и обычному пользователю не показывается");
  assert.match(boss, /кредитов:/, "администратор видит расход как раньше");
  // Обе роли видят число загруженных страниц: это и есть честная замена.
  for (const [who, html] of [["обычный", plain], ["администратор", boss]]) {
    assert.match(html, /страниц:/, `${who} видит число загруженных страниц`);
  }
  // Пересчёта кредитов в страницы в коде нет вовсе — ни по 30, ни по какому другому множителю.
  assert.ok(!/cost\s*\/\s*30|\/\s*30\s*\)/.test(readFileSync(new URL("../public/js/render.js", import.meta.url), "utf8")),
    "кредиты не делятся на 30, чтобы изобразить страницы: это была бы правдоподобная неправда");
});

test("ВОРОТА SC-009: Справка объясняет не меньше кнопок, чем до работы", () => {
  // Работа удаляет из Справки целый абзац. Легко заодно удалить объяснение кнопки и не заметить:
  // Справка, переставшая объяснять кнопку, — это потеря, которую человек обнаружит сам и не поймёт.
  // Считаем ТЕМ ЖЕ способом, что и базовый замер: кнопки берутся из разметки ВНЕ Справки и из двух
  // клиентских файлов, а объяснённой считается та, чью надпись Справка содержит. Другой знаменатель
  // сравнивал бы несравнимое — на этом тест и попался при первом прогоне (20 против 27).
  const i = HELP.indexOf('<section id="tab-help"'); const j = HELP.indexOf("</section>", i);
  const help = HELP.slice(i, j); const ui = HELP.slice(0, i) + HELP.slice(j);
  const labels = new Set();
  for (const m of ui.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)) {
    const t = m[1].replace(/<[^>]+>/g, "").trim();
    if (t && t.length <= 40) labels.add(t);
  }
  for (const src of [readFileSync(new URL("../public/js/render.js", import.meta.url), "utf8"), APP]) {
    for (const m of src.matchAll(/<button[^>]*>([^<`$]{2,40})<\/button>/g)) {
      const t = m[1].trim(); if (t) labels.add(t);
    }
  }
  const explained = [...labels].filter((t) => help.includes(t));
  assert.ok(explained.length >= BASE.help.explained,
    `объяснённых кнопок стало ${explained.length}, до работы было ${BASE.help.explained}`);
});

test("ВОРОТА SC-009: добавленная карточка Справки сама названий не называет", () => {
  const dom = new JSDOM(HELP);
  const text = visibleTextOf(dom.window.document.querySelector("#tab-help")?.innerHTML || "");
  const hits = scanText(text);
  assert.equal(hits.length, 0, "в Справке не может быть ни одного из " + FORBIDDEN.length + " слов: " + JSON.stringify(hits.slice(0, 3)));
  assert.match(text, /видит только администратор/i, "Справка обязана объяснить, почему названий больше нет");
});
