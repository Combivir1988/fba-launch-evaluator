// spec 030: разбор собранных ТЕКСТОВ моделью.
//
// ЗАЧЕМ ЭТО ВООБЩЕ НУЖНО, когда признаки уже есть. Признак называет ТЕМУ: «Size +9 −39».
// Он не говорит, ЧТО с размером не так, а производителю в техническом задании нужно именно это:
// «мал на два сантиметра», «не влезает в микроволновку». Признак — указатель, разбор — содержание.
//
// ГЛАВНОЕ ПРАВИЛО ФАЙЛА: МОДЕЛИ НЕ ДОВЕРЕНО НИ ОДНО ЧИСЛО (D8).
// Она возвращает ОПОЗНАВАТЕЛИ отзывов, а число мы считаем сами как длину проверенного списка.
// Число от модели проверить нечем — его пришлось бы принимать на веру, а «за этим выводом
// 12 отзывов» выглядит убедительно независимо от того, правда это или нет.
import { createHash } from "node:crypto";
import { dedupeReviews, dupeCount } from "../shared/reviews-aspects.js";
import { log } from "./log.js";

/**
 * КЛЮЧ РАЗБОРА ПО ВСЕМУ СБОРУ (правка владельца 2026-12-03).
 *
 * «Потрібно узагальнення по всім ревью одночасно, не потрібно на кожний товар» — значит разбор
 * принадлежит НАБОРУ товаров, а не одному из них, и хранить его под чьим-то ключом родства
 * нельзя: он сразу стал бы выглядеть как разбор этого товара.
 *
 * ПОЧЕМУ КЛЮЧ СЧИТАЕТСЯ, А НЕ ВЫДАЁТСЯ. Случайный опознаватель пришлось бы где-то хранить и
 * с чем-то сверять — второе место правды. Хеш отсортированного списка ключей родства даёт
 * ровно нужное поведение без единой новой таблицы: один и тот же набор товаров всегда даёт
 * один и тот же ключ (повторный разбор ЗАМЕЩАЕТ прежний, а не копится), а другой набор —
 * другой ключ.
 *
 * ЧЕМ ЗА ЭТО ПЛАТИМ, НАЗВАНО ВСЛУХ: добрали отзывы по новому товару — состав изменился, ключ
 * изменился, и прежний разбор ПЕРЕСТАЁТ ПОКАЗЫВАТЬСЯ вместо того, чтобы висеть с оговоркой.
 * Размен сознательный: разбор по пяти товарам, выданный за разбор по шести, — это неправда,
 * а «разбора по этому набору ещё нет» — правда, и человек видит кнопку.
 *
 * Один товар в наборе — ключ равен его ключу родства: набор из одного товара и есть этот товар,
 * и заводить для него синтетический опознаватель значило бы прятать очевидное.
 */
export function nicheKeyOf(familyKeys) {
  const list = [...new Set((familyKeys || []).map((x) => String(x || "").trim().toUpperCase()).filter(Boolean))].sort();
  if (!list.length) return "";
  if (list.length === 1) return list[0];
  return "NICHE:" + createHash("sha256").update(list.join("\u0000")).digest("hex").slice(0, 24);
}

/**
 * ПОРОГ ЗАПУСКА — ДЕСЯТЬ СОБРАННЫХ ОТЗЫВОВ.
 *
 * ЧИСЛО ПРЕДВАРИТЕЛЬНОЕ, И ЭТО НАДО ЗНАТЬ. Оно выбрано рассуждением, а не замером: в образце
 * одна точка на 90 отзывов, то есть проверить на нём устойчивость выводов не на чем.
 * Замер назначен отдельной задачей (T050a) на первых живых данных: с какого числа отзывов
 * список утверждений перестаёт меняться от выбора подвыборки. До тех пор — честная догадка,
 * названная догадкой, а не порог, выданный за измеренный.
 */
export const MIN_REVIEWS = 10;

/** Сколько знаков текста отдаём модели за раз. Приблизительно 72 токена на отзыв (замер образца:
 *  287 знаков ≈ 72 токена), 60 отзывов ≈ 17 КБ — помещается в любое рабочее окно. */
export const MAX_CHARS = 120000;

/**
 * ОТСЕВА ОТЗЫВОВ ПО ДЛИНЕ НЕТ ВОВСЕ, И ЭТО РЕШЕНИЕ ЗАМЕРА, А НЕ ЗАБЫВЧИВОСТЬ (D1).
 *
 * Спецификация предполагала (FR-015), что половина текстов содержания не несёт и их надо
 * отсечь порогом длины. ЗАМЕР 2026-12-03 ОПРОВЕРГ ОБА ОСНОВАНИЯ:
 *
 *   порог  останется  знаков  из 1–2★ осталось
 *       0        90    100 %        100 %
 *      50        59     95 %         75 %
 *     100        45     89 %         50 %
 *     200        25     77 %          0 %
 *
 *   (1) ЖАЛОБЫ КОРОТКИЕ. Медиана длины у 2★ — 90 знаков. При пороге 200 не остаётся
 *       НИ ОДНОГО отзыва 1–2★: отсев выбрасывает ровно те отзывы, ради которых всё делается.
 *   (2) ЭКОНОМИИ НЕТ. Выбросив треть отзывов порогом 50, экономим 5 % текста — порог считает
 *       ОТЗЫВЫ, а платим мы за ЗНАКИ, и короткие стоят мало.
 *
 * ЧЕСТНАЯ ГРАНИЦА ЗАМЕРА: в образце всего 4 отзыва 1–2★ на 90, то есть про недовольных он
 * говорит слабо. Арифметика «короткие стоят мало» от образца не зависит, доля выживших — зависит.
 *
 * FR-015 записан в спецификации как ОПРОВЕРГНУТЫЙ, а не молча заменён.
 */

/** Набор оценок словом. Разбор по 1–2★ ОБЯЗАН сказать, что он о недовольных (ворота SC-003). */
export function scopeOf(ratings) {
  const a = [...new Set((ratings || []).map(Number))].filter(Number.isFinite).sort((x, y) => x - y);
  if (!a.length || a.length === 5) return "по всем оценкам";
  if (a.every((x) => x <= 2)) return `только по недовольным (${a.join(", ")}★)`;
  if (a.every((x) => x >= 4)) return `только по довольным (${a.join(", ")}★)`;
  return `по оценкам ${a.join(", ")}★`;
}

/**
 * Вход модели. Ни оценок товара, ни выручки, ни чужих выводов — только отзывы и признаки:
 * иначе проверить вывод ПО ОТЗЫВАМ нельзя, модель перескажет то, что ей и так сказали (FR-020).
 */
export function buildDigestInput(product, reviews, { ratings, maxChars = MAX_CHARS } = {}) {
  // ОДИН ТОВАР ИЛИ ВЕСЬ СБОР — ОДНА ФУНКЦИЯ. Первым аргументом принимается и объект товара,
  // и список товаров: разбор по всему сбору отличается только тем, что товаров больше одного,
  // и заводить ради этого вторую функцию значило бы развести две почти одинаковые дороги.
  const products = Array.isArray(product) ? product.filter(Boolean) : (product ? [product] : []);
  const uniq = dedupeReviews(reviews || []);
  const dupes = dupeCount(reviews || []);
  // порядок — СНАЧАЛА НИЗКИЕ ОЦЕНКИ: если объём не влезет, уцелеют жалобы, а не похвалы
  const sorted = [...uniq].sort((a, b) => (a.rating ?? 9) - (b.rating ?? 9));
  const out = [];
  let chars = 0, dropped = 0;
  for (const r of sorted) {
    const body = String(r.body ?? "");
    const title = String(r.title ?? "");
    const cost = body.length + title.length + 40;
    if (chars + cost > maxChars) { dropped++; continue; }
    chars += cost;
    out.push({ id: String(r.id ?? r.externalId ?? r.external_id ?? ""), rating: r.rating ?? null, title, body });
  }
  // ПРИЗНАКИ СКЛАДЫВАЮТСЯ ПОПЕРЁК ТОВАРОВ — ровно как в своде по нише на экране. Отдать модели
  // восемь отдельных списков значило бы предложить ей сложить их самой, а складывать числа
  // модели не доверено ни в одном месте этого файла.
  const asp = new Map();
  for (const p of products) {
    for (const a of p?.aspects || []) {
      const name = String(a.name_raw ?? a.nameRaw ?? "").trim();
      if (!name) continue;
      const cur = asp.get(name) || { nameRaw: name, positive: 0, negative: 0 };
      cur.positive += Number(a.positive) || 0;
      cur.negative += Number(a.negative) || 0;
      asp.set(name, cur);
    }
  }
  return {
    payload: {
      products: products.map((p) => ({ asin: p?.asin ?? null, brand: p?.brand ?? null, title: p?.title ?? null })),
      ratings: [...new Set((ratings || []).map(Number))].sort((a, b) => a - b),
      aspects: [...asp.values()].sort((a, b) => (b.positive + b.negative) - (a.positive + a.negative)),
      reviews: out,
    },
    given: out, dupes, dropped, chars,
  };
}

/** Можно ли вообще запускать разбор. Отказ НАЗЫВАЕТ порог числом (FR-014, И-21). */
export function canDigest(reviews) {
  const n = dedupeReviews(reviews || []).length;
  if (n >= MIN_REVIEWS) return { ok: true, n };
  return {
    ok: false, n,
    reason: `Для разбора нужно не меньше ${MIN_REVIEWS} отзывов, а собрано ${n}. ` +
      `На меньшем числе вывод опирается на один-два голоса и выглядит убедительнее, чем есть. ` +
      `Прежний разбор, если он был, остаётся на месте.`,
  };
}

const PROMPT = `Ты разбираешь отзывы покупателей о товарах одной ниши на Amazon для технического задания производителю.

Отзывы собраны по НЕСКОЛЬКИМ товарам сразу, и вывод нужен ОБЩИЙ — про нишу, а не про каждого
продавца по очереди. Задача: назвать, ЧТО КОНКРЕТНО здесь ломается и что покупатели хвалят —
по существу, а не темами. Плохо: «проблемы с размером». Хорошо: «меньше заявленного примерно
на два сантиметра».

Правила, нарушать которые нельзя:
1. Каждое утверждение опирается на КОНКРЕТНЫЕ отзывы. Под каждым укажи их опознаватели (поле id).
2. НЕ указывай число отзывов — мы посчитаем его сами по твоему списку опознавателей.
3. НЕ придумывай опознавателей. Любой, которого нет во входных данных, обнулит утверждение.
4. Если про что-то в отзывах не пишут — не пиши и ты. Молчание честнее догадки.
5. Пиши по-русски, коротко, формулировками, годными для технического задания.
6. В поле summary дай СВЯЗНЫЙ ВЫВОД по всем отзывам: две-четыре законченные фразы о том, что
   здесь ломается чаще всего и что беречь. Каждая фраза — отдельный элемент списка, и у каждой
   тоже указаны опознаватели отзывов, на которых она держится. Фраза без опоры будет отброшена.

Ответ строго в JSON:
{"summary":[{"text":"...","reviewIds":["..."]}],"claims":[{"text":"...","reviewIds":["..."]}],"praise":[{"text":"...","reviewIds":["..."]}]}`;

export const digestPrompt = () => PROMPT;

const asArray = (v) => (Array.isArray(v) ? v : []);
const textOf = (v) => (typeof v === "string" ? v.trim() : "");

/**
 * РАЗБОР ОТВЕТА МОДЕЛИ — ВОРОТА SC-002.
 *
 * 1. отбрасываем опознаватели, которых НЕТ среди отданных модели отзывов;
 * 2. support = длина ОСТАВШЕГОСЯ списка (считаем МЫ, а не модель);
 * 3. утверждение с support = 0 выбрасываем ЦЕЛИКОМ — показать его с нулём значило бы
 *    показать выдумку, оформленную как вывод;
 * 4. число отброшенных называем в журнале: это мера того, насколько модель сочиняет.
 *
 * То же правило держит БАЗА (`CHECK support > 0`, `CHECK jsonb_array_length(review_ids) = support`)
 * — если этот разбор однажды сломают, строка просто не ляжет.
 */
export function insightsFromModel(answer, given, { ratings = [], model = null } = {}) {
  const real = new Set((given || []).map((r) => String(r.id ?? r.externalId ?? r.external_id ?? "")).filter(Boolean));
  const insights = [];
  let droppedIds = 0, droppedClaims = 0;

  const take = (list, kind) => {
    for (const c of asArray(list)) {
      const text = textOf(c?.text);
      if (!text) continue;
      const ids = [];
      for (const raw of asArray(c?.reviewIds)) {
        const id = String(raw ?? "").trim();
        if (!id) continue;
        if (!real.has(id)) { droppedIds++; continue; }
        if (!ids.includes(id)) ids.push(id);
      }
      if (!ids.length) { droppedClaims++; continue; }
      insights.push({ kind, text, reviewIds: ids, support: ids.length });
    }
  };
  // СВЯЗНЫЙ ВЫВОД ПРОВЕРЯЕТСЯ ТЕМ ЖЕ ПРАВИЛОМ, ЧТО И ПЕРЕЧЕНЬ, И ЭТО ГЛАВНОЕ В НЁМ.
  // Гладкий абзац убедителен сам по себе: именно его хочется принять на веру и именно он опаснее
  // всего без опоры. Фраза, под которой не осталось существующих отзывов, выбрасывается так же
  // молча и так же целиком, как выдуманное утверждение.
  take(answer?.summary, "summary");
  take(answer?.claims, "claim");
  take(answer?.praise, "praise");

  // по убыванию опоры: утверждение, за которым стоит десять отзывов, важнее одиночного.
  // СВЯЗНЫЙ ВЫВОД ИДЁТ ПЕРВЫМ И ПОРЯДКОМ ВНУТРИ СЕБЯ НЕ СОРТИРУЕТСЯ: это фразы одного текста,
  // переставь их по числу отзывов — и получится набор обрывков вместо вывода.
  const rank = { summary: 0, claim: 1, praise: 2 };
  insights.sort((a, b) => rank[a.kind] - rank[b.kind]
    || (a.kind === "summary" ? 0 : b.support - a.support || a.text.localeCompare(b.text)));

  if (droppedIds || droppedClaims) {
    log("warn", "reviews digest: модель назвала несуществующие отзывы",
      { droppedIds, droppedClaims, kept: insights.length, model });
  }
  return {
    insights, droppedIds, droppedClaims,
    ratings: [...new Set((ratings || []).map(Number))].sort((a, b) => a - b),
    scopeLabel: scopeOf(ratings),
    reviewsUsed: real.size,
    model,
  };
}

/**
 * УСТАРЕВАНИЕ СЧИТАЕТСЯ, А НЕ ХРАНИТСЯ (D11, FR-017, И-9).
 *
 * Отдельное поле «устарел» завело бы ВТОРОЕ место правды: его пришлось бы вовремя ставить,
 * и первый же пропущенный путь дал бы разбор, который выглядит свежим и им не является.
 * Разбор устарел, когда набор оценок или число отзывов разошлись с собранным СЕЙЧАС.
 */
export function isStale(insight, { ratings, reviewsUsed }) {
  if (!insight) return false;
  const a = [...new Set((insight.ratings || []).map(Number))].sort((x, y) => x - y).join(",");
  const b = [...new Set((ratings || []).map(Number))].sort((x, y) => x - y).join(",");
  if (a !== b) return true;
  return Number(insight.reviewsUsed ?? insight.reviews_used) !== Number(reviewsUsed);
}

// ======================================================================================
// ФОНОВАЯ ЗАДАЧА. Тот же поток событий, что у остальных семи операций (spec 027).
// Хранилище приходит снаружи (deps.store) — и это ПРОВЕРЯЕТСЯ СТОРОЖЕМ, читающим маршрут:
// в spec 029 хранилище в маршрут не передали, и прогон на $1.31 записал ноль строк.
// ======================================================================================

/** Ответ модели по схеме. Число отзывов в схеме ОТСУТСТВУЕТ намеренно (D8). */
export const DIGEST_SCHEMA = {
  type: "object",
  properties: {
    summary: {
      type: "array",
      items: {
        type: "object",
        properties: { text: { type: "string" }, reviewIds: { type: "array", items: { type: "string" } } },
        required: ["text", "reviewIds"], additionalProperties: false,
      },
    },
    claims: {
      type: "array",
      items: {
        type: "object",
        properties: { text: { type: "string" }, reviewIds: { type: "array", items: { type: "string" } } },
        required: ["text", "reviewIds"], additionalProperties: false,
      },
    },
    praise: {
      type: "array",
      items: {
        type: "object",
        properties: { text: { type: "string" }, reviewIds: { type: "array", items: { type: "string" } } },
        required: ["text", "reviewIds"], additionalProperties: false,
      },
    },
  },
  required: ["summary", "claims", "praise"], additionalProperties: false,
};

/** Режим без трат: форма ответа та же, модель не вызывается. */
function mockAnswer(given) {
  const low = given.filter((r) => (r.rating ?? 5) <= 2).map((r) => r.id);
  const high = given.filter((r) => (r.rating ?? 0) >= 4).map((r) => r.id);
  return {
    summary: low.length ? [{ text: "Чаще всего жалуются на размер.", reviewIds: low.slice(0, 5) }] : [],
    claims: low.length ? [{ text: "Размер меньше заявленного", reviewIds: low.slice(0, 5) }] : [],
    praise: high.length ? [{ text: "Нравится в целом", reviewIds: high.slice(0, 5) }] : [],
  };
}

export async function* reviewsDigestStream(body, cfg, deps = {}) {
  const store = deps.store || null;
  const market = String(body.market || "US").toUpperCase();
  // РАЗБОР ИДЁТ ПО ВСЕМУ СБОРУ. Одиночный `familyKey` принимается как набор из одного товара:
  // это не запасной путь, а тот же путь с одним элементом — иначе их стало бы два.
  const familyKeys = [...new Set(
    (Array.isArray(body.familyKeys) ? body.familyKeys : [body.familyKey])
      .map((x) => String(x || "").trim()).filter(Boolean),
  )];
  const ratings = Array.isArray(body.ratings) && body.ratings.length ? body.ratings : [1, 2, 3, 4, 5];
  const model = body.model || cfg.openrouterModel;

  if (!familyKeys.length) { yield { event: "error", data: { code: "bad_request", message: "не указаны товары", retryable: false } }; return; }
  if (!store) { yield { event: "error", data: { code: "server", message: "хранилище не подключено", retryable: false } }; return; }

  // СОСТАВ РАЗБОРА БЕРЁТСЯ ИЗ САМИХ ОТЗЫВОВ, А НЕ ИЗ ТОГО, ЧТО СОХРАНИЛОСЬ РЯДОМ С НИМИ.
  // Живой случай 2026-12-03: пришедший список опирался на сохранённые обобщения, которых было
  // 5 на 14 товаров с отзывами, и разбор «по всему собранному» посчитался по 46 отзывам из 208.
  // Расширение идёт по стабильному ключу родства (D16) и ключ набора считается уже по нему —
  // иначе показ искал бы разбор под одним ключом, а он лежал бы под другим.
  const covered = store.coveredKeys ? await store.coveredKeys(familyKeys, market) : [];
  const keys = covered.length ? covered : familyKeys;
  const familyKey = nicheKeyOf(keys);

  yield { event: "status", data: { message: `Читаю собранные отзывы${keys.length > 1 ? ` по ${keys.length} товарам` : ""}` } };
  const [rows, summaries] = await Promise.all([
    store.byAsins(keys, market, { limit: 2000 }),
    store.summaryByAsins(keys, market),
  ]);
  const want = new Set(ratings.map(Number));
  const mine = rows.filter((r) => r.rating === null || want.has(Math.round(r.rating)))
    .map((r) => ({ id: r.external_id, rating: r.rating, title: r.title, body: r.body }));

  const can = canDigest(mine);
  if (!can.ok) { yield { event: "error", data: { code: "too_few", message: can.reason, retryable: false } }; return; }

  const products = summaries.length
    ? summaries.map((s) => ({ asin: s.asin, brand: s.brand, title: s.product_title, aspects: s.aspects }))
    : keys.map((k) => ({ asin: k }));
  const { payload, given, dupes, dropped } = buildDigestInput(products, mine, { ratings });
  if (dupes) yield { event: "status", data: { message: `Снято дублей: ${dupes}` } };
  if (dropped) yield { event: "status", data: { message: `Не поместилось отзывов: ${dropped} (отброшены самые высокие оценки)` } };
  yield { event: "status", data: { message: `Разбираю ${given.length} отзывов ${scopeOf(ratings)}` } };

  const aiJson = deps.aiJson || (await import("./openrouter.js")).openrouterJson;
  let answer;
  try {
    answer = cfg.mock ? mockAnswer(given) : await aiJson({
      cfg, model, system: PROMPT, user: JSON.stringify(payload),
      schema: DIGEST_SCHEMA, signal: deps.signal, maxTokens: 4000,
    });
  } catch (e) {
    // НЕУДАЧА НИЧЕГО НЕ СТИРАЕТ (FR-018): прежний разбор остаётся на месте.
    yield { event: "error", data: { code: e?.code || "upstream", message: String(e?.message || e), retryable: e?.retryable !== false } };
    return;
  }

  const out = insightsFromModel(answer, given, { ratings, model });
  if (!out.insights.length) {
    yield { event: "error", data: {
      code: "empty",
      message: out.droppedClaims
        ? `Модель назвала ${out.droppedClaims} утверждений, и ни под одним не оказалось существующих отзывов. Прежний разбор оставлен на месте.`
        : "Модель не нашла в отзывах ничего, на что можно опереться. Прежний разбор оставлен на месте.",
      retryable: true,
    } };
    return;
  }
  await store.saveInsights(familyKey, market, { ratings, reviewsUsed: given.length, model, insights: out.insights });
  yield { event: "done", data: {
    familyKey, familyKeys: keys, products: products.length,
    ratings: out.ratings, scopeLabel: out.scopeLabel, model,
    reviewsUsed: given.length, insights: out.insights.length, droppedIds: out.droppedIds,
  } };
}
