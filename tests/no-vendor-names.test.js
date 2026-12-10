// СТОРОЖ (spec 031, US4, FR-027): ни одно название модели, провайдера или внешнего сервиса
// не должно оказаться в тексте, который видит человек. Разовая чистка держится ровно до
// следующей задачи — прецеденты в этом приложении уже есть: класс подсветки, которого не было
// в стилях (spec 025 и 029), и операция без ключа в одном из шести маршрутов (spec 027).
//
// ЧТО ЧИТАЕТСЯ: строковые литералы клиентских файлов, видимый текст Справки и тексты отказов,
// отдаваемых пользователю. НЕ исходники целиком: в них законно живут имена переменных (FR-029).
//
// ТРИ МЕСТА ПРОВЕРЯЮТСЯ ОТДЕЛЬНЫМИ ТЕСТАМИ НАМЕРЕННО: подлог в одном из них обязан ронять
// ровно свой тест. Один общий тест не доказал бы, что сторож читает все три.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { literalsOf, scanText, visibleTextOf } from "./forbidden-words.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const show = (hits) => hits.slice(0, 8).map((h) => `${h.where}: «${h.word}» … ${h.excerpt}`).join("\n");

test("СТОРОЖ · разметка: в текстах клиентских файлов нет названий моделей и сервисов", () => {
  const dir = join(ROOT, "public", "js");
  const hits = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".js"))) {
    for (const lit of literalsOf(readFileSync(join(dir, f), "utf8"))) hits.push(...scanText(lit, "public/js/" + f));
  }
  assert.equal(hits.length, 0, `названия видны пользователю в ${hits.length} местах:\n${show(hits)}`);
});

test("СТОРОЖ · Справка: в видимом тексте страницы нет названий моделей и сервисов", () => {
  const hits = [];
  for (const f of readdirSync(join(ROOT, "public")).filter((n) => n.endsWith(".html"))) {
    hits.push(...scanText(visibleTextOf(readFileSync(join(ROOT, "public", f), "utf8")), "public/" + f));
  }
  assert.equal(hits.length, 0, `названия видны пользователю в ${hits.length} местах:\n${show(hits)}`);
});

test("СТОРОЖ · тексты отказов: то, что показывается пользователю, названий не содержит", () => {
  const file = join(ROOT, "server", "error-text.js");
  assert.ok(existsSync(file), "server/error-text.js — единственное место, где живут тексты отказов для пользователя");
  const hits = [];
  for (const lit of literalsOf(readFileSync(file, "utf8"))) hits.push(...scanText(lit, "server/error-text.js"));
  assert.equal(hits.length, 0, `названия попали в текст отказа в ${hits.length} местах:\n${show(hits)}`);
});

test("СТОРОЖ · сообщение о падении называет файл и слово (FR-027)", () => {
  // Без этого падение сторожа через год будет нечитаемым: «ожидалось 0, получено 7» ничего не говорит.
  const hits = scanText("≈ 30 кредитов Scrapfly за страницу", "public/js/render.js");
  const msg = show(hits);
  assert.match(msg, /public\/js\/render\.js/);
  assert.match(msg, /scrapfly/);
});

test("СТОРОЖ · название источника сбора отзывов в клиенте не появляется", () => {
  // Сегодня его там нет вовсе (грепом ноль) — сторож закрепляет это состояние, а не чинит его.
  const dir = join(ROOT, "public", "js");
  const found = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".js"))) {
    const src = readFileSync(join(dir, f), "utf8");
    for (const lit of literalsOf(src)) if (/apify/i.test(lit)) found.push("public/js/" + f);
  }
  assert.deepEqual(found, []);
});
