// Экспорт всей истории и импорт JSON — только администратору (решение владельца 2026-12-16).
//
// Две половины проверяются РАЗНЫМИ способами, потому что у них разная природа:
//   1. ИМПОРТ закрыт на сервере — это настоящая граница, и её проверяем ЖИВЫМ запросом по роли.
//      Урок spec 029: тест, который зовёт ядро напрямую, проводку маршрута не видит вовсе.
//   2. ЭКСПОРТ собирается в браузере из данных, которые приложение законно показывает в «Истории».
//      Серверной половины у него нет, поэтому проверяем ПРОВОДКУ В ИСХОДНИКЕ: узлы удаляются
//      (а не прячутся стилем — jsdom css не применяет, уроки spec 025 и 029), и функция, которая
//      их удаляет, действительно ВЫЗЫВАЕТСЯ, а не просто объявлена (урок spec 021: таймер
//      существовал, но никто его не запускал).
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { startApp } from "./helpers/app.js";
import { fixtureAnalysis } from "./helpers/fixture-analysis.js";

const src = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

let T, user, boss;
before(async () => { T = await startApp(); });
after(async () => { await T.close(); });
beforeEach(async () => {
  await T.db.reset();
  user = await T.userWithSession({ login: "anna", name: "Анна" });
  boss = await T.userWithSession({ login: "boss", name: "Босс", role: "admin" });
});

test("импорт: обычному пользователю маршрут закрыт, администратору открыт", async () => {
  const a = fixtureAnalysis();
  const no = await T.call("POST", "/api/analyses/import", user.headers, { analysis: a });
  assert.equal(no.status, 403, "обычный пользователь не может импортировать");
  const body = await no.json();
  assert.deepEqual(Object.keys(body).sort(), ["error", "message"], "в отказе ничего, кроме кода и текста");

  const ok = await T.call("POST", "/api/analyses/import", boss.headers, { analysis: a });
  assert.equal(ok.status, 201, "администратору импорт открыт");

  // Отказ обязан быть именно отказом, а не тихим пропуском: анализ в базу не попал бы и без прав.
  const list = await (await T.call("GET", "/api/analyses", boss.headers)).json();
  assert.equal(list.total, 1, "в истории ровно один анализ — тот, что внёс администратор");
  assert.equal(list.items[0].createdBy.name, "Босс");
});

test("чтение истории обычному пользователю НЕ закрыто — закрыт только импорт", async () => {
  // Иначе правило вышло бы далеко за просьбу: человек должен видеть общую историю и работать в ней.
  const a = fixtureAnalysis();
  await T.call("POST", "/api/analyses/import", boss.headers, { analysis: a });
  const r = await T.call("GET", "/api/analyses", user.headers);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).total, 1);
});

test("кнопки экспорта и импорта удаляются у неадминистратора, и удаление действительно вызывается", () => {
  const app = src("../public/js/app.js");

  const fn = app.match(/function syncHistoryTools\(\)\s*\{[\s\S]*?\n\}/);
  assert.ok(fn, "функция, прячущая экспорт и импорт, должна существовать");
  const body = fn[0];

  assert.match(body, /role === "admin"/, "решение принимается по роли");
  for (const id of ["#hist-export", "#hist-import", "#hist-import-file"]) {
    assert.ok(body.includes(id), `узел ${id} должен попадать под удаление`);
  }
  assert.match(body, /\.remove\(\)/, "узлы именно УДАЛЯЮТСЯ, а не прячутся классом");
  assert.doesNotMatch(body, /classList/, "скрытие стилем здесь запрещено: в сохранённой странице узел остался бы");

  // Живой вызов, а не объявление: строка с вызовом не должна быть закомментирована.
  const called = app.split("\n").some((l) => !l.trim().startsWith("//") && /(^|[^\w.])syncHistoryTools\(\)/.test(l) && !l.includes("function syncHistoryTools"));
  assert.ok(called, "syncHistoryTools() обязана вызываться, а не просто существовать");
});

test("перенос локальной истории не предлагается тому, кому импорт закрыт", () => {
  // Он идёт тем же маршрутом: предложить и упереться в отказ — значит показать поломку там, где её нет.
  const app = src("../public/js/app.js");
  const fn = app.match(/async function offerLocalMigration\(\)\s*\{[\s\S]*?\n\}/);
  assert.ok(fn, "функция предложения переноса должна существовать");
  assert.match(fn[0], /role !== "admin"/, "неадминистратору перенос не предлагается");
});
