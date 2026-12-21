// Справка — только администратору (решение владельца 2026-12-21).
//
// Проверяется ОТДАННАЯ СТРАНИЦА, а не исходник и не jsdom: вся суть правила в том, что текст
// Справки НЕ ДОЕЗЖАЕТ до браузера. Спрятанный стилем или скриптом раздел остался бы в разметке,
// в «просмотре кода» и в сохранённой странице — это уроки spec 025, 029 и 031.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { startApp, JSON_H } from "./helpers/app.js";

// Узнаваемые куски Справки: если они приехали — раздел приехал.
const MARKS = ['id="tab-help"', 'data-tab="help"', "Логика вердикта"];

let T, user, boss;
before(async () => { T = await startApp(); });
after(async () => { await T.close(); });
beforeEach(async () => {
  await T.db.reset();
  user = await T.userWithSession({ login: "anna", name: "Анна" });
  boss = await T.userWithSession({ login: "boss", name: "Босс", role: "admin" });
});

const page = async (who) => {
  const r = await T.call("GET", "/", who.headers);
  assert.equal(r.status, 200);
  return r.text();
};

test("обычный пользователь получает страницу БЕЗ Справки", async () => {
  const html = await page(user);
  for (const m of MARKS) assert.ok(!html.includes(m), `в странице не должно быть «${m}»`);
  // Приложение при этом целое: остальные вкладки на месте.
  for (const t of ["analysis", "history", "settings", "thresholds"]) {
    assert.ok(html.includes(`data-tab="${t}"`), `вкладка ${t} обязана остаться`);
  }
});

test("администратор получает страницу СО Справкой", async () => {
  const html = await page(boss);
  for (const m of MARKS) assert.ok(html.includes(m), `администратору «${m}» обязано прийти`);
});

test("/index.html — тот же ответ, что и «/»: обойти правило вторым адресом нельзя", async () => {
  const direct = await T.call("GET", "/index.html", user.headers);
  assert.equal(direct.status, 200);
  const html = await direct.text();
  for (const m of MARKS) assert.ok(!html.includes(m), `«${m}» не должно приехать и по /index.html`);
  assert.equal(html, await page(user), "оба адреса отдают одно и то же");
});

test("страница не кладётся в общий кэш: иначе чужой вариант достался бы не тому", async () => {
  const r = await T.call("GET", "/", user.headers);
  assert.match(r.headers.get("cache-control") || "", /no-store/);
  assert.match(r.headers.get("cache-control") || "", /private/);
});

test("без входа — по-прежнему перенаправление на вход, а не страница", async () => {
  // fetch в помощнике идёт по перенаправлению сам, поэтому смотрим, КУДА он пришёл,
  // а не на код ответа: 200 здесь — это уже страница входа.
  const r = await T.call("GET", "/", JSON_H);
  assert.ok(r.redirected, "ответ обязан быть перенаправлением");
  assert.match(r.url, /login\.html/);
  const html = await r.text();
  for (const m of MARKS) assert.ok(!html.includes(m), `«${m}» не должно приехать и без входа`);
});

test("вырезание не может «сработать вхолостую»: в исходнике раздел есть", () => {
  // Если разметка переедет и регулярное выражение перестанет совпадать, сервер обязан упасть
  // с понятной ошибкой, а не тихо отдать полную страницу. Здесь проверяем опору этого правила.
  const src = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  for (const m of MARKS) assert.ok(src.includes(m), `в исходнике «${m}» обязано быть`);
});

test("список вкладок строится по пришедшей странице, а не по памяти", () => {
  const app = readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  const line = app.split("\n").find((l) => l.startsWith("const TABS ="));
  assert.ok(line, "список вкладок должен существовать");
  assert.match(line, /filter\(/, "вкладки обязаны отсеиваться по наличию узла");
  assert.match(line, /getElementById/, "именно по наличию узла в странице");
});
