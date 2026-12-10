// spec 031 · T034 — РЕДАКЦИЯ ПРОВЕРЯЕТСЯ ЧЕРЕЗ HTTP, НА ОБОИХ МЕСТАХ ОТДАЧИ.
//
// Урок spec 029 записан прямо здесь: там ВСЕ тесты звали ядро напрямую и подсовывали хранилище сами,
// поэтому проводка маршрута оказалась дырой, живой сбор прошёл, деньги списались ($1.31), а в базе
// остался ноль строк. Вызов функции доказывает, что функция работает. Он НЕ доказывает, что её
// позвали там, где надо.
//
// Мест отдачи отказа ДВА, и у них разные пути в коде:
//   1) событие задачи (поток SSE)      — его видит открытая вкладка;
//   2) GET /api/jobs/:id               — его читает вкладка ПОСЛЕ перезагрузки страницы.
// Пропусти одно — и текст отказа долетит до человека целиком ровно в том случае, когда он нажал F5.
//
// Роль берётся из СЕАНСА в момент отдачи, поэтому клиент не может попросить «я админ»: оба запроса
// в этом тесте отличаются только cookie.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers/app.js";
import { startJob, getJob } from "../server/jobs.js";
import { scanText } from "./forbidden-words.js";

const RAW = "OpenRouter: недостаточно кредитов — пополните баланс на openrouter.ai/settings/credits";

let T, bossH, userH, jobId;

before(async () => {
  T = await startApp();
  bossH = (await T.userWithSession({ login: "boss-031", role: "admin" })).headers;
  userH = (await T.userWithSession({ login: "user-031", role: "user" })).headers;
  // Задача, завершившаяся отказом поставщика. Создаём её прямо в реестре: нас проверяет не то,
  // КАК она упала, а то, что увидят ДВЕ разные роли в ответах сервера.
  const started = startJob("analyze", async function* () {
    yield { event: "error", data: { code: "billing", message: RAW, retryable: false } };
  }, { niche: "n", userId: "x", userName: "x" });
  jobId = started.job.id;
  for (let i = 0; i < 50 && getJob(jobId)?.status === "running"; i++) await new Promise((r) => setTimeout(r, 20));
});
after(async () => { await T.close(); });

test("T034 · место 1 (поток событий): обычный пользователь не видит текста поставщика, администратор видит", async () => {
  const read = async (headers) => {
    const r = await fetch(`${T.base}/api/jobs/${jobId}/events`, { headers });
    assert.equal(r.status, 200);
    return await r.text();
  };
  const plain = await read(userH);
  const boss = await read(bossH);

  assert.ok(plain.includes("job_error"), "событие отказа обязано долетать: молчание читается как «зависло»");
  assert.ok(!plain.includes("openrouter.ai"), "адрес страницы пополнения баланса долетел до обычного пользователя");
  assert.equal(scanText(plain).length, 0, "в потоке событий у обычного пользователя не может быть названий: " + JSON.stringify(scanText(plain).slice(0, 2)));
  assert.match(plain, /администратор/i, "текст обязан отвечать на вопрос «ждать или звать администратора»");

  assert.ok(boss.includes("openrouter.ai"), "администратор перестал получать исходный текст — это ломает разбор поломок");
});

test("T034 · место 2 (чтение задачи после F5): то же правило", async () => {
  const plain = await (await fetch(`${T.base}/api/jobs/${jobId}`, { headers: userH })).json();
  const boss = await (await fetch(`${T.base}/api/jobs/${jobId}`, { headers: bossH })).json();

  assert.equal(plain.status, "error");
  assert.ok(!String(plain.error?.message).includes("openrouter.ai"), "после перезагрузки страницы текст поставщика долетел целиком");
  assert.equal(scanText(String(plain.error?.message)).length, 0);
  assert.equal(plain.error?.code, "billing", "код отказа обязан сохраниться: по нему вкладка решает, предлагать ли повтор");
  assert.equal(boss.error?.message, RAW, "администратор получает исходный текст дословно");
});

test("T034: в самой задаче текст остаётся ДОСЛОВНЫМ — редакция только при отдаче", () => {
  // Редакция «на записи» испортила бы текст администратору, а к одной задаче по spec 027 могут быть
  // подписаны обе роли сразу: второй пользователь ПРИСОЕДИНЯЕТСЯ к чужому прогону.
  assert.equal(getJob(jobId)?.error?.message, RAW);
});

test("T034: ответ о состоянии без входа не отдаёт список моделей, а закрытый — отдаёт только администратору", async () => {
  const h = await (await fetch(`${T.base}/api/health`)).json();
  assert.equal(h.models, undefined); assert.equal(h.provider, undefined); assert.equal(h.model, undefined);
  assert.equal(typeof h.running, "number", "running обязан остаться: по нему решается, можно ли выкатывать");
  assert.equal(typeof h.googleLogin, "boolean", "googleLogin обязан остаться: его читает страница входа");

  assert.equal((await fetch(`${T.base}/api/models`)).status, 401, "список моделей без входа не отдаётся");
  assert.equal((await fetch(`${T.base}/api/models`, { headers: userH })).status, 403, "обычному пользователю список моделей не отдаётся");
  const boss = await (await fetch(`${T.base}/api/models`, { headers: bossH })).json();
  assert.ok(Array.isArray(boss.models) && boss.models.length > 0, "администратор список моделей получает");
});
