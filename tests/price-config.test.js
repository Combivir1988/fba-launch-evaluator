// spec 013: цена по конфигурации — аналоги по совпадению полей, ступени 100/80/60 %, взвешенные квантили, вклад полей, ориентир себестоимости, выбор пользователя.
import test from "node:test";
import assert from "node:assert/strict";
import { priceByConfig, wquantile, parseRange } from "../shared/price-config.js";
import { configStats } from "../shared/config-stats.js";
import { mergeExtraction } from "../shared/config-extract.js";
import { entryFixture } from "./helpers/entry-fixture.js";
import { withConfig } from "./helpers/config-fixture.js";
import { compute } from "../shared/compute.js";
import { economics } from "../shared/economics.js";
import { mergeThresholds } from "../shared/thresholds.js";

const asin = (i) => "B0" + String(i).padStart(8, "0");
const schema = { fields: [{ id: "conn", name: "Подключение", type: "choice", unit: null, options: ["BT", "wire"], hint: "" }, { id: "zones", name: "Зоны", type: "number", unit: "шт", options: [], hint: "" }, { id: "note", name: "УТП", type: "text", unit: null, options: [], hint: "" }] };
function build() {
  // 12 листингов: BT+9 зон — 6 шт по $90–110 (лидеры), BT+6 — 3 шт по $60, wire+9 — 3 шт по $70
  const spec = [...Array(6).fill(["BT", 9, 100]), ...Array(3).fill(["BT", 6, 60]), ...Array(3).fill(["wire", 9, 70])];
  const asins = spec.map((_, i) => asin(i + 1));
  const xray = { asins: spec.map(([c, z, p], i) => ({ asin: asins[i], brand: "b", price: p + (i % 3) * 5, asinRevenue: (12 - i) * 10000, asinSales: 10 })), flags: {}, columns: {} };
  const listings = Object.fromEntries(asins.map((a, i) => [a, { asin: a, fetchedAt: "2026-09-23", title: "t", bullets: [], specs: [], promo: i === 0 ? { coupon: { value: 10, unit: "%" }, hasPromo: true } : null }]));
  const items = spec.map(([c, z], i) => ({ asin: asins[i], values: [{ field: "conn", value: c, source: "specs" }, { field: "zones", value: z, source: "specs" }, { field: "note", value: "x", source: "title" }] }));
  const config = { schema, table: mergeExtraction({ schema, items, listings, asins }) };
  const stats = configStats(config, xray, { th: { numericDistinctMax: 12 } }).whole;
  return { config, stats, xray, listings };
}

test("wquantile: взвешенная медиана и квантили", () => {
  assert.equal(wquantile([{ v: 10, w: 1 }, { v: 20, w: 1 }, { v: 100, w: 8 }], 0.5), 100); assert.equal(wquantile([{ v: 10, w: 1 }, { v: 20, w: 1 }, { v: 30, w: 1 }], 0.25), 10); assert.equal(wquantile([], 0.5), null);
});

test("по умолчанию — доминанты; аналоги с полным совпадением; медиана по выручке; текстовые поля не участвуют", () => {
  const { config, stats, xray, listings } = build();
  const pc = priceByConfig({ config, stats, xray, listings, inputs: { referralPct: 0.15, fbaFee: 5 }, th: { minAnalogs: 5, marginMin: 0.3 } });
  assert.deepEqual(pc.fields.map((f) => f.id), ["conn", "zones"]); assert.equal(pc.fields[0].value, "BT"); assert.equal(pc.fields[1].value, 9); assert.equal(pc.selectedCount, 2);
  assert.equal(pc.tier, 1); assert.equal(pc.analogs, 6); assert.ok(pc.market >= 100 && pc.market <= 110); assert.ok(pc.entry <= pc.market && pc.ceiling >= pc.market); assert.equal(pc.warn, null);
  assert.ok(pc.marketEff <= pc.market, "купон у лидера снижает цену с учётом купонов"); assert.equal(pc.cogsCeiling, Math.round((pc.market * 0.85 - 5 - pc.market * 0.3) * 100) / 100);
  assert.deepEqual(pc.contributions.map((c) => c.isDominant), [true, true]); assert.equal(pc.leaderAsin, asin(1));
});

test("выбор пользователя: другое значение → другие аналоги и вклад; «не важно» снимает поле; мало аналогов → ступень 60 % и предупреждение", () => {
  const { config, stats, xray, listings } = build();
  const wire = priceByConfig({ config, stats, xray, listings, choice: { conn: "wire" }, th: { minAnalogs: 5, marginMin: 0.3 } });
  assert.equal(wire.analogs, 3, "полное совпадение только у 3 (BT+9 совпадает лишь наполовину и не проходит даже ступень 60 %)"); assert.equal(wire.tier, 1, "ступени не помогли — берём лучшую с ≥ 3 аналогами"); assert.match(wire.warn, /аналогов мало \(3\)/);
  const c = wire.contributions.find((x) => x.id === "conn"); assert.equal(c.isDominant, false); assert.ok(c.delta < 0, "провод дешевле BT"); assert.equal(c.dominant, "BT");
  const any = priceByConfig({ config, stats, xray, listings, choice: { conn: null }, th: { minAnalogs: 5, marginMin: 0.3 } }); assert.equal(any.selectedCount, 1); assert.equal(any.analogs, 9, "9 зон у 9 листингов"); assert.equal(any.tier, 1);
  const none = priceByConfig({ config, stats, xray, listings, choice: { conn: null, zones: null }, th: {} }); assert.equal(none.market, null); assert.match(none.warn, /выберите/);
  const six = priceByConfig({ config, stats, xray, listings, choice: { conn: "BT", zones: 6 }, th: { minAnalogs: 2, marginMin: 0.3 } }); assert.equal(six.analogs, 3); assert.equal(six.tier, 1); assert.ok(six.market >= 60 && six.market <= 70);
});

test("compute: results.priceConfig есть при таблице этапа 2 и хранит выбор из config.priceChoice; без Xray/таблицы — null", () => {
  const a = withConfig(entryFixture(), { tz: false }); assert.ok(a.results.priceConfig && a.results.priceConfig.fields.length >= 2);
  const f = a.results.priceConfig.fields.find((x) => x.type === "choice" && x.values.length > 1); a.config.priceChoice = { [f.id]: f.values[1].value }; a.results = compute(a);
  assert.equal(String(a.results.priceConfig.fields.find((x) => x.id === f.id).value), String(f.values[1].value));
  assert.equal(entryFixture().results.priceConfig, null);
});

test("числовое поле с интервалами («6–15», «от 50») разбирается как диапазон", () => {
  assert.deepEqual(parseRange("6–15"), [6, 15]); assert.deepEqual(parseRange("от 50"), [50, Infinity]);
  assert.deepEqual(parseRange("до 10"), [-Infinity, 10]); assert.equal(parseRange("Ocean"), null); assert.equal(parseRange("12"), null);
});

// spec 028 НАМЕРЕННО отменяет поведение, которое вводила spec 013. Прежде при пустом отборе
// показывалась цена по ВСЕМ листингам области: это выглядело ответом, но от выбора человека не зависело
// вовсе — замер на живой нише дал 125 переключений и НИ ОДНОГО сдвига цены, и по-другому быть не могло.
// Теперь: сначала смягчаем отбор; если смягчать нечего — числа НЕТ, и названо, что не сошлось.
test("spec 028 · SC-001 — когда смягчать нечего, числа нет и названо, что не сошлось", () => {
  const { config, stats, xray, listings } = build();
  const pc = priceByConfig({ config, stats, xray, listings, choice: { conn: "нет такого", zones: 999 }, inputs: {}, th: { minAnalogs: 5, marginMin: 0.3 } });
  assert.equal(pc.answerState, "none");
  assert.equal(pc.market, null, "число, которое ни на что не реагирует, не выдаётся за ориентир");
  assert.equal(pc.analogs, 0, "двенадцать листингов области аналогами не были и не названы ими");
  assert.equal(pc.missReason, "no_such_combination", "пустых клеток нет — значит такого сочетания на рынке не встречается");
  const ok = priceByConfig({ config, stats, xray, listings, choice: { conn: "BT", zones: 9 }, inputs: {}, th: { minAnalogs: 5, marginMin: 0.3 } });
  assert.equal(ok.fallback, null, "когда аналоги есть, ничего не меняется");
  assert.equal(ok.relaxed, null);
});

test("потолок себестоимости согласован с экономикой: при COGS = потолку маржа ПОСЛЕ рекламы ровно минимальная", () => {
  const { config, stats, xray, listings } = build();
  const inputs = { referralPct: 0.15, fbaFee: 5, shippingPerUnit: 2.4, cpc: 1.2, cvr: 0.1, ppcShare: 0.7, unitsPerDay: 10 };
  const th = { minAnalogs: 5, marginMin: 0.3, cheapPrice: 25, cheapMarginMin: 0.4 };
  const pc = priceByConfig({ config, stats, xray, listings, inputs, th });
  const ad = (1.2 / 0.1) * 0.7; // стоимость заказа × доля продаж с рекламы
  assert.equal(pc.adCostPerUnit, Math.round(ad * 100) / 100); assert.equal(pc.cogsCeilingAfterAds, true);
  assert.equal(pc.cogsCeiling, Math.round((pc.market * (1 - 0.15 - 0.3) - 5 - 2.4 - ad) * 100) / 100, "реклама и доставка вычитаются");
  // главная проверка: подставляем потолок в ту же экономику, что считает дашборд
  const e = economics({ ...inputs, price: pc.market, cogs: pc.cogsCeiling }, mergeThresholds({}));
  assert.ok(Math.abs(e.marginWithAds - 0.3) < 0.002, `маржа с рекламой при COGS = потолку должна быть 30 %, получилось ${(e.marginWithAds * 100).toFixed(1)} %`);
  assert.ok(e.gate1.margin0 > 0.3, "без рекламы остаётся запас");
  assert.deepEqual(pc.cogsCeilingMissing, [], "всё задано — оговорки нет");
  // без цены клика рекламу вычесть не из чего — потолок выше и помечен
  const noAd = priceByConfig({ config, stats, xray, listings, inputs: { ...inputs, cpc: null }, th });
  assert.equal(noAd.cogsCeilingAfterAds, false); assert.ok(noAd.cogsCeilingMissing.includes("реклама (нет цены клика)"));
  assert.ok(noAd.cogsCeiling > pc.cogsCeiling);

  // доставка не задана: её не из чего вычесть, поэтому потолок выше и помечен
  const noShip = priceByConfig({ config, stats, xray, listings, inputs: { ...inputs, shippingPerUnit: null }, th });
  assert.deepEqual(noShip.cogsCeilingMissing, ["доставка до склада Amazon"]);
  assert.equal(Math.round((noShip.cogsCeiling - pc.cogsCeiling) * 100) / 100, 2.4);
  // FBA-сбор не задан — тоже оговорка
  assert.deepEqual(priceByConfig({ config, stats, xray, listings, inputs: {}, th }).cogsCeilingMissing, ["FBA-сбор", "доставка до склада Amazon", "реклама (нет цены клика)"]);

  // дешёвый сегмент: Gate 1 требует там больше, потолок считается по той же планке
  // дешёвый сегмент: порог Gate 1 без рекламы выше, и потолок берёт меньшее из двух правил
  const cheapNoAd = priceByConfig({ config, stats, xray, listings, inputs: { ...inputs, cpc: 0.05 }, th: { ...th, cheapPrice: 200 } });
  assert.equal(cheapNoAd.cogsCeilingCheap, true); assert.equal(cheapNoAd.cogsCeilingAfterAds, false, "дешёвая реклама — ограничивает Gate 1");
  assert.equal(cheapNoAd.marginMin, 0.4);
  assert.equal(cheapNoAd.cogsCeiling, Math.round((cheapNoAd.market * (1 - 0.15 - 0.4) - 5 - 2.4) * 100) / 100);
  // реклама дороже разницы планок (10 % цены) — тогда ограничивает она
  const cheapAd = priceByConfig({ config, stats, xray, listings, inputs: { ...inputs, cpc: 2.5 }, th: { ...th, cheapPrice: 200 } });
  assert.equal(cheapAd.cogsCeilingAfterAds, true, "дорогая реклама — ограничивает она");
  assert.equal(cheapAd.cogsCeiling, Math.round((cheapAd.market * (1 - 0.15 - 0.3) - 5 - 2.4 - (2.5 / 0.1) * 0.7) * 100) / 100);
  assert.ok(cheapAd.cogsCeiling < cheapNoAd.cogsCeiling);
});

// 2026-11-14. Потолок себестоимости считался ТОЛЬКО от цены аналогов такой же конфигурации. На живом разборе
// аналоги брали $29,99, а человек планировал $65 — и подсказка под COGS писала «маржа недостижима даже при
// бесплатном товаре», пока соседний блок показывал маржу 44,2 %. Теперь есть второй потолок — при цене,
// по которой приложение считает экономику. Обе величины считает ОДНА функция, разойтись им нельзя.
test("потолок себестоимости: отдельно при цене аналогов и при цене из панели", () => {
  const { config, stats, xray, listings } = build();
  const th = { minAnalogs: 5, marginMin: 0.3, cheapPrice: 25, cheapMarginMin: 0.4 };
  const base = { referralPct: 0.15, fbaFee: 5, shippingPerUnit: 2 };

  const noPrice = priceByConfig({ config, stats, xray, listings, inputs: base, th });
  assert.equal(noPrice.cogsCeilingAtPrice, null, "цена не задана — второго потолка нет, выдуманного числа не появляется");

  // цена аналогов и цена в панели совпадают → оба потолка совпадают
  const same = priceByConfig({ config, stats, xray, listings, inputs: { ...base, price: noPrice.market }, th });
  assert.equal(same.cogsCeilingAtPrice.ceiling, same.cogsCeiling, "одна цена — один ответ");
  assert.equal(same.cogsCeiling, noPrice.cogsCeiling, "потолок при цене аналогов от панели не зависит");

  // панель вдвое дороже аналогов → потолок выше, и при цене аналогов он НЕ изменился
  const rich = priceByConfig({ config, stats, xray, listings, inputs: { ...base, price: noPrice.market * 2 }, th });
  assert.equal(rich.cogsCeiling, noPrice.cogsCeiling, "цена аналогов — факт о рынке, панель его не двигает");
  assert.ok(rich.cogsCeilingAtPrice.ceiling > noPrice.cogsCeiling, "по своей цене платить за товар можно больше");
  assert.equal(rich.cogsCeilingAtPrice.price, Math.round(noPrice.market * 2 * 100) / 100, "названа та самая цена");

  // формула при своей цене — та же, что и при цене аналогов (реклама не задана: цены клика нет)
  const p = rich.cogsCeilingAtPrice.price;
  assert.equal(rich.cogsCeilingAtPrice.ceiling, Math.round((p * (1 - 0.15 - 0.3) - 5 - 2) * 100) / 100);

  // дешёвый сегмент определяется по ТОЙ цене, о которой идёт речь, а не по цене аналогов
  const cheap = priceByConfig({ config, stats, xray, listings, inputs: { ...base, price: 20 }, th });
  assert.equal(cheap.cogsCeilingAtPrice.marginMin, 0.4, "при $20 действует повышенная планка дешёвого сегмента");
  assert.equal(cheap.cogsCeilingCheap, false, "а аналоги по $100 дешёвым сегментом не стали");
});

// ============ spec 024: цена конфигурации объясняет саму себя ============
// Живой случай: средние цены по каждой характеристике $41–74, а кнопка предлагает «Подставить $29,99».
// Ошибки нет — это две РАЗНЫЕ меры над РАЗНЫМИ наборами: «средняя цена значения» — простое среднее
// по всем листингам с ОДНОЙ характеристикой (а «взрослые» это 64 % ниши), цена конфигурации — медиана,
// ВЗВЕШЕННАЯ ВЫРУЧКОЙ, по листингам со совпадением сразу по 14 полям. Верное число выглядело опиской,
// потому что рядом не стояло ни одного из четырёх объясняющих чисел.

// ВОРОТА SC-024-002. Подстановка убирает ОДНО из четырёх — тест обязан упасть на СВОЁМ пункте.
test("SC-024-002: цена конфигурации нигде не показывается голой", () => {
  const { config, stats, xray, listings } = build();
  const pc = priceByConfig({ config, stats, xray, listings, inputs: { referralPct: 0.15, fbaFee: 5 }, th: { minAnalogs: 5, marginMin: 0.3 } });

  // 1. сколько взято аналогов
  assert.equal(typeof pc.analogs, "number");
  assert.ok(pc.analogs > 0, "число аналогов названо");

  // 2. уровень совпадения словами «совпадает K характеристик из M» — БЕЗ оценочной окраски.
  //    Ступень 0,6 на живых данных это пятнадцать ниш из восемнадцати, то есть обычный режим работы,
  //    и подавать его как проблему нельзя (research.md, D4).
  assert.ok(pc.matchWords, "уровень совпадения отдан словами");
  assert.equal(typeof pc.matchFields, "number");
  assert.equal(typeof pc.matchOf, "number");
  assert.equal(pc.matchWords, `${pc.matchFields} из ${pc.matchOf}`);
  assert.ok(pc.matchFields <= pc.matchOf);

  // 3. мера — медиана, ВЗВЕШЕННАЯ ВЫРУЧКОЙ, а не средняя цена и не простая медиана
  assert.equal(pc.priceMeasure, "weighted-median");

  // 4. сосредоточенность денег: какая доля выручки группы у самых тяжёлых и по какой они цене.
  //    БЕЗУСЛОВНО: «три аналога держат больше 30 %» верно в 17 нишах из 18, любой порог тут
  //    не различает ничего — это постоянное пояснение, а не сигнал тревоги (research.md, D3).
  assert.ok(pc.concentration, "сосредоточенность посчитана");
  assert.equal(typeof pc.concentration.topShare, "number");
  assert.equal(typeof pc.concentration.topPrice, "number");
  assert.equal(typeof pc.concentration.top3Share, "number");
  assert.ok(pc.concentration.topShare > 0 && pc.concentration.topShare <= 1);
  assert.ok(pc.concentration.top3Share >= pc.concentration.topShare);
});

test("spec 024: контрольные значения сосредоточенности", () => {
  const { config, stats, xray, listings } = build();
  const pc = priceByConfig({ config, stats, xray, listings, inputs: {}, th: { minAnalogs: 5, marginMin: 0.3 } });
  // самый тяжёлый аналог и его цена берутся из той же группы, по которой считалась цена
  const heavy = xray.asins.filter((a) => pc.analogAsins.includes(a.asin)).sort((a, b) => b.asinRevenue - a.asinRevenue)[0];
  assert.equal(pc.concentration.topPrice, heavy.price, "названа цена самого тяжёлого аналога");
  const tot = xray.asins.filter((a) => pc.analogAsins.includes(a.asin)).reduce((s, a) => s + a.asinRevenue, 0);
  assert.ok(Math.abs(pc.concentration.topShare - heavy.asinRevenue / tot) < 1e-4, "доля округлена до сотых процента — этого хватает для подписи");
});

// ─────────────────────────────────────────────────────────────────────────────
// spec 028 — ВОРОТА SC-003 и пять инвариантов смягчения. Написаны ДО реализации.
// Правило: когда ни одна ступень не дала группу, отбрасываем САМОЕ РЕДКОЕ из выбранных полей,
// пока не наберётся ПОЛНОЦЕННАЯ группа (≥ minAnalogs), и называем отброшенные.
// ─────────────────────────────────────────────────────────────────────────────

test("spec 028 · SC-003 — отбор выполним: группа собирается смягчением и она ПОЛНОЦЕННАЯ", () => {
  const { config, stats, xray, listings } = build();
  // «9 зон» есть у девяти листингов, «42 зоны» — ни у кого: прежний код сваливался на всю область
  const pc = priceByConfig({ config, stats, xray, listings, choice: { conn: "BT", zones: 42 }, th: { minAnalogs: 5, marginMin: 0.3 } });
  assert.notEqual(pc.fallback, "scope", "цена больше не берётся по всем листингам области");
  assert.ok(Array.isArray(pc.relaxed) && pc.relaxed.length > 0, "смягчение сработало и названо");
  assert.ok(pc.analogs >= 5, `группа обязана быть не меньше minAnalogs, получено ${pc.analogs}`);
  assert.ok(Number.isFinite(pc.market), "цена посчитана по настоящим аналогам");
  // И-2: останов на полноценной группе, а НЕ на первой непустой. Замер: иначе получался 1 аналог вместо 9,
  // и лечение ВЫГЛЯДЕЛО сработавшим.
  assert.ok(pc.analogs !== 1, "группа из одного листинга — не ответ");
  assert.ok(pc.relaxed.every((r) => typeof r.name === "string" && r.name.length), "отброшенные поля названы по-человечески");
});

test("spec 028 · И-1 — поле из requireFields НИКОГДА не отбрасывается", () => {
  const { config, stats, xray, listings } = build();
  const pc = priceByConfig({ config, stats, xray, listings, choice: { conn: "BT", zones: 42 }, th: { minAnalogs: 5, marginMin: 0.3 }, requireFields: ["zones"] });
  const dropped = (pc.relaxed || []).map((r) => r.id ?? r.name);
  assert.ok(!dropped.includes("zones") && !dropped.includes("Зоны"), "ось товарной линейки отброшена быть не может — это вернуло бы дефект spec 025");
  // Отбрасывать больше нечего: группа не собирается, и число НЕ показывается.
  assert.equal(pc.market, null, "когда группа не собралась, главного числа нет");
  assert.equal(pc.answerState, "none");
});

test("spec 028 · И-3 — группа найдена БЕЗ смягчения → relaxed === null и поведение прежнее", () => {
  const { config, stats, xray, listings } = build();
  const pc = priceByConfig({ config, stats, xray, listings, choice: { conn: "BT", zones: 9 }, th: { minAnalogs: 5, marginMin: 0.3 } });
  assert.equal(pc.relaxed, null, "именно это свойство даёт «21 ниша из 23 бит в бит»");
  assert.equal(pc.tier, 1);
  assert.equal(pc.analogs, 6);
  assert.equal(pc.fallback ?? null, null);
  assert.equal(pc.answerState, "analogs");
});

test("spec 028 · И-4 — ветка «аналогов мало» (1…4) не трогается", () => {
  const { config, stats, xray, listings } = build();
  // minAnalogs 20 недостижим: прежний код берёт лучшую ступень с ≥3 и пишет «аналогов мало».
  const pc = priceByConfig({ config, stats, xray, listings, choice: { conn: "BT", zones: 9 }, th: { minAnalogs: 20, marginMin: 0.3 } });
  assert.equal(pc.relaxed, null, "смягчение запускается ТОЛЬКО при пустой группе");
  assert.equal(pc.analogs, 6);
  assert.match(pc.warn || "", /аналогов мало/);
});

test("spec 028 · И-5 — порядок отбрасывания детерминирован: при равном числе совпадений уходит поле, идущее раньше", () => {
  // Две характеристики с ОДИНАКОВЫМ числом совпадений: обе встречаются ровно у одного листинга.
  const sch = { fields: [
    { id: "a", name: "Альфа", type: "choice", unit: null, options: ["x", "y"], hint: "" },
    { id: "b", name: "Бета", type: "choice", unit: null, options: ["x", "y"], hint: "" },
    { id: "c", name: "Гамма", type: "choice", unit: null, options: ["m"], hint: "" },
  ] };
  const n = 8, asins = Array.from({ length: n }, (_, i) => asin(i + 1));
  const xray = { asins: asins.map((a, i) => ({ asin: a, brand: "b", price: 20 + i, asinRevenue: 1000, asinSales: 10 })), flags: {}, columns: {} };
  const listings = Object.fromEntries(asins.map((a) => [a, { asin: a, fetchedAt: "2026-09-23", title: "t", bullets: [], specs: [], promo: null }]));
  // «y» по полю a и по полю b стоит ровно у ОДНОГО листинга каждое — это и есть равное число совпадений.
  // «m» по полю c стоит у пяти: после того как уйдут a и b, группа соберётся ровно на нём.
  // Ни один листинг не дотягивает до ступени 0,6 по всем трём полям — значит смягчение действительно запустится.
  const items = asins.map((a, i) => ({ asin: a, values: [
    { field: "a", value: i === 0 ? "y" : "x", source: "specs" },
    { field: "b", value: i === 1 ? "y" : "x", source: "specs" },
    { field: "c", value: i >= 2 && i <= 6 ? "m" : "n", source: "specs" },
  ] }));
  const config = { schema: sch, table: mergeExtraction({ schema: sch, items, listings, asins }) };
  const stats = configStats(config, xray, { th: { numericDistinctMax: 12 } }).whole;
  const pc = priceByConfig({ config, stats, xray, listings, choice: { a: "y", b: "y", c: "m" }, th: { minAnalogs: 5, marginMin: 0.3 } });
  assert.ok(Array.isArray(pc.relaxed) && pc.relaxed.length, "смягчение сработало");
  assert.deepEqual(pc.relaxed.map((r) => r.id), ["a", "b"], "при равном числе совпадений первым уходит поле, идущее раньше в схеме");
  assert.equal(pc.analogs, 5, "группа собралась на оставшемся поле и она полноценная");
  assert.equal(pc.answerState, "relaxed");
});

// Группа из пяти листингов, все совпадают с выбором: нужна, чтобы проверить ОПОРНЫЙ листинг.
// Веса подобраны так, что опорный — НЕ самый тяжёлый и НЕ самый дорогой: ровно та путаница,
// из-за которой первый замер искал причину не там (по всей таблице самый тяжёлый держит 1–3 %).
function buildWeighted(weights) {
  const sch = { fields: [{ id: "k", name: "Класс", type: "choice", unit: null, options: ["one"], hint: "" }] };
  const prices = [10, 20, 30, 40, 50];
  const asins = prices.map((_, i) => asin(i + 1));
  const xray = { asins: prices.map((p, i) => ({ asin: asins[i], brand: "b", price: p, asinRevenue: weights[i], asinSales: 1 })), flags: {}, columns: {} };
  const listings = Object.fromEntries(asins.map((a) => [a, { asin: a, fetchedAt: "2026-09-23", title: "t", bullets: [], specs: [], promo: null }]));
  const items = asins.map((a) => ({ asin: a, values: [{ field: "k", value: "one", source: "specs" }] }));
  const config = { schema: sch, table: mergeExtraction({ schema: sch, items, listings, asins }) };
  const stats = configStats(config, xray, { th: { numericDistinctMax: 12 } }).whole;
  return { config, stats, xray, listings };
}

test("spec 028 · опорный листинг — тот, на котором вес переходит половину, а НЕ самый тяжёлый и НЕ самый дорогой", () => {
  // вес: самый тяжёлый — САМЫЙ ДЕШЁВЫЙ ($10, вес 40); самый дорогой — $50 (вес 20);
  // опорный по накопленному весу — $30 (вес 30), и никто не держит больше половины.
  const { config, stats, xray, listings } = buildWeighted([40, 5, 30, 5, 20]);
  const pc = priceByConfig({ config, stats, xray, listings, choice: { k: "one" }, th: { minAnalogs: 5, marginMin: 0.3 } });
  assert.equal(pc.analogs, 5);
  assert.equal(pc.market, 30, "взвешенная медиана стоит на опорном листинге");
  assert.equal(pc.pinned, null, "никто не держит больше половины веса группы");
  assert.equal(pc.answerState, "analogs");
  assert.equal(pc.concentration.topPrice, 10, "самый тяжёлый — это другой листинг, и он $10");
});

test("spec 028 · pinned — один листинг держит больше половины веса группы и цену держит он", () => {
  const { config, stats, xray, listings } = buildWeighted([10, 10, 60, 10, 10]);
  const pc = priceByConfig({ config, stats, xray, listings, choice: { k: "one" }, th: { minAnalogs: 5, marginMin: 0.3 } });
  assert.equal(pc.market, 30);
  assert.ok(pc.pinned, "состояние названо");
  assert.equal(pc.pinned.price, 30);
  assert.ok(pc.pinned.share > 0.5, `доля опорного ${pc.pinned.share}`);
  assert.equal(pc.answerState, "pinned");
});

test("spec 028 · plateau — больше половины веса стоит по показанной цене", () => {
  const sch = { fields: [{ id: "k", name: "Класс", type: "choice", unit: null, options: ["one"], hint: "" }] };
  const prices = [20, 30, 30, 30, 50]; // три листинга по $30 держат 3/5 веса, но ни один не держит половину
  const asins = prices.map((_, i) => asin(i + 1));
  const xray = { asins: prices.map((p, i) => ({ asin: asins[i], brand: "b", price: p, asinRevenue: 20, asinSales: 1 })), flags: {}, columns: {} };
  const listings = Object.fromEntries(asins.map((a) => [a, { asin: a, fetchedAt: "2026-09-23", title: "t", bullets: [], specs: [], promo: null }]));
  const items = asins.map((a) => ({ asin: a, values: [{ field: "k", value: "one", source: "specs" }] }));
  const config = { schema: sch, table: mergeExtraction({ schema: sch, items, listings, asins }) };
  const stats = configStats(config, xray, { th: { numericDistinctMax: 12 } }).whole;
  const pc = priceByConfig({ config, stats, xray, listings, choice: { k: "one" }, th: { minAnalogs: 5, marginMin: 0.3 } });
  assert.equal(pc.market, 30);
  assert.equal(pc.pinned, null, "ни один листинг не держит половину — значит дело не в лидере");
  assert.ok(pc.plateauShare >= 0.5, `доля веса по цене показа ${pc.plateauShare}`);
  assert.equal(pc.answerState, "plateau");
  // «цена не меняется, потому что все аналоги стоят одинаково» и «потому что аналогов нет» — разные ответы
  assert.notEqual(pc.answerState, "none");
});

test("spec 028 · missReason различает «данных нет» и «такого сочетания нет»", () => {
  const sch = { fields: [
    { id: "a", name: "Альфа", type: "choice", unit: null, options: ["x", "y"], hint: "" },
    { id: "b", name: "Бета", type: "choice", unit: null, options: ["x", "y"], hint: "" },
  ] };
  const mk = (vals) => {
    const asins = vals.map((_, i) => asin(i + 1));
    const xray = { asins: asins.map((a, i) => ({ asin: a, brand: "b", price: 20 + i, asinRevenue: 100, asinSales: 1 })), flags: {}, columns: {} };
    const listings = Object.fromEntries(asins.map((a) => [a, { asin: a, fetchedAt: "2026-09-23", title: "t", bullets: [], specs: [], promo: null }]));
    const items = vals.map((v, i) => ({ asin: asins[i], values: Object.entries(v).filter(([, x]) => x !== null).map(([field, value]) => ({ field, value, source: "specs" })) }));
    const config = { schema: sch, table: mergeExtraction({ schema: sch, items, listings, asins }) };
    return { config, stats: configStats(config, xray, { th: { numericDistinctMax: 12 } }).whole, xray, listings };
  };
  // (1) клетки пустые: значения просто не извлеклись
  const empty = mk(Array.from({ length: 6 }, () => ({ a: null, b: null })));
  const p1 = priceByConfig({ ...empty, choice: { a: "y", b: "y" }, th: { minAnalogs: 5, marginMin: 0.3 } });
  assert.equal(p1.missReason, "no_data", "пустых клеток больше, чем расхождений — данных нет");
  // (2) клетки заполнены, но таким сочетанием никто не торгует
  const full = mk(Array.from({ length: 6 }, () => ({ a: "x", b: "x" })));
  const p2 = priceByConfig({ ...full, choice: { a: "y", b: "y" }, th: { minAnalogs: 5, marginMin: 0.3 } });
  assert.equal(p2.missReason, "no_such_combination", "пустых клеток нет — значит сочетания на рынке нет");
});

// И-2 ОТДЕЛЬНОЙ ФИКСТУРОЙ. Прежняя (build) двух правил НЕ РАЗЛИЧАЛА: там первое же отбрасывание
// сразу давало полноценную группу, и подлог «останавливаться на первой непустой» не ронял ничего.
// Здесь первое отбрасывание даёт группу из ДВУХ листингов, и только третье — из пяти.
function buildStaircase() {
  const sch = { fields: ["f1", "f2", "f3", "f4"].map((id, i) => ({ id, name: "Поле " + (i + 1), type: "choice", unit: null, options: ["x", "y"], hint: "" })) };
  const n = 7, asins = Array.from({ length: n }, (_, i) => asin(i + 1)); // 0,1 — пара; 2…6 — пятёрка
  const xray = { asins: asins.map((a, i) => ({ asin: a, brand: "b", price: 20 + i, asinRevenue: 100, asinSales: 1 })), flags: {}, columns: {} };
  const listings = Object.fromEntries(asins.map((a) => [a, { asin: a, fetchedAt: "2026-09-23", title: "t", bullets: [], specs: [], promo: null }]));
  const items = asins.map((a, i) => {
    const pair = i < 2;
    return { asin: a, values: [
      { field: "f1", value: pair ? "x" : "y", source: "specs" },
      { field: "f2", value: pair ? "y" : "x", source: "specs" },
      { field: "f3", value: pair ? "y" : "x", source: "specs" },
      { field: "f4", value: "x", source: "specs" },
    ] };
  });
  const config = { schema: sch, table: mergeExtraction({ schema: sch, items, listings, asins }) };
  return { config, stats: configStats(config, xray, { th: { numericDistinctMax: 12 } }).whole, xray, listings };
}

test("spec 028 · И-2 — смягчение идёт до ПОЛНОЦЕННОЙ группы, а не до первой непустой", () => {
  const f = buildStaircase();
  const pc = priceByConfig({ ...f, choice: { f1: "y", f2: "y", f3: "y", f4: "y" }, th: { minAnalogs: 5, marginMin: 0.3 } });
  assert.equal(pc.answerState, "relaxed");
  // Остановка на первой непустой дала бы ДВА аналога — и лечение выглядело бы сработавшим.
  assert.equal(pc.analogs, 5, "группа обязана быть полноценной");
  assert.equal(pc.relaxed.length, 3, "отброшено три характеристики, а не одна");
  assert.deepEqual(pc.relaxed.map((r) => r.id), ["f4", "f2", "f3"], "порядок — от самой редкой к менее редкой, при равенстве раньше в схеме");
});

// Меру цены spec 028 НЕ МЕНЯЕТ — это решение, принятое замером (research D2: простая медиана чинит
// многое, но переписывает цену в 17 нишах из 23 и ухудшает две отзывчивые). Сторож нужен отдельный:
// прежние фикстуры симметричны, и на них простая медиана СОВПАДАЕТ со взвешенной — подлог на них
// не падал вовсе. Здесь вес намеренно перекошен: взвешенная $10, простая $30.
test("spec 028 · мера остаётся взвешенной медианой, и это проверяется числом", () => {
  const { config, stats, xray, listings } = buildWeighted([80, 5, 5, 5, 5]);
  const pc = priceByConfig({ config, stats, xray, listings, choice: { k: "one" }, th: { minAnalogs: 5, marginMin: 0.3 } });
  assert.equal(pc.analogs, 5);
  assert.equal(pc.priceMeasure, "weighted-median");
  assert.equal(pc.market, 10, "взвешенная медиана стоит на листинге с 80 % выручки; простая дала бы $30");
  assert.equal(pc.entry, 10, "P25 тоже взвешенный");
  assert.ok(pc.pinned && pc.pinned.price === 10);
});
