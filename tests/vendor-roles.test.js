// spec 031 · ВОРОТА SC-004 (админ видит всё) и SC-005 (отказ отвечает на вопрос человека),
// плюс автономный HTML (FR-017) и сторож отсутствия имени источника сбора (US4).
//
// SC-004 проверяется ОБЕИМИ СТОРОНАМИ ОДНОЙ ФИКСТУРОЙ: мало показать, что обычный пользователь
// названий не видит, — надо показать, что администратор видит их ВСЕ. Иначе работа чинит скрытность
// и ломает владельцу разбор поломок, а это ровно то, чем чинились spec 027 и 029.
//
// SC-005: текст отказа обязан отвечать на вопрос «ждать или звать администратора». Проверяются ВСЕ
// коды карты, а не выборка: их двадцать два в трёх файлах, и «шесть кодов» из плана было ошибкой
// замера, записанной честно.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { errorText, redactError, DEFAULT_TEXT } from "../server/error-text.js";
import { scanText, visibleTextOf } from "./forbidden-words.js";
import { drawAll, vendorAnalysis, VENDOR } from "./vendor-hidden-user.test.js";

test("ВОРОТА SC-004: администратор видит ВСЕ названия, обычный пользователь — НИ ОДНОГО", () => {
  const a = vendorAnalysis();
  const boss = drawAll(a, { admin: true, pageLoad: true });
  const plain = drawAll(a, { admin: false, pageLoad: true });

  for (const name of [VENDOR.model, VENDOR.patentModel]) {
    assert.ok(boss.includes(name), `администратор перестал видеть «${name}» — это ломает разбор поломок`);
    assert.ok(!plain.includes(name), `обычный пользователь видит «${name}»`);
  }
  assert.equal(scanText(visibleTextOf(plain)).length, 0, "у обычного пользователя не должно быть ни одного запрещённого слова");
  // Обратная сторона: у администратора они ЕСТЬ. Если их нет и у него — скрытие применено без роли,
  // и именно это ловит подлог T045.
  assert.ok(scanText(visibleTextOf(boss)).length > 0, "у администратора названия обязаны остаться видимыми");
});

test("ВОРОТА SC-005: каждый код карты отвечает «ждать» или «звать администратора», и ни один не называет поставщика", () => {
  const src = readFileSync(new URL("../server/error-text.js", import.meta.url), "utf8");
  const codes = [...src.matchAll(/^\s{2}([a-z_]+):/gm)].map((m) => m[1]);
  assert.ok(codes.length >= 15, `кодов в карте ${codes.length} — замер говорил о двадцати двух, проверьте, не потерялась ли часть`);
  const dirty = ["OpenRouter: пополните баланс на openrouter.ai/settings/credits", "Scrapfly не настроен: задайте SCRAPFLY_API_KEY"];
  for (const code of codes) {
    for (const raw of dirty) {
      const t = errorText(code, raw, "user");
      assert.equal(scanText(t).length, 0, `код «${code}» протёк названием: ${t}`);
      assert.ok(!/[A-Z]{3,}_[A-Z_]+/.test(t), `код «${code}» назвал переменную окружения: ${t}`);
      assert.ok(t.length > 10, `код «${code}» отвечает пустотой — это читается как «сломалось»`);
      // Отмена — не отказ, у неё вопроса «ждать или звать» нет вовсе.
      if (code !== "aborted") {
        assert.ok(/повтор|минут|администратор/i.test(t), `код «${code}» не отвечает на вопрос «ждать или звать»: ${t}`);
      }
    }
  }
});

test("ВОРОТА SC-005: НЕИЗВЕСТНЫЙ код даёт текст по умолчанию, а не протекает", () => {
  // Список кодов растёт. Перечень исключений через год протух бы молча, поэтому правило — отсечка
  // по умолчанию, а не перечисление запрещённого.
  const t = errorText("код_которого_ещё_нет", "Scrapfly умер: OPENROUTER_API_KEY просрочен", "user");
  assert.equal(t, DEFAULT_TEXT);
  assert.equal(scanText(t).length, 0);
});

test("ВОРОТА SC-005: администратор получает исходный текст ДОСЛОВНО", () => {
  const raw = "OpenRouter: недостаточно кредитов — пополните баланс на openrouter.ai/settings/credits";
  assert.equal(errorText("billing", raw, "admin"), raw);
  assert.equal(redactError({ code: "billing", message: raw, retryable: false }, "admin").message, raw);
  assert.notEqual(redactError({ code: "billing", message: raw, retryable: false }, "user").message, raw);
});

test("SC-005: код отказа при редакции СОХРАНЯЕТСЯ — по нему клиент решает, предлагать ли повтор", () => {
  const r = redactError({ code: "rate_limited", message: "Google AI Studio: исчерпан лимит", retryable: true }, "user");
  assert.equal(r.code, "rate_limited");
  assert.equal(r.retryable, true);
});

test("SC-005: текст про СВОЙ ЖЕ запрос пользователь видит дословно", () => {
  // Находка работы: кодом bad_request помечены и проверки собственных маршрутов, и отказ поставщика.
  // Пряча оба, мы превратили бы подсказку, по которой человек чинит всё сам, в «сообщите администратору».
  assert.equal(errorText("bad_request", "не указаны товары", "user"), "не указаны товары");
  assert.equal(errorText("bad_request", "Нет ASIN для схемы — загрузите Xray", "user"), "Нет ASIN для схемы — загрузите Xray");
  // А отказ поставщика с тем же смыслом несёт ДРУГОЙ код и прячется.
  assert.notEqual(errorText("upstream_bad_request", "OpenRouter 400: bad model", "user"), "OpenRouter 400: bad model");
});

test("US4: слова источника сбора отзывов в клиентских файлах нет (закрепляем нулевой замер)", () => {
  for (const f of ["../public/js/app.js", "../public/js/render.js", "../public/js/export.js", "../public/index.html"]) {
    const s = readFileSync(new URL(f, import.meta.url), "utf8");
    assert.ok(!/apify/i.test(s), `название источника сбора появилось в ${f}`);
  }
});

test("FR-017: автономный HTML строится тем же правилом, что и публичная ссылка", () => {
  // Проверяется ПРОВОДКА чтением исходника: урок spec 029, где все тесты звали ядро напрямую,
  // проводка маршрута оказалась дырой, и живой сбор потерял $1.31.
  const src = readFileSync(new URL("../public/js/export.js", import.meta.url), "utf8");
  assert.match(src, /stripVendor\(/, "скачанный файл не чистится — он уходит наружу так же, как ссылка");
  assert.match(src, /copyOf\(analysis\?\.ai\)/,
    "ветки обязаны копироваться ПЕРЕД чисткой: иначе чистка сотрёт ai.model в живом документе, и следующее сохранение унесёт пустое поле В БАЗУ");
});

test("FR-018: шапка выгружаемого файла называет модель только администратору", () => {
  const docx = readFileSync(new URL("../server/patents-docx.js", import.meta.url), "utf8");
  assert.match(docx, /meta\.adminView/, "выгружаемый файл не различает роль — он уходит из приложения наружу");
  const route = readFileSync(new URL("../server/index.js", import.meta.url), "utf8");
  assert.match(route, /adminView: req\.user\?\.role === "admin"/, "роль в выгрузку не передаётся — правило осталось без проводки");
});

test("FR-014: журнал сервера ПРОДОЛЖАЕТ называть поставщика и модель", () => {
  // Скрытность не имеет права ослепить разбор поломок: именно журналом чинились spec 027 и 029.
  const src = readFileSync(new URL("../server/openrouter.js", import.meta.url), "utf8");
  assert.match(src, /log\("warn",[^)]*model/, "журнал перестал называть модель — разбор поломок станет невозможен");
  const index = readFileSync(new URL("../server/index.js", import.meta.url), "utf8");
  assert.match(index, /log\("info", "analyze job start"[\s\S]{0,400}?model:/, "журнал запуска перестал называть модель");
});

test("ВОРОТА SC-004: состояние «ещё не проверено» — чип выбранной модели тоже по роли", () => {
  // ПРОБЕЛ, НАЙДЕННЫЙ ВЛАДЕЛЬЦЕМ ПО СКРИНШОТУ В ДЕНЬ ВЫПУСКА. Исходная фикстура ворот несла
  // ГОТОВЫЙ патентный скан и готовый вердикт, поэтому рисовался чип ОТВЕТИВШЕЙ модели. А на экране,
  // где скан ещё не запускали, рисуется другой чип — ВЫБРАННОЙ модели, рядом с кнопкой запуска,
  // и его ветка кода отдельная. Проверка «после» ничего не говорила про «до».
  const a = vendorAnalysis();
  delete a.patents; delete a.ai; // ровно то состояние: «не проверено»
  const opts = { selectedModel: VENDOR.model, selectedPatentModel: VENDOR.patentModel, pageLoad: true };
  const plain = drawAll(a, { ...opts, admin: false });
  const boss = drawAll(a, { ...opts, admin: true });

  assert.ok(!plain.includes(VENDOR.patentModel), "выбранная модель патентного скана видна обычному пользователю до запуска");
  assert.ok(!plain.includes(VENDOR.model), "выбранная модель вердикта видна обычному пользователю до запуска");
  assert.equal(scanText(visibleTextOf(plain)).length, 0,
    "в состоянии «не проверено» у обычного пользователя есть запрещённые слова: " + JSON.stringify(scanText(visibleTextOf(plain)).slice(0, 3)));
  // Обратная сторона: администратор обязан и здесь видеть, какой моделью запустится скан.
  assert.ok(boss.includes(VENDOR.patentModel), "администратор перестал видеть, какой моделью запустится патентный скан");
});
