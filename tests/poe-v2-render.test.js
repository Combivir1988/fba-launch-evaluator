// spec 032 — экран на файле нового формата Amazon: периоды названы, отсутствующее названо отсутствующим,
// неполный файл не выглядит как пустая ниша (ворота SC-006 по СОДЕРЖИМОМУ текста, SC-009).
// jsdom не применяет CSS, поэтому здесь проверяется только текст разметки; видимость — в настоящем браузере.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { fixtureAnalysisV2, rawV2With } from "./helpers/fixture-analysis-v2.js";
import { fixtureAnalysis } from "./helpers/fixture-analysis.js";
import { buildSnapshot } from "../shared/share-snapshot.js";

const RENDER = readFileSync(new URL("../public/js/render.js", import.meta.url), "utf8");
function draw(a, opts = {}) {
  const dom = new JSDOM(`<!doctype html><html><body><div id="d"></div></body></html>`, { pretendToBeVisual: true, runScripts: "outside-only" });
  const w = dom.window; w.matchMedia = () => ({ matches: false }); w.HTMLCanvasElement.prototype.getContext = () => ({});
  class Chart { constructor() {} destroy() {} } Chart.defaults = { color: "", borderColor: "", font: {}, plugins: { legend: { labels: {} } } }; w.Chart = Chart;
  w.eval(RENDER); const el = w.document.getElementById("d"); w.FBARender.render(el, a, opts); return el;
}
const text = (el, sel) => (el.querySelector(sel)?.textContent || "").replace(/\s+/g, " ");

test("SC-009: на образце нового формата периоды названы, годового «360» у показателей ниши нет", () => {
  const el = draw(fixtureAnalysisV2());
  const ov = text(el, "#sec-overview");
  assert.match(ov, /SV ниши за год/); assert.match(ov, /20[\s  ]?275/); assert.match(ov, /сумма 12 месяцев/); assert.match(ov, /за 30 дн\. 1[\s  ]?586/);
  assert.doesNotMatch(ov, /T360/, "подписи годового периода на файле нового формата быть не может");
  assert.match(ov, /Возвраты\s*нет данных/); assert.match(ov, /введите её в панели/);
  assert.match(ov, /207 \/ 111/, "товары и бренды — последней месячной точки");
  const trend = text(el, "#sec-trend");
  assert.match(trend, /по месяцам/); assert.match(trend, /Слабых месяцев из 12/); assert.match(trend, /Поисковый объём, мес\./);
  assert.doesNotMatch(trend, /нед\./, "месячная точка не называется неделей");
  const all = el.textContent;
  assert.doesNotMatch(all, /за 360 дн|T360|годовая/, "нигде на экране нового формата нет годового периода Amazon");
  assert.match(text(el, "#sec-structure"), /Выведено из месячных точек Amazon/);
  assert.match(text(el, "#sec-structure"), /111/);
  assert.match(text(el, "#sec-criterion1"), /не сообщает число успешных запусков/);
});

test("ВОРОТА SC-006: файл без списка товаров называет недостающую часть и не выглядит как пустая ниша", () => {
  const el = draw(fixtureAnalysisV2({ raw: rawV2With((o, ops) => { delete ops.GetPurchaseIntentAsinMetrics; }) }));
  const all = el.textContent.replace(/\s+/g, " ");
  assert.match(all, /Файл ниши неполный: в нём нет списка товаров/);
  assert.match(all, /Соберите нишу ещё раз/);
  assert.match(all, /пусты по этой причине, а не потому, что в нише ничего нет/);
  assert.doesNotMatch(all, /конкурентов нет|товаров нет|в нише нет товаров/i);
});

test("ВОРОТА SC-006: пустой список товаров — другое состояние: предупреждения о неполном файле нет", () => {
  const el = draw(fixtureAnalysisV2({ raw: rawV2With((o, ops) => { ops.GetPurchaseIntentAsinMetrics.data.purchaseIntentAsinMetrics = []; }) }));
  assert.doesNotMatch(el.textContent, /Файл ниши неполный/);
});

test("публичная ссылка на анализе нового формата несёт те же подписи периодов", () => {
  const a = fixtureAnalysisV2(); const snap = buildSnapshot(a, { mode: "full" });
  assert.equal(snap.analysis.results.poeInfo.format, 2);
  const el = draw(snap.analysis, { static: true });
  assert.match(text(el, "#sec-overview"), /SV ниши за год/); assert.doesNotMatch(el.textContent, /T360/);
});

test("экран файла прежнего формата не изменился: годовые подписи и недели на месте", () => {
  const el = draw(fixtureAnalysis());
  assert.match(text(el, "#sec-overview"), /SV ниши T360/); assert.match(text(el, "#sec-trend"), /недель/);
  assert.doesNotMatch(el.textContent, /Файл ниши неполный|SV ниши за год|Слабых месяцев/);
});
