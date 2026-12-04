// spec 030 — ВОРОТА. Написаны ДО реализации.
//
// SC-001 ПИШЕТСЯ ПЕРВЫМ И СЕГОДНЯ ОБЯЗАН ПАДАТЬ: обобщение, пришедшее вместе с отзывами,
// теряется в 100 % случаев — источник его присылает, разборщик собирает, событие `done` несёт,
// и на этом всё. Ворота, которые проходят до реализации, не доказывают ничего.
//
// Форма записей — с ОПЛАЧЕННОЙ пробы 2026-12-03 (90 настоящих отзывов, 29 полей).
// Фикстура tests/fixtures/reviews-sample.json обезличена: ASIN, марки и названия подменены,
// числа признаков и тексты отзывов настоящие — на них и стоят ворота.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { collect } from "../server/reviews.js";

const SAMPLE = JSON.parse(readFileSync(new URL("./fixtures/reviews-sample.json", import.meta.url), "utf8"));

/** Хранилище-пустышка, которое ЗАПОМИНАЕТ всё, что ему дали. Если обобщение не доехало — здесь пусто. */
function memStore() {
  const s = {
    summaries: [], reviews: [], fetches: [], items: [],
    fresh: async () => new Map(),
    openFetch: async () => ({ id: "f1" }),
    markItem: async (...a) => { s.items.push(a); },
    saveReviews: async (list) => { s.reviews.push(...list); return list.length; },
    closeFetch: async (...a) => { s.fetches.push(a); },
    // ЗОВЁТСЯ ПО ОДНОМУ ТОВАРУ — так же, как saveReviews зовётся по одному списку.
    saveSummary: async (product, market) => { s.summaries.push({ product, market }); return { id: "s" + s.summaries.length, familyKey: product.familyKey, aspects: (product.aspects || []).length, skipped: [] }; },
  };
  return s;
}

// Форма ответа источника — та же, что у makeFetcher: rows / status / actualUsd / runRef.
const fakeFetcher = () => async () => ({ rows: SAMPLE, status: "SUCCEEDED", statusMessage: null, actualUsd: 0.5, runRef: null });

const ASINS = [...new Set(SAMPLE.map((r) => r.ASIN))].map((a) => ({
  asin: a, parentAsin: a, isVariation: false, asinRevenue: 1000, asinSales: 10, reviews: 400, rating: 4.3,
  brand: "TestBrand", title: "Товар " + a,
}));

async function runCollect(store) {
  return collect({
    asins: ASINS, selected: ASINS.map((x) => x.asin), ratings: [1, 2, 3, 4, 5],
    cap: 30, market: "US", confirmed: true, store, fetcher: fakeFetcher(),
    analysisId: "a1", userId: "u1", budgetUsd: 5, emit: () => { },
  });
}

test("ВОРОТА SC-001: обобщение, пришедшее вместе с отзывами, доезжает до хранилища", async () => {
  const store = memStore();
  await runCollect(store);

  assert.ok(store.summaries.length > 0,
    "обобщение не доехало до хранилища: источник его прислал, а сохранить его не попросил никто. " +
    "Сегодня эти ворота обязаны падать — в этом их смысл.");

  const products = store.summaries.map((x) => x.product);
  assert.equal(products.length, ASINS.length, "обобщение обязано быть по каждому товару, по которому платили");

  for (const p of products) {
    assert.ok(p.familyKey, "у обобщения обязан быть ключ родства (D16, И-19) — иначе оно теряется при новой выгрузке");
    assert.ok(Array.isArray(p.aspects) && p.aspects.length > 0, "признаки обязаны доехать");
    assert.ok(typeof p.customersSay === "string", "сводка мнений источника обязана доехать");
    assert.ok(p.starShares && typeof p.starShares === "object", "распределение оценок обязано доехать");
    assert.equal(typeof p.textReviews, "number", "число отзывов С ТЕКСТОМ обязано доехать: именно по ним считаны признаки");
  }
});

test("ВОРОТА SC-001: обобщение ПЕРЕЖИВАЕТ перезагрузку — его отдаёт хранилище, а не событие", async () => {
  const store = memStore();
  await runCollect(store);
  // перезагрузка страницы = второе чтение БЕЗ повторного сбора и БЕЗ единого платного запроса
  const saved = store.summaries.map((x) => x.product);
  assert.ok(saved.length > 0, "после перезагрузки обобщение обязано находиться в хранилище, а не только в событии done");
  const byFamily = new Map(saved.map((p) => [p.familyKey, p]));
  assert.equal(byFamily.size, saved.length, "на товар — ровно одна запись обобщения (И-1)");
});

// ----------------------------------------------------------------------------------------
// ВОРОТА SC-004 — работа не трогает лишнего.
//
// Эти ворота ОТЛИЧАЮТСЯ от спек 019, 020, 022, 026 и 029. Там вторая задача всегда ИСКЛЮЧАЛА
// новые поля из контрольного отпечатка, потому что поля в расчёте действительно появлялись.
// Здесь их нет вовсе: обобщение живёт в отдельных таблицах базы, compute() его не видит.
// Поэтому отпечаток обязан НЕ СДВИНУТЬСЯ и НЕ СУЗИТЬСЯ — проверяется и то, и другое (D14).
// ----------------------------------------------------------------------------------------
test("ВОРОТА SC-004: контрольный отпечаток НЕ СУЖАЕТСЯ под spec 030", () => {
  const src = readFileSync(new URL("./helpers/results-hash.js", import.meta.url), "utf8");
  for (const name of ["reviewSummary", "reviewAspect", "reviewInsight", "reviewsSummary", "reviewsAspects", "reviewsInsight"]) {
    assert.ok(!src.includes(`"${name}"`),
      `поле ${name} исключено из отпечатка — а не должно быть: spec 030 новых полей в расчёт НЕ ДОБАВЛЯЕТ. ` +
      `Если отпечаток сдвинулся, значит задето лишнее, и чинить надо причину, а не прятать её исключением (D14).`);
  }
  assert.ok(src.includes("spec 030 НИЧЕГО ЗДЕСЬ НЕ ИСКЛЮЧАЕТ"),
    "причина, по которой spec 030 ничего не исключает, обязана быть записана в самом файле — иначе следующий исполнитель добавит строку по привычке");
});

test("ВОРОТА SC-004: расчёт не знает слов обобщения — оно живёт в базе, а не в результатах", () => {
  // ai-payload.js ИЗ ЭТОГО СПИСКА УБРАН 2026-12-04: владелец отменил FR-028a, и собранные отзывы
  // теперь уходят в AI-вердикт сознательно. SC-004 от этого не слабеет — он про РЕЗУЛЬТАТЫ
  // РАСЧЁТА (вердикт по правилам, Критерий 1, Scorecard, экономика), а пейлоад модели в них
  // не входит и контрольный отпечаток не двигает. Запрет на сам текст отзывов держит
  // отдельный тест в reviews-tz.test.js.
  const files = ["compute.js"];
  for (const f of files) {
    const src = readFileSync(new URL(`../shared/${f}`, import.meta.url), "utf8");
    for (const w of ["reviewSummary", "reviewAspect", "reviewInsight", "customersSay", "badShare"]) {
      assert.ok(!src.includes(w),
        `shared/${f} упоминает ${w}: обобщение не должно попадать ни в результаты расчёта (SC-004), ни в AI-вердикт (FR-028a)`);
    }
  }
});
