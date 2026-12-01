// spec 028 — ВОРОТА. Пишутся ДО правки ядра.
//
// ПОЧЕМУ SC-002 ЗДЕСЬ ИНАЯ, ЧЕМ В spec.md (research D3, решение принято замером):
// исходная формулировка — «доля переключений, двигающих цену, не падает ни у одной из тринадцати
// отзывчивых ниш» — НЕВЫПОЛНИМА ни одним изменением меры: замерены простая медиана и три стели веса
// (1/2, 1/3, 1/4), и каждая ухудшает от 2 до 8 ниш из 13, а стеля 1/2 не меняет вообще ничего.
// Вдобавок сама доля сдвигов засчитывает ШУМ: ниша с ОДНИМ аналогом в группе «отзывчива» на 56 %,
// потому что единственный листинг меняется при каждом переключении, — это не работающий блок,
// а его отсутствие.
// Поэтому ворота строже и доказуемее: работа не трогает меру вовсе, значит там, где группа аналогов
// находится БЕЗ смягчения, результат обязан совпадать с прежним расчётом ТОЧНО — равенством,
// а не неравенством. На живых данных это 21 ниша из 23 (число проверяется живой сверкой с
// tests/fixtures/price-baseline.json, здесь проверяется сам инвариант).
//
// ПОЧЕМУ КОНТРОЛЬНОГО ОТПЕЧАТКА СРЕДИ ОПОР SC-004 НЕТ (T009):
// `priceConfig` исключён из tests/helpers/results-hash.js:42 ЦЕЛИКОМ — вместе с `productLine`
// и `priceDistribution`. Отпечаток промолчит, даже если эта работа сломает всё, что считает блок.
// Привычная формулировка «отпечаток не сдвинулся» здесь не доказала бы НИЧЕГО, и это сказано вслух
// ровно так же, как в самом results-hash.js сказано про ворота иного рода в спеках 019, 020, 022, 026.
// Поэтому SC-004 держится на двух ИЗМЕРИМЫХ опорах:
//   (а) вердикт / Критерий 1 / Scorecard / экономика не зависят от priceChoice вообще
//       (живой замер: подмена выбора меняет цену у 19 анализов из 23, вердикт — у 0);
//   (б) товарная линейка (spec 025) не заходит в изменяемую ветку
//       (живой замер: 0 вариантов из 66 в 21 нише).
import test from "node:test";
import assert from "node:assert/strict";
import { priceByConfig } from "../shared/price-config.js";
import { configStats } from "../shared/config-stats.js";
import { mergeExtraction } from "../shared/config-extract.js";
import { compute } from "../shared/compute.js";
import { entryFixture } from "./helpers/entry-fixture.js";
import { withConfig } from "./helpers/config-fixture.js";
import { readJson } from "./helpers.js";

const asin = (i) => "B0" + String(i).padStart(8, "0");
const TIERS = [1, 0.8, 0.6];

// Ниша, где группа аналогов находится БЕЗ смягчения: 12 листингов, доминанта BT + 9 зон у шести.
const schema = { fields: [
  { id: "conn", name: "Подключение", type: "choice", unit: null, options: ["BT", "wire"], hint: "" },
  { id: "zones", name: "Зоны", type: "number", unit: "шт", options: [], hint: "" },
] };
function build() {
  const spec = [...Array(6).fill(["BT", 9, 100]), ...Array(3).fill(["BT", 6, 60]), ...Array(3).fill(["wire", 9, 70])];
  const asins = spec.map((_, i) => asin(i + 1));
  const xray = { asins: spec.map(([, , p], i) => ({ asin: asins[i], brand: "b", price: p + (i % 3) * 5, asinRevenue: (12 - i) * 10000, asinSales: 10 })), flags: {}, columns: {} };
  const listings = Object.fromEntries(asins.map((a) => [a, { asin: a, fetchedAt: "2026-09-23", title: "t", bullets: [], specs: [], promo: null }]));
  const items = spec.map(([c, z], i) => ({ asin: asins[i], values: [{ field: "conn", value: c, source: "specs" }, { field: "zones", value: z, source: "specs" }] }));
  const config = { schema, table: mergeExtraction({ schema, items, listings, asins }) };
  const stats = configStats(config, xray, { th: { numericDistinctMax: 12 } }).whole;
  return { config, stats, xray, listings };
}

// ЭТАЛОН ПРЕЖНЕГО ОТБОРА, написанный в тесте заново (приём ворот SC-002 из spec 020):
// ступени без смягчения. Если ядро начнёт отличаться там, где группа и так находится, — это видно.
function referenceSelection({ config, stats, xray, choice = {}, minAnalogs = 5 }) {
  const byAsin = new Map((xray.asins || []).map((x) => [x.asin, x]));
  const sel = (schema.fields || []).map((f) => {
    const st = stats.fields.find((x) => x.id === f.id);
    const has = Object.prototype.hasOwnProperty.call(choice, f.id);
    const raw = has ? choice[f.id] : (st?.dominant?.value ?? null);
    return { id: f.id, type: f.type, value: raw === null || raw === undefined || raw === "" ? null : raw };
  }).filter((f) => f.value !== null);
  const eq = (type, a, b) => type === "number" ? Number(a) === Number(b) : String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();
  const scored = Object.entries(config.table.rows).map(([as, r]) => {
    const x = byAsin.get(as);
    const hits = sel.filter((f) => eq(f.type, r.values?.[f.id]?.value, f.value)).length;
    return { asin: as, ratio: sel.length ? hits / sel.length : 0, price: Number.isFinite(x?.price) ? x.price : null };
  }).filter((s) => s.price !== null);
  for (const t of TIERS) { const a = scored.filter((s) => s.ratio >= t - 1e-9); if (a.length >= minAnalogs) return { tier: t, analogs: a.length, asins: a.map((s) => s.asin).sort() }; }
  return { tier: null, analogs: 0, asins: [] };
}

test("SC-002 — где группа находится БЕЗ смягчения, отбор совпадает с прежним ТОЧНО", () => {
  const { config, stats, xray, listings } = build();
  for (const choice of [{}, { conn: "wire" }, { zones: 6 }, { conn: "BT", zones: 9 }]) {
    const pc = priceByConfig({ config, stats, xray, listings, choice, th: { minAnalogs: 5, marginMin: 0.3 } });
    const ref = referenceSelection({ config, stats, xray, choice });
    if (ref.tier === null) continue; // такие случаи проверяют ворота SC-003, здесь речь о нетронутых
    assert.equal(pc.tier, ref.tier, `ступень при выборе ${JSON.stringify(choice)}`);
    assert.equal(pc.analogs, ref.analogs, `число аналогов при выборе ${JSON.stringify(choice)}`);
    assert.deepEqual([...(pc.analogAsins || [])].sort(), ref.asins, `СОСТАВ группы при выборе ${JSON.stringify(choice)}`);
    assert.equal(pc.fallback ?? null, null, "ветка «цена по всей области» тут не нужна");
    assert.equal(pc.relaxed ?? null, null, "смягчения тут быть не должно — именно это даёт «ниша бит в бит»");
    assert.equal(pc.priceMeasure, "weighted-median", "мера цены не меняется этой работой");
  }
});

test("SC-002 — базовый замер на месте и говорит, с чем сверяться живой проверке", () => {
  const b = readJson("price-baseline.json");
  assert.equal(b.counted, 23, "ниш с таблицей этапа 2 в базовом замере");
  assert.equal(b.dead, 2, "мёртвых ниш ДО работы");
  assert.equal(b.quiet, 10, "неотзывчивых (≤5 % переключений) ДО работы");
  assert.equal(b.items.length, 23);
  assert.ok(b.items.every((x) => x.groupHash !== undefined), "состав группы записан хешем у каждой");
  assert.equal(b.items.filter((x) => x.fallback === "scope").length, 2);
  // 21 нетронутая = все, кроме двух мёртвых. Это и есть число, которое обязана подтвердить живая сверка.
  assert.equal(b.items.filter((x) => x.fallback !== "scope").length, 21);
  assert.equal(b.expected.deadAfter, 0);
  assert.equal(b.expected.untouched, 21);
  assert.ok(JSON.stringify(b).toLowerCase().includes("ниш") , "фикстура на русском");
  assert.ok(!/"niche"|"title"|"asin"/i.test(JSON.stringify(b)), "названий ниш и ASIN в фикстуре нет: она уходит в публичный репозиторий");
});

test("SC-004 (а) — вердикт, Критерий 1, Scorecard и экономика не зависят от выбора конфигурации", () => {
  const a = withConfig(entryFixture());
  const before = compute(a);
  assert.ok(before.priceConfig && Number.isFinite(before.priceConfig.market), "цена конфигурации посчитана");
  // подменяем выбор на ЗАВЕДОМО другой: первое значение, отличное от текущего, по каждому полю
  const alt = {};
  for (const f of before.priceConfig.fields || []) {
    const other = (f.values || []).find((v) => String(v.value) !== String(f.value));
    if (other) alt[f.id] = other.value;
  }
  assert.ok(Object.keys(alt).length > 0, "есть что подменить");
  const b = JSON.parse(JSON.stringify(a)); b.config.priceChoice = alt;
  const after = compute(b);
  assert.notEqual(after.priceConfig.market, before.priceConfig.market, "подмена действительно поменяла цену конфигурации");
  assert.deepEqual(after.verdict, before.verdict, "вердикт не читает цену конфигурации");
  assert.deepEqual(after.criterion1, before.criterion1, "Критерий 1 не читает цену конфигурации");
  assert.deepEqual(after.scorecard, before.scorecard, "Scorecard не читает цену конфигурации");
  assert.deepEqual(after.economics, before.economics, "экономика не читает цену конфигурации");
});

// На общей фикстуре товарной линейки нет (status no_variations), и тест по ней НИЧЕГО БЫ НЕ ДОКАЗАЛ —
// это ровно та ловушка, на которой в spec 025 дважды не падали собственные ворота. Поэтому проверяется
// не «линейка не сломалась», а СВОЙСТВО, на котором линейка держится: цена варианта линейки считается
// с requireFields, и ось ОБЯЗАНА совпасть точно в любой группе, какой бы та ни получилась.
// Живой замер отдельно: вариантов линейки, попадающих в изменяемую ветку, 0 из 66 в 21 нише.
test("SC-004 (б) — ось товарной линейки совпадает точно в любой группе (spec 025 не ломается)", () => {
  const { config, stats, xray, listings } = build();
  const byAsin = new Map(xray.asins.map((x) => [x.asin, x]));
  for (const want of ["BT", "wire"]) {
    for (const zones of [9, 6, 42]) { // 42 — значения нет ни у кого: группа по всем полям не соберётся
      const pc = priceByConfig({ config, stats, xray, listings, choice: { conn: want, zones }, th: { minAnalogs: 5, marginMin: 0.3 }, requireFields: ["conn"] });
      if (!pc || !pc.analogs) continue;
      for (const as of pc.analogAsins || []) {
        assert.ok(byAsin.has(as));
        const v = config.table.rows[as]?.values?.conn?.value;
        assert.equal(String(v), want, `аналог ${as} попал в группу с чужим значением оси (${v} вместо ${want}) — это дефект, который чинила spec 025`);
      }
    }
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// SC-001 — проверяется СОДЕРЖИМЫМ разметки, а не наличием кода.
// ─────────────────────────────────────────────────────────────────────────────
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const RENDER = readFileSync(new URL("../public/js/render.js", import.meta.url), "utf8");
function drawPriceBlock(priceConfig) {
  const dom = new JSDOM(`<!doctype html><html><body><div id="d"></div></body></html>`, { pretendToBeVisual: true, runScripts: "outside-only" });
  const w = dom.window; w.matchMedia = () => ({ matches: false }); w.HTMLCanvasElement.prototype.getContext = () => ({});
  class Chart { constructor() {} destroy() {} } Chart.defaults = { color: "", borderColor: "", font: {}, plugins: { legend: { labels: {} } } }; w.Chart = Chart;
  w.eval(RENDER);
  const a = withConfig(entryFixture());
  a.results = compute(a); a.results.priceConfig = priceConfig;
  const el = w.document.getElementById("d");
  w.FBARender.render(el, a, {});
  return el.querySelector(".pricebox");
}

test("SC-001 — при пустом отборе числа нет, кнопки нет и названо, ЧТО не сошлось", () => {
  const a = withConfig(entryFixture());
  const real = compute(a).priceConfig;
  const none = { ...real, market: null, entry: null, ceiling: null, marketEff: null, analogs: 0, tier: null,
    answerState: "none", relaxed: null, relaxedOf: null, missReason: "no_such_combination", pinned: null, plateauShare: null, warn: "аналогов с такой конфигурацией в нише нет" };
  const box = drawPriceBlock(none);
  assert.ok(box, "блок нарисован");
  const txt = box.textContent;
  assert.ok(!box.querySelector('[data-action="price-apply"]'), "кнопки «Подставить в экономику» быть не должно");
  assert.ok(!/Рыночная цена/.test(txt), "крупной карточки с ценой быть не должно");
  assert.ok(/аналогов нет|аналогов под это сочетание нет|аналогов не|Под выбранное сочетание аналогов нет/i.test(txt), "сказано, что аналогов нет");
  assert.ok(/никто не торгует|не заполнены/i.test(txt), "названа ПРИЧИНА, почему отбор не сошёлся");
  assert.ok(!/цена по всем листингам|по всей области/i.test(txt), "прежней подачи (цена всей ниши как ответ) больше нет");

  // А там, где аналоги есть, ничего из этого не появляется.
  const ok = drawPriceBlock(real);
  assert.ok(ok.querySelector('[data-action="price-apply"]'), "обычный случай: кнопка на месте");
  assert.ok(/Рыночная цена/.test(ok.textContent));
  assert.ok(!/смягчить отбор нечем/.test(ok.textContent), "лишних оговорок в обычном случае нет");
});

test("SC-001 — состояния «один лидер» и «стоят одинаково» названы словами, а не только числом", () => {
  const a = withConfig(entryFixture());
  const real = compute(a).priceConfig;
  const pinned = drawPriceBlock({ ...real, answerState: "pinned", pinned: { share: 0.82, price: real.market, asin: "B000000001" }, plateauShare: 0.1, relaxed: null });
  assert.match(pinned.textContent, /цену держит один лидер/i);
  assert.match(pinned.textContent, /82\s*%/, "названа доля выручки группы");
  const plateau = drawPriceBlock({ ...real, answerState: "plateau", pinned: null, plateauShare: 0.73, relaxed: null });
  assert.match(plateau.textContent, /все аналоги стоят одинаково/i);
  const relaxed = drawPriceBlock({ ...real, answerState: "relaxed", pinned: null, plateauShare: 0.1, relaxed: [{ id: "x", name: "Материал салфеток", matched: 2 }], relaxedOf: 19 });
  assert.match(relaxed.textContent, /смягчением/i);
  assert.match(relaxed.textContent, /Материал салфеток/, "отброшенные характеристики названы поимённо");
  // обычный случай молчит — предупреждение не становится постоянным фоном (FR-004)
  const plain = drawPriceBlock({ ...real, answerState: "analogs", pinned: null, plateauShare: 0.1, relaxed: null });
  assert.ok(!/один лидер|стоят одинаково|смягчением/i.test(plain.textContent));
});
