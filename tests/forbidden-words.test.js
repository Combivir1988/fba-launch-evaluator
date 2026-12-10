// Самопроверка ПРАВИЛА отсева (spec 031, T005, FR-029).
// Сторож бесполезен в обе стороны: если он не ловит текст — он слеп, если ловит имена
// переменных — его выключат через месяц. Поэтому правило проверяется отдельно от сторожа.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FORBIDDEN, isCodeName, scanText, literalsOf, visibleTextOf } from "./forbidden-words.js";

const hits = (s) => scanText(s).map((h) => h.word);

test("И-20: имена переменных окружения и полей настроек нарушением НЕ считаются", () => {
  for (const code of [
    "SCRAPFLY_API_KEY",
    "APIFY_TOKEN",
    "GOOGLE_AI_STUDIO_KEY",
    "OPENROUTER_API_KEY",
    "OPENROUTER_MODELS",
    "cfg.scrapflyKey",
    "cfg.openrouterModel",
    "o.scrapfly === false",
    "process.env.APIFY_TOKEN",
  ]) assert.deepEqual(hits(code), [], "правило сработало на имени в коде: " + code);
});

test("текст для человека ловится, и именно там, где он есть", () => {
  assert.deepEqual(hits("≈ 30 кредитов Scrapfly за страницу"), ["scrapfly"]);
  assert.deepEqual(hits("пополните баланс на openrouter.ai/settings/credits"), ["openrouter"]);
  assert.deepEqual(hits("ключ Google AI Studio"), ["ai studio"]);
  assert.ok(hits("модель qwen/qwen3.8-27b:free").includes("qwen"));
  assert.ok(hits("модель qwen/qwen3.8-27b:free").includes(":free"));
});

test("точка ПОСЛЕ слова (адрес сайта) имя в коде не делает", () => {
  // openrouter.ai — это адрес, а не обращение к полю: точка стоит справа от слова.
  assert.deepEqual(hits("openrouter.ai"), ["openrouter"]);
});

test("«mock» и «Google Patents» запрещёнными не считаются", () => {
  assert.deepEqual(hits("режим mock, без сервера"), []);
  // Источник фактов патентного скана обязан остаться названным: иначе читатель отчёта
  // не знает, откуда взяты патенты. Поэтому корня «google» в перечне нет вовсе.
  assert.deepEqual(hits("🔎 Патентный скан (AI + Google Patents)"), []);
  assert.ok(!FORBIDDEN.includes("google"));
});

test("разбор литералов: вложенные шаблоны не глотают текст", () => {
  // Ровно та поломка, на которой первая версия сторожа находила 3 упоминания из 7:
  // регулярка, дойдя до первой обратной кавычки, съедала куски файла целиком.
  const src = "const a = `один ${x ? `внутри Scrapfly здесь` : \"\"} два`;\nconst b = 'ключ Scrapfly снаружи';";
  const found = literalsOf(src).flatMap((l) => scanText(l).map((h) => h.excerpt));
  assert.equal(found.length, 2, "оба упоминания обязаны найтись: " + JSON.stringify(found));
});

test("подстановка ${…} — это код, и её содержимое текстом не считается", () => {
  const src = "const a = `расход ${o.scrapfly ? cfg.scrapflyKey : 0} страниц`;";
  assert.deepEqual(literalsOf(src).flatMap((l) => scanText(l).map((h) => h.word)), []);
});

test("из HTML выброшены script и style, а значения атрибутов остались", () => {
  const html = '<p title="кредиты Scrapfly">текст</p><script>const s = "Scrapfly";</script>';
  const found = scanText(visibleTextOf(html));
  assert.equal(found.length, 1, "title виден человеку и обязан проверяться; содержимое script — нет");
});

test("перечень пополняется одной строкой и ничего, кроме строк, не содержит (FR-028)", () => {
  assert.ok(FORBIDDEN.length >= 10);
  for (const w of FORBIDDEN) {
    assert.equal(typeof w, "string");
    assert.equal(w, w.toLowerCase(), "корни хранятся в нижнем регистре: " + w);
  }
});

test("правило отличает ПРОПИСНЫЕ_С_ПОДЧЁРКИВАНИЯМИ от слова ПРОПИСНЫМИ", () => {
  // SCRAPFLY без подчёркивания — это не имя переменной, а крик в интерфейсе: он обязан ловиться.
  assert.deepEqual(hits("СЕРВИС SCRAPFLY НЕДОСТУПЕН"), ["scrapfly"]);
  assert.equal(isCodeName("SCRAPFLY_API_KEY", 0, 8), true);
});
