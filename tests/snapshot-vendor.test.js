// spec 031 · ВОРОТА SC-002 — НАЗВАНИЯ НЕ ПОКИДАЮТ ПРИЛОЖЕНИЕ.
//
// ДВЕ ПОЛОВИНЫ, И ВТОРАЯ ВАЖНЕЕ ПЕРВОЙ.
//
// Главная находка планирования (D9): снимок публичной ссылки строится НА СЕРВЕРЕ в момент создания
// и лежит в базе СЖАТЫМ. Значит моё первоначальное допущение «снимок рисуется свежим кодом, поэтому
// починка действует задним числом» НЕВЕРНО: выданные раньше ссылки уже несут название модели
// В САМИХ ДАННЫХ. Поэтому точек починки ДВЕ:
//   (1) перечень ключей при СОЗДАНИИ  — новые ссылки чистые;
//   (2) чистка при ОТДАЧЕ             — старые ссылки тоже.
// Подлог этих ворот (T047) убирает ВТОРУЮ, оставив первую: проверка нового снимка обязана остаться
// зелёной, а проверка старого — упасть. Без этого различия работа «починила форму», а не то,
// что видят читатели уже выданных ссылок.
//
// Третья проверка — автономный HTML: он кладёт в файл ВЕСЬ документ, и путь у него свой.

import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync, gunzipSync } from "node:zlib";
import { buildSnapshot, stripVendor } from "../shared/share-snapshot.js";
import { scanText } from "./forbidden-words.js";
import { vendorAnalysis, VENDOR } from "./vendor-hidden-user.test.js";

/** Всё, что ушло бы читателю: и строки, и числа. Проверяется СОДЕРЖИМОЕ, а не код. */
const asText = (o) => JSON.stringify(o);

test("ВОРОТА SC-002 (новая ссылка): в снимке нет ни модели, ни поставщика, ни стоимости", () => {
  const snap = buildSnapshot(vendorAnalysis(), { mode: "full", preparedBy: "кто-то" });
  const text = asText(snap);
  assert.equal(scanText(text).length, 0, "запрещённые слова в снимке: " + JSON.stringify(scanText(text).slice(0, 3)));
  assert.ok(!text.includes(VENDOR.model), "название модели вердикта уехало в снимок");
  assert.ok(!text.includes(VENDOR.patentModel), "название модели патентного скана уехало в снимок");
  assert.ok(!text.includes(VENDOR.provider), "название поставщика уехало в снимок");
  // Сверяем ПОЛЕ, а не число: 0.0012 встречается в настоящих долях кликов, и проверка по подстроке
  // падала бы на живых данных, ничего при этом не доказывая.
  assert.equal(snap.analysis.ai?.usage, undefined, "расход токенов и стоимость запроса уехали в снимок");
  assert.ok(!/"cost":/.test(JSON.stringify(snap.analysis.config || {})), "стоимость загрузки страниц уехала в снимок");
});

test("ВОРОТА SC-002 (новая ссылка): факт работы ИИ и дата в снимке ОСТАЮТСЯ", () => {
  // Вычистить всё подряд нельзя: читатель перестанет понимать, откуда взялся текст вердикта,
  // и решит, что его писал человек. Скрыто КАКОЙ ИИ, а не то, что он работал.
  const snap = buildSnapshot(vendorAnalysis(), { mode: "full", preparedBy: "кто-то" });
  assert.ok(snap.analysis.ai, "блок ИИ остаётся в снимке");
  assert.ok(snap.analysis.ai.createdAt, "дата выполнения остаётся");
  assert.ok(snap.analysis.ai.verdict, "сам вердикт остаётся");
});

test("ВОРОТА SC-002 (СТАРАЯ ссылка): снимок, уже лежащий в базе, чистится ПРИ ОТДАЧЕ", () => {
  // Снимок «из базы» — построенный ПРЕЖНИМ кодом, то есть с названиями внутри. Повторяем его
  // ровно так, как он лежит: сжатым блобом. Если чистка стоит только при создании, этот тест падает,
  // а предыдущие два проходят — и в этом вся его ценность.
  const old = buildSnapshot(vendorAnalysis(), { mode: "full", preparedBy: "кто-то" });
  old.analysis.ai = { ...(old.analysis.ai || {}), model: VENDOR.model, provider: VENDOR.provider, usage: { cost: 0.0012, promptTokens: 9000 } };
  old.analysis.patents = { ...(old.analysis.patents || {}), model: VENDOR.patentModel };
  const blob = gzipSync(Buffer.from(JSON.stringify(old), "utf8"));

  const served = stripVendor(JSON.parse(gunzipSync(blob).toString("utf8")));
  const text = asText(served);
  assert.equal(scanText(text).length, 0, "старая ссылка всё ещё отдаёт названия: " + JSON.stringify(scanText(text).slice(0, 3)));
  assert.ok(!text.includes(VENDOR.model), "модель вердикта из старого снимка долетела до читателя");
  assert.ok(!text.includes(VENDOR.patentModel), "модель патентного скана из старого снимка долетела до читателя");
  assert.equal(served.analysis.ai?.usage, undefined, "стоимость из старого снимка долетела до читателя");
  assert.ok(served.analysis.ai?.createdAt, "дата при чистке старого снимка не теряется");
});

test("ВОРОТА SC-002: чистка не трогает ни одного числа расчётов", () => {
  // Утверждение отрицательное и потому проверяется равенством: вердикт, Критерий 1 и Scorecard
  // обязаны остаться бит в бит. Работа объявлена ДОБАВОЧНОЙ, и это её условие приёмки.
  const a = vendorAnalysis();
  const before = JSON.stringify(a.results);
  const snap = buildSnapshot(a, { mode: "full", preparedBy: "кто-то" });
  assert.equal(JSON.stringify(a.results), before, "исходный анализ при построении снимка не меняется");
  assert.equal(JSON.stringify(snap.analysis.results?.verdict), JSON.stringify(a.results?.verdict), "вердикт в снимке прежний");
  assert.equal(JSON.stringify(snap.analysis.results?.criterion1), JSON.stringify(a.results?.criterion1), "Критерий 1 в снимке прежний");
  assert.equal(JSON.stringify(snap.analysis.results?.scorecard), JSON.stringify(a.results?.scorecard), "Scorecard в снимке прежний");
});

test("ВОРОТА SC-002: названия не остаются и в схеме, таблице и ТЗ этапа 2", () => {
  const snap = buildSnapshot(vendorAnalysis(), { mode: "full", preparedBy: "кто-то" });
  const c = snap.analysis.config || {};
  for (const [name, part] of [["схема полей", c.schema], ["таблица извлечения", c.table], ["ТЗ", c.tz]]) {
    if (!part) continue;
    assert.ok(!part.model, `${name}: название модели осталось в снимке`);
  }
});
