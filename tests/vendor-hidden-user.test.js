// ВОРОТА SC-001 (spec 031, T008): обычный пользователь не видит НИ ОДНОГО названия модели,
// провайдера или внешнего сервиса — ни на одном экране.
//
// Проверяется СОДЕРЖИМЫМ отданной разметки, а не чтением кода: «в коде стоит условие» и
// «на экране ничего нет» — разные утверждения, и спутать их уже случалось (spec 025 и 029,
// где разметка ставила класс, которого в стилях не было, а jsdom об этом промолчал).
//
// Фикстура несёт НАСТОЯЩИЕ названия во всех семи местах, где они бывают: иначе ворота
// проходили бы на фикстуре с model: "mock" и не доказывали ничего.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { entryFixture } from "./helpers/entry-fixture.js";
import { withConfig } from "./helpers/config-fixture.js";
import { scanText } from "./forbidden-words.js";

const RENDER = readFileSync(new URL("../public/js/render.js", import.meta.url), "utf8");

/** Названия, которые приложение реально получает от сервера. */
export const VENDOR = {
  model: "aistudio/gemini-3.5-flash-lite",
  patentModel: "qwen/qwen3.8-27b:free",
  provider: "openrouter",
};

export function vendorAnalysis() {
  const a = withConfig(entryFixture());
  a.ai = {
    verdict: "rework", summary: "Проверка показа", decisiveGate: "gate1", criterion1Summary: "—",
    gates: [{ gate: "gate1", status: "fail", reasoning: "экономика" }],
    nextSteps: ["шаг"], risks: [], differentiation: [], recommendations: [],
    model: VENDOR.model, provider: VENDOR.provider,
    usage: { input: 1000, output: 500, cacheRead: 0, cost: 0.0012 },
    durationMs: 6000, createdAt: "2026-12-01T10:00:00Z",
  };
  a.patents = {
    status: "clear", summary: "пересечений нет", feature: "фича", candidatesTotal: 4, items: [],
    whiteSpaces: [], hotAreas: [], holders: [], queries: [], nextSteps: [],
    model: VENDOR.patentModel, source: "Google Patents", createdAt: "2026-12-01T10:00:00Z",
  };
  a.config.schema.model = VENDOR.model;
  a.config.table.model = VENDOR.model;
  a.config.table.cost = 390;
  if (a.config.tz) a.config.tz.model = VENDOR.model;
  return a;
}

/** Рисуем дашборд целиком в обоих этапах: секции этапа 2 иначе не попадут в разметку. */
export function drawAll(a, opts) {
  const dom = new JSDOM(`<!doctype html><html><body><div id="d"></div></body></html>`, { pretendToBeVisual: true, runScripts: "outside-only" });
  const w = dom.window; w.matchMedia = () => ({ matches: false }); w.HTMLCanvasElement.prototype.getContext = () => ({});
  class Chart { constructor() { } destroy() { } }
  Chart.defaults = { color: "", borderColor: "", font: {}, plugins: { legend: { labels: {} } } };
  w.Chart = Chart;
  w.eval(RENDER);
  const el = w.document.getElementById("d");
  let html = "";
  for (const stage of [1, 2, 3]) { w.FBARender.render(el, a, { ...opts, stage }); html += el.innerHTML; }
  return html;
}

test("ВОРОТА SC-001: в разметке обычного пользователя нет ни одного запрещённого слова", () => {
  const html = drawAll(vendorAnalysis(), { admin: false, selectedModel: VENDOR.model, selectedPatentModel: VENDOR.patentModel, pageLoad: true });
  const hits = scanText(html, "разметка");
  assert.equal(hits.length, 0, `пользователь видит названия в ${hits.length} местах:\n` +
    hits.slice(0, 10).map((h) => `«${h.word}» … ${h.excerpt}`).join("\n"));
});

test("ВОРОТА SC-001: пустого места вместо названия не остаётся — пометка про ИИ и дата на месте", () => {
  // Пустое место читается как «сломалось» (Edge Cases спеки): человек решит, что вердикт не выполнен.
  const html = drawAll(vendorAnalysis(), { admin: false, pageLoad: true });
  assert.match(html, /ИИ/, "пометка, что работу сделал ИИ, обязана остаться");
  // Дата рисуется локальным форматом («1 дек. 2026 г.»), поэтому сверяем год и месяц, а не точное написание:
  // привязка к одному написанию сделала бы ворота хрупкими там, где проверяется совсем другое.
  assert.ok(/2026/.test(html) && /дек/.test(html), "дата выполнения обязана остаться видимой");
});

test("ВОРОТА SC-001: ни токенов, ни стоимости запроса ИИ обычный пользователь не видит", () => {
  const html = drawAll(vendorAnalysis(), { admin: false, pageLoad: true });
  assert.ok(!/0\.0012/.test(html), "стоимость запроса ИИ пользователю не показывается");
  assert.ok(!/токены: вход/.test(html), "число токенов пользователю не показывается");
});
