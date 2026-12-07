// spec 029: проводка к источнику отзывов. Ключ живёт ЗДЕСЬ и в браузер не попадает никогда.
//
// ТРИ ПРАВИЛА, КАЖДОЕ ИЗ КОТОРЫХ ПРО ДЕНЬГИ:
//  1. Потолок расхода передаётся в КАЖДЫЙ запуск. Не «обычно», не «если задан» — всегда.
//  2. По ОДНОМУ значению каждого фильтра. Источник по умолчанию берёт ВСЕ варианты каждого
//     (оценки × проверка покупки × тип медиа × сортировка), и каждый набор — отдельный
//     ОПЛАЧИВАЕМЫЙ проход. Умолчание источника дороже нашего выбора в разы.
//  3. Без подтверждения не уходит ни одного запроса. Проверяется счётчиком вызовов в тестах,
//     а не наличием проверки в коде.
import { families, estimate, payableOf } from "../shared/reviews-pick.js";
import { parseReviews } from "../shared/reviews-parse.js";
import { diagnoseRunLog, failureText } from "./reviews-diagnose.js";

const ACTOR = "delicious_zebu~amazon-reviews-scraper-with-advanced-filters";
const API = "https://api.apify.com/v2";

const STAR = { 1: "one_star", 2: "two_star", 3: "three_star", 4: "four_star", 5: "five_star" };

/** Страны источника по коду рынка. */
export const COUNTRY = {
  US: "United States", CA: "Canada", UK: "United Kingdom", DE: "Germany (Deutschland)",
  FR: "France", IT: "Italy (Italia)", ES: "Spain (España)", MX: "Mexico (México)",
  NL: "Netherlands", BE: "Belgium", SE: "Sweden", PL: "Poland (Polska)",
  IN: "India", BR: "Brazil (Brasil)", SG: "Singapore", AU: "Australia",
};

/**
 * Параметры запуска. Звёзды передаются ПОИМЁННО: «все звёзды» одним значением допустимо только
 * когда выбраны все пять — иначе источник захватит лишние оценки, и за них придётся заплатить.
 */
export function buildInput({ asins, ratings, cap, market = "US" }) {
  const stars = [...new Set(ratings.map(Number))].sort((a, b) => a - b);
  const all5 = stars.length === 5;
  return {
    ASIN_or_URL: asins,
    country: COUNTRY[market] || COUNTRY.US,
    max_reviews: cap,
    filter_by_ratings: all5 ? ["all_stars"] : stars.map((s) => STAR[s]).filter(Boolean),
    // по одному значению — см. правило 2 в шапке
    filter_by_verified_purchase_only: ["all_reviews"],
    filter_by_mediaType: ["all_contents"],
    sort_reviews_by: ["helpful", "recent"],
    unique_only: true,
    get_customers_say: true,
    include_personal_data: false,   // GDPR: проверено пробой — поля автора приходят пустыми
    variant_scope: "all_variants",
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * ОСТАТОК МЕСЯЧНОЙ КВОТЫ. Запрос БЕСПЛАТНЫЙ: он читает счётчик аккаунта и ничего не запускает.
 * Живёт на сервере, потому что требует ключа, а ключ в браузер не отдаётся никогда.
 * Возвращает null, когда источник не ответил или ответил непонятным: «неизвестно» честнее нуля,
 * а ноль остатка заблокировал бы сбор, который на самом деле возможен.
 */
export async function readQuota(token, { fetchImpl = fetch, signal } = {}) {
  const r = await fetchImpl(`${API}/users/me/limits`, { headers: { Authorization: `Bearer ${token}` }, signal });
  if (!r.ok) return null;
  const d = (await r.json())?.data || {};
  const used = Number(d.current?.monthlyUsageUsd);
  const cap = Number(d.limits?.maxMonthlyUsageUsd);
  if (!Number.isFinite(used) || !Number.isFinite(cap)) return null;
  const r2 = (x) => Math.round(x * 100) / 100;
  return { usedUsd: r2(used), capUsd: r2(cap), leftUsd: r2(Math.max(0, cap - used)) };
}

/** Обращение к источнику. Вынесено отдельно, чтобы тесты подменяли его счётчиком вызовов. */
export function makeFetcher(token) {
  return async function run(input, budgetUsd, { signal } = {}) {
    const r = await fetch(`${API}/acts/${ACTOR}/runs?maxTotalChargeUsd=${budgetUsd}`, {
      method: "POST", signal,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!r.ok) throw new Error(`источник отклонил запуск: ${r.status}`);
    const started = (await r.json()).data;
    let cur = started;
    for (let i = 0; i < 180 && !signal?.aborted; i++) {
      await sleep(5000);
      const g = await fetch(`${API}/actor-runs/${started.id}`, { headers: { Authorization: `Bearer ${token}` }, signal });
      cur = (await g.json()).data;
      if (["SUCCEEDED", "FAILED", "ABORTED", "TIMED-OUT"].includes(cur.status)) break;
    }
    let rows = [];
    if (cur.defaultDatasetId) {
      const d = await fetch(`${API}/datasets/${cur.defaultDatasetId}/items?clean=1&limit=5000`, { headers: { Authorization: `Bearer ${token}` }, signal });
      if (d.ok) rows = await d.json();
    }
    // ЖУРНАЛ ЧИТАЕТСЯ, ТОЛЬКО ЕСЛИ НЕ ПРИШЛО НИЧЕГО, И ЭТО ЧТЕНИЕ БЕСПЛАТНО.
    // Иначе причина отказа остаётся у источника, а человеку достаётся догадка — и он платит
    // стартовую плату за второй такой же прогон (живой случай 2026-12-07: два за две минуты).
    let log = "";
    if (!Array.isArray(rows) || !rows.length) {
      try {
        const lg = await fetch(`${API}/actor-runs/${started.id}/log`, { headers: { Authorization: `Bearer ${token}` }, signal });
        if (lg.ok) log = (await lg.text()).slice(-60000);
      } catch { /* журнал — пояснение, а не условие: без него сбор остаётся сбором */ }
    }
    return {
      rows: Array.isArray(rows) ? rows : [],
      log,
      status: cur.status,
      statusMessage: cur.statusMessage ?? null,
      actualUsd: cur.usageTotalUsd ?? null,
      runRef: `https://console.apify.com/actors/runs/${started.id}`,
    };
  };
}

/**
 * Сбор. ВАЖНО: `fetcher` не вызывается, пока нет подтверждения И нечего оплачивать.
 * Это утверждение о поведении, и проверяется оно счётчиком вызовов (ворота SC-001).
 */
export async function collect({
  asins, selected, ratings, cap = 30, market = "US", confirmed = false,
  store, fetcher, analysisId = null, userId = null, budgetUsd = null, signal = null, emit = () => {},
}) {
  // 1. схлопывание карточек: из одной карточки в платный запрос уходит ОДИН товар
  const fams = families(asins, { selected });
  const chosen = fams.filter((f) => f.chosen);
  if (!chosen.length) return { ok: false, reason: "ничего не выбрано", calls: 0 };

  // 2. уже собранное и ещё свежее не оплачивается повторно
  const reps = chosen.map((f) => f.representative);
  const covered = store ? await store.fresh(reps, market, ratings) : new Map();
  const toPay = chosen.filter((f) => !covered.has(f.representative) && payableOf(f, cap) > 0);
  const est = estimate(toPay, { ratings, cap });

  if (!confirmed) return { ok: false, reason: "нужно подтверждение", estimate: est, cards: chosen.length, cached: covered.size, calls: 0 };
  if (!toPay.length) return { ok: true, nothingToPay: true, cards: chosen.length, cached: covered.size, calls: 0 };

  const budget = budgetUsd ?? Math.max(est.usd * 1.2, est.usd + 0.05);
  const fetchId = store ? await store.openFetch({ analysisId, asins: toPay.map((f) => f.representative), ratings, cap, market, estimatedUsd: est.usd, userId }) : null;
  for (const f of chosen) if (covered.has(f.representative)) await store?.markItem(fetchId, f.representative, "cached");

  emit("start", { cards: toPay.length, estimate: est.usd, budget });
  let res;
  try {
    res = await fetcher(buildInput({ asins: toPay.map((f) => f.representative), ratings, cap, market }), budget, { signal });
  } catch (e) {
    await store?.closeFetch(fetchId, { status: "failed", failReason: String(e.message || e) });
    throw e;
  }

  // КЛЮЧ РОДСТВА (D16): карта «любой вариант → ключ карточки» строится из тех же families(),
  // которыми считали оплату. Платим за представителя, а запись принадлежит ВСЕЙ карточке —
  // иначе смена представителя в новой выгрузке Xray осиротит и отзывы, и обобщение.
  const familyOf = {};
  for (const f of fams) for (const m of f.members) familyOf[m] = f.key;

  const parsed = parseReviews(res.rows, { ratings, familyOf });
  const saved = store ? await store.saveReviews(parsed.reviews, market) : 0;

  // ОБОБЩЕНИЕ, ПРИШЕДШЕЕ ВМЕСТЕ С ОТЗЫВАМИ, СОХРАНЯЕТСЯ (ворота SC-001). Оно уже оплачено:
  // до этой правки оно один раз пролетало мимо экрана и исчезало навсегда.
  let summaries = 0;
  const aspectSkips = [];
  for (const p of parsed.products) {
    const r = store ? await store.saveSummary(p, market) : null;
    if (r) { summaries++; aspectSkips.push(...r.skipped); }
  }

  const got = new Map(parsed.products.map((p) => [p.asin, p]));
  let empties = 0;
  const emptyAsins = [];
  for (const f of toPay) {
    const p = got.get(f.representative);
    if (!p) { empties++; emptyAsins.push(f.representative); }
    else await store?.markItem(fetchId, f.representative, "ok", { collected: p.collected });
  }
  const failed = res.status !== "SUCCEEDED";

  // ПРОГОН, НЕ ВЕРНУВШИЙ НИЧЕГО НИ ПО ОДНОЙ КАРТОЧКЕ, НЕ ИМЕЕТ ПРАВА СЧИТАТЬСЯ СБОРОМ.
  //
  // ЖИВОЙ СЛУЧАЙ 2026-12-03, 15:44: источник отработал со статусом SUCCEEDED, списал стартовые
  // $0.03 и отдал НОЛЬ записей по всем семи карточкам. В его журнале — «Risk control page
  // detected (redirected to login/captcha)» и ложное «this product does not exist» про ASIN,
  // с которого восемь часов назад собрали тридцать отзывов. То есть источник НЕ РАЗЛИЧАЕТ
  // «товара нет» и «Amazon меня не пустил», и наружу отдаёт успех.
  //
  // Цена ошибки — не три цента, а ТРИДЦАТЬ ДНЕЙ: свежесть (`fresh`) смотрит ТОЛЬКО на статус
  // прогона и ни разу не спрашивает, легло ли хоть что-нибудь в базу. Запись `done` с нулём
  // отзывов объявляет эти карточки собранными на месяц вперёд, и следующее нажатие честно
  // ответит «всё уже собрано, платить не за что» — при пустой базе.
  //
  // Правило узкое НАРОЧНО: пусто у ЧАСТИ карточек — это нормальная жизнь (у товара может не
  // быть отзывов 1–2★). Пусто у ВСЕХ — это отказ источника, и его надо называть отказом.
  const nothing = !failed && toPay.length > 0 && empties === toPay.length;
  // ПРИЧИНА БЕРЁТСЯ ИЗ ЖУРНАЛА ИСТОЧНИКА, А НЕ УГАДЫВАЕТСЯ. Прежний текст говорил «похоже на
  // защиту Amazon» — догадка, по которой человек нажимает ещё раз и платит снова.
  const diag = nothing ? diagnoseRunLog(res.log) : null;
  const reason = nothing ? failureText(diag, toPay.length) : null;
  // Строки прогона получают ТУ ЖЕ причину, что и прогон целиком: «источник не вернул
  // отзывов» при живом товаре — это неправда, а не неточность.
  const blockedSet = new Set([...(diag?.blocked || []), ...(diag?.unreadable || [])]);
  for (const asin of emptyAsins) {
    const why = blockedSet.has(asin) ? "Amazon не пустил источник к странице отзывов"
      : diag?.notFound?.includes(asin) ? "источник не нашёл товар на Amazon"
      : diag?.riskMarkers ? "отзывов не вернулось; в этом прогоне Amazon включил защиту"
      : "источник не вернул отзывов";
    await store?.markItem(fetchId, asin, "empty", { reason: why });
  }
  await store?.closeFetch(fetchId, {
    // `empty` в схеме прогона нет (миграция 008 допускает running/done/failed), и заводить его
    // миграцией ради одного слова дороже, чем назвать вещи своими именами: сбор не состоялся.
    status: failed || nothing ? "failed" : "done",
    actualUsd: res.actualUsd, runRef: res.runRef,
    failReason: failed ? (res.statusMessage || res.status) : reason,
  });

  return {
    ok: !failed, nothingReturned: nothing, emptyCards: empties, fetchId, calls: 1,
    blockedCards: blockedSet.size, failReason: reason,
    collected: parsed.reviews.length, saved, summaries, aspectSkips,
    products: parsed.products, leaks: parsed.leaks,
    estimate: est.usd, actualUsd: res.actualUsd, runRef: res.runRef,
    cached: covered.size,
  };
}


/**
 * Фоновая задача: ход сбора в тот же поток событий, что у остальных шести операций.
 * Хранилище приходит снаружи (deps.store) — так же, как у остальных стримов приходит aiJson:
 * это позволяет проверять поведение счётчиком вызовов, не поднимая базу.
 */
export async function* reviewsStream(body, cfg, deps = {}) {
  const fetcher = deps.fetcher || (cfg.mock ? mockFetcher : makeFetcher(cfg.reviewsKey));
  const store = deps.store || null;
  const events = [];
  const emit = (event, data) => events.push({ event, data });
  yield { event: "status", data: { message: "Считаем, что собирать" } };
  let out;
  try {
    out = await collect({
      asins: body.asins, selected: body.selected, ratings: body.ratings || [1, 2, 3, 4, 5],
      cap: Number(body.cap) || 30, market: String(body.market || "US").toUpperCase(),
      confirmed: body.confirmed === true, store, fetcher,
      analysisId: body.analysisId || null, userId: body.userId || null,
      budgetUsd: Number(body.budgetUsd) || null, emit,
    });
  } catch (e) {
    yield { event: "error", data: { code: "source_failed", message: String(e.message || e), retryable: true } };
    return;
  }
  for (const ev of events) yield ev;
  if (!out.ok && out.reason) { yield { event: "error", data: { code: "not_runnable", message: out.reason, retryable: false } }; return; }
  if (out.nothingToPay) { yield { event: "done", data: { nothingToPay: true, cached: out.cached } }; return; }
  // Личные данные источник обязан не присылать. Если прислал — это надо ЗНАТЬ, а не узнавать потом.
  if (out.leaks?.length) yield { event: "status", data: { message: `Источник прислал поля автора (${out.leaks.join(", ")}) — они не сохранены` } };
  // Признак, не прошедший проверку целостности, НЕ чинится догадкой — но и не исчезает молча.
  if (out.aspectSkips?.length) yield { event: "status", data: { message: `Признаков пропущено: ${out.aspectSkips.length} (${[...new Set(out.aspectSkips)].slice(0, 3).join("; ")})` } };
  yield { event: "done", data: {
    nothingReturned: out.nothingReturned || false, emptyCards: out.emptyCards || 0,
    // Причина отказа едет НАРУЖУ: она посчитана по журналу источника, и браузеру её не вывести.
    failReason: out.failReason || null, blockedCards: out.blockedCards || 0,
    collected: out.collected, saved: out.saved, cached: out.cached,
    estimate: out.estimate, actualUsd: out.actualUsd, runRef: out.runRef,
    summaries: out.summaries || 0,
    products: (out.products || []).map((p) => ({ asin: p.asin, familyKey: p.familyKey, collected: p.collected, textReviews: p.textReviews, customersSay: p.customersSay, aspects: p.aspects })),
  } };
}

/** Режим без трат: форма ответа та же, денег не тратится, источник не вызывается. */
async function mockFetcher(input) {
  const rows = input.ASIN_or_URL.flatMap((a, i) => Array.from({ length: Math.min(3, input.max_reviews) }, (_, j) => ({
    ASIN: a, Brand: "mock", ProductTitle: "mock " + a, ReviewId: `${a}-${j}`, ReviewScore: String(((i + j) % 5) + 1) + ".0",
    ReviewDate: "2026-12-01", ReviewTitle: "mock", ReviewContent: "mock review text", Verified: "True",
    VariantASIN: a, Variant: [], HelpfulVotes: 0, Images: [], ReviewCountry: "United States",
    ReviewUrl: "https://example.invalid/" + a + "-" + j, RatingTypeTotalReviewsCount: 10, TotalRatings: 40,
  })));
  return { rows, status: "SUCCEEDED", statusMessage: null, actualUsd: 0, runRef: "mock" };
}
