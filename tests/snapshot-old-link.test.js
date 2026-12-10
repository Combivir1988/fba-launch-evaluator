// spec 031 · ВОРОТА SC-002, ВТОРАЯ ПОЛОВИНА — СТАРАЯ ССЫЛКА, ЧЕРЕЗ ЖИВОЙ МАРШРУТ.
//
// ПОЧЕМУ ЭТОТ ФАЙЛ СУЩЕСТВУЕТ ОТДЕЛЬНО. Первая версия этой проверки звала `stripVendor` напрямую —
// и подлог T046 (убрать чистку ПРИ ОТДАЧЕ в server/shares.js, оставив правку перечня ключей)
// НЕ УРОНИЛ НИЧЕГО. Ядро работало, а проводка была дырой, и тест этого не видел.
// Это ДОСЛОВНОЕ повторение spec 029, где все тесты звали collect() напрямую, подсовывали хранилище
// сами, маршрут не передавал его вовсе — и живой сбор потерял $1.31.
//
// Поэтому здесь снимок кладётся В БАЗУ таким, каким его построил ПРЕЖНИЙ код (с названием модели
// внутри, сжатым), и читается ТЕМ ЖЕ запросом, которым его читает посторонний человек по ссылке.
// Ровно это и есть требование владельца: вычистить из УЖЕ ВЫДАННЫХ ссылок — и ни одной записи в базу.

import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { startApp } from "./helpers/app.js";
import { fixtureAnalysis } from "./helpers/fixture-analysis.js";
import { splitDoc } from "../shared/analysis.js";
import { scanText } from "./forbidden-words.js";

const OLD_MODEL = "aistudio/gemini-3.5-flash-lite";
const OLD_PROVIDER = "openrouter";

let T, anna, doc;
before(async () => { T = await startApp({ PUBLIC_RATE_LIMIT: "1000", PUBLIC_URL: "https://app.example" }); });
after(async () => { await T.close(); });
beforeEach(async () => {
  await T.db.reset();
  anna = await T.userWithSession({ login: "anna-031", name: "Анна" });
  doc = fixtureAnalysis(); const { core, aggregates } = splitDoc(doc);
  await T.call("PUT", `/api/analyses/${doc.id}`, anna.headers, { baseVersion: null, core });
  await T.call("PUT", `/api/analyses/${doc.id}/aggregates`, anna.headers, { baseVersion: 1, aggregates });
});

/** Ссылка, выданная ДО этой работы: снимок в базе подменяется на построенный прежним кодом. */
async function oldLink() {
  const sh = (await (await T.call("POST", `/api/analyses/${doc.id}/shares`, anna.headers, { mode: "full", expiresInDays: 30 })).json()).share;
  const row = (await T.db.query("SELECT snapshot_gz FROM shares WHERE id = $1", [sh.id])).rows[0];
  const snap = JSON.parse((await import("node:zlib")).gunzipSync(row.snapshot_gz).toString("utf8"));
  snap.analysis.ai = { ...(snap.analysis.ai || {}), verdict: "no_go", createdAt: "2026-10-19T10:00:00.000Z", model: OLD_MODEL, provider: OLD_PROVIDER, usage: { cost: 0.0012, promptTokens: 9000, completionTokens: 800 } };
  snap.analysis.patents = { ...(snap.analysis.patents || {}), model: OLD_MODEL };
  await T.db.query("UPDATE shares SET snapshot_gz = $2 WHERE id = $1", [sh.id, gzipSync(Buffer.from(JSON.stringify(snap), "utf8"))]);
  return sh;
}

test("ВОРОТА SC-002: ссылка, выданная ДО работы, отдаёт снимок БЕЗ названия модели", async () => {
  const sh = await oldLink();
  const r = await fetch(T.base + "/api/public/shares/" + sh.path.slice(3)); // без cookie — как посторонний
  assert.equal(r.status, 200);
  const body = await r.text();

  assert.ok(!body.includes(OLD_MODEL), "старая ссылка всё ещё называет модель постороннему человеку");
  assert.ok(!body.includes(OLD_PROVIDER), "старая ссылка всё ещё называет поставщика");
  assert.ok(!body.includes('"cost":0.0012'), "старая ссылка всё ещё показывает стоимость запроса");
  assert.equal(scanText(body).length, 0, "запрещённые слова в ответе по старой ссылке: " + JSON.stringify(scanText(body).slice(0, 3)));

  // Факт работы ИИ и дата остаются: вычистив всё, мы заставили бы читателя думать, что текст писал человек.
  const snap = JSON.parse(body).snapshot;
  assert.equal(snap.analysis.ai.createdAt, "2026-10-19T10:00:00.000Z", "дата выполнения потерялась");
  assert.equal(snap.analysis.ai.verdict, "no_go", "сам вердикт потерялся");
});

test("ВОРОТА SC-002: чинится ОТДАЧА, а не данные — в базе снимок остаётся прежним", async () => {
  // Требование становится правдой БЕЗ ЕДИНОЙ ЗАПИСИ В БАЗУ (решение владельца: ничего не удалять).
  // Если бы чистка переписывала хранимый блоб, это был бы необратимый шаг на живых данных.
  const sh = await oldLink();
  const before = (await T.db.query("SELECT snapshot_gz FROM shares WHERE id = $1", [sh.id])).rows[0].snapshot_gz;
  await fetch(T.base + "/api/public/shares/" + sh.path.slice(3));
  await fetch(T.base + "/api/public/shares/" + sh.path.slice(3));
  const after = (await T.db.query("SELECT snapshot_gz FROM shares WHERE id = $1", [sh.id])).rows[0].snapshot_gz;
  assert.equal(Buffer.compare(Buffer.from(before), Buffer.from(after)), 0, "отдача ссылки переписала снимок в базе — этого делать нельзя");
});

test("ВОРОТА SC-002: НОВАЯ ссылка чиста и без чистки при отдаче", async () => {
  // Эта половина обязана остаться зелёной под подлогом T046: он убирает ВТОРУЮ точку, а первая
  // (перечень ключей при создании) остаётся. Разница между двумя половинами — и есть смысл подлога.
  const sh = (await (await T.call("POST", `/api/analyses/${doc.id}/shares`, anna.headers, { mode: "full", expiresInDays: 30 })).json()).share;
  const body = await (await fetch(T.base + "/api/public/shares/" + sh.path.slice(3))).text();
  assert.equal(scanText(body).length, 0);
  assert.ok(!/"model":/.test(body), "в новом снимке осталось поле модели");
});
