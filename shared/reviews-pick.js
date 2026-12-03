// spec 029: что собирать, сколько это стоит и кто кому родня. ТОЛЬКО ЧИСТЫЕ ПРАВИЛА — ни запросов, ни ключей.
//
// Весь файл стоит на оплаченной пробе 2026-12-03 ($0.57, 90 отзывов), а не на предположениях.
import { round } from "./num.js";

/** Цена у источника на 2026-12-03: старт плюс плата за каждый отданный отзыв. Подтверждено счётом до цента. */
export const START_USD = 0.03;
export const PER_REVIEW_USD = 0.006;

/**
 * Доля отзывов С ТЕКСТОМ от общего числа оценок в выгрузке.
 * ЗАМЕР: выгрузка показывала 1946 / 1947 / 246, источник отдавал 433 / 433 / 85 — завышение 4,5 · 4,5 · 2,9.
 * МНОЖИТЕЛЬ ПРЕДВАРИТЕЛЬНЫЙ: три точки — это мало. Уточняется ПОПУТНО из числа отзывов с текстом,
 * которое приходит с каждым сбором, то есть без отдельных трат.
 * Без поправки человек видит сумму вчетверо больше настоящей и отказывается от работы, которая ему по карману.
 */
export const TEXT_SHARE = 0.25;

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const med = (a) => { const s = [...a].filter((x) => x !== null).sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };

/**
 * Карточки с вариантами. Разбор выгрузки УЖЕ строит родство (родитель и признак варианта),
 * но за пределами разборщика его не читал никто — и это стоило денег.
 *
 * И-20: в платный запрос из одной карточки уходит РОВНО ОДИН товар.
 * И-21: представитель ДЕТЕРМИНИРОВАННЫЙ — самый денежный вариант, при равенстве выигрывает меньший код.
 *       Если представитель «плавает», два одинаковых выбора дают разные платные запросы, ключ операции
 *       не совпадает, и защита от двойной оплаты (spec 027) молча перестаёт работать.
 * И-22: отзывы, пришедшие по представителю, принадлежат ВСЕЙ карточке — проверено пробой:
 *       два варианта одной карточки вернули 30 полностью совпадающих отзывов, и оба были оплачены.
 */
export function families(asins, { selected = null } = {}) {
  const sel = selected ? new Set(selected) : null;
  const by = new Map();
  for (const x of asins || []) {
    if (!x?.asin) continue;
    const key = x.parentAsin || x.asin;
    if (!by.has(key)) by.set(key, []);
    by.get(key).push(x);
  }
  const out = [];
  for (const [key, list] of by) {
    const sorted = [...list].sort((a, b) => (num(b.asinRevenue) ?? 0) - (num(a.asinRevenue) ?? 0) || String(a.asin).localeCompare(String(b.asin)));
    const revenue = list.reduce((s, x) => s + (num(x.asinRevenue) ?? 0), 0);
    const sales = list.reduce((s, x) => s + (num(x.asinSales) ?? 0), 0);
    // отзывы у всей карточки общие: берём наибольшее известное, а не сумму — суммировать значило бы
    // посчитать одни и те же отзывы столько раз, сколько в карточке вариантов
    const reviews = Math.max(0, ...list.map((x) => num(x.reviews) ?? 0));
    const rated = list.filter((x) => num(x.rating) !== null && (num(x.asinRevenue) ?? 0) > 0);
    const wRev = rated.reduce((s, x) => s + x.asinRevenue, 0);
    const rating = rated.length && wRev > 0 ? round(rated.reduce((s, x) => s + x.rating * x.asinRevenue, 0) / wRev, 2) : med(list.map((x) => num(x.rating)));
    const members = sorted.map((x) => x.asin);
    out.push({
      key, representative: sorted[0].asin, members, size: members.length,
      revenue, sales, reviews, rating,
      brand: sorted[0].brand ?? null, title: sorted[0].title ?? null,
      chosen: sel ? members.some((m) => sel.has(m)) : false,
      chosenMembers: sel ? members.filter((m) => sel.has(m)) : [],
    });
  }
  return out.sort((a, b) => b.revenue - a.revenue || String(a.key).localeCompare(String(b.key)));
}

/** Сколько отзывов этой карточки реально будет оплачено при заданном пределе. */
export const payableOf = (f, cap) => {
  const expected = Math.round((f.reviews || 0) * TEXT_SHARE);
  return cap && cap > 0 ? Math.min(expected, cap) : expected;
};

/**
 * Верхняя граница расхода. И-2: именно ВЕРХНЯЯ ГРАНИЦА, а не ожидание —
 * распределение отзывов по оценкам заранее неизвестно, и прикидка здесь стоила бы денег.
 * И-3: набор оценок на верхнюю границу НЕ влияет, и это сказано человеку словами.
 * И-4: считается из уже имеющейся выгрузки, БЕЗ единого обращения к источнику.
 */
export function estimate(fams, { ratings = [1, 2, 3, 4, 5], cap = 100, perReview = PER_REVIEW_USD, start = START_USD } = {}) {
  const list = (fams || []).filter(Boolean);
  const reviews = list.reduce((s, f) => s + payableOf(f, cap), 0);
  const paidAsins = list.filter((f) => payableOf(f, cap) > 0).map((f) => f.representative);
  const usd = reviews > 0 ? round(reviews * perReview + start, 2) : 0;
  const partial = ratings.length > 0 && ratings.length < 5;
  return {
    reviews, usd, paidAsins, bound: "upper", runnable: reviews > 0,
    cards: list.length,
    note: reviews === 0
      ? "Отметьте товары — и появится сумма"
      : `Верхняя граница: столько спишется, если наберётся максимум. Обычно меньше${partial ? ": вы выбрали не все оценки, а сколько отзывов окажется с нужной оценкой, заранее неизвестно" : ""}.`,
  };
}

/**
 * Что подсветить. ДВА ПРАВИЛА, отобранных замером на 72 живых нишах.
 *
 * ОТКЛОНЕНЫ ЗАМЕРОМ, и это записано, чтобы их не вернули «для полноты»:
 *  • новички когорты — отмечали медиану 83,5 товара из 215. Это не рекомендация, а половина ниши;
 *    послушаться её значило бы потратить полсотни долларов;
 *  • летаргия брендов — молчала в 70 нишах из 72, а где говорила, совпадала с «топ по выручке»
 *    на 100 %. Признак, повторяющий уже имеющийся порядок, не различает ничего.
 *
 * ПРИНЯТЫ: «покупают, но ругаются» и «продаёт, а отзывов мало».
 *
 * ПОРОГ ЗНАЧИМОСТИ ПРИШЛОСЬ ПЕРЕВЫБРАТЬ ЗАМЕРОМ, И ВОТ ПОЧЕМУ.
 * Сперва значимой считалась карточка с выручкой выше средней. На уровне ТОВАРОВ это работало,
 * а после схлопывания карточек сломалось: карточек выше средней — медиана 25 % ниши, то есть
 * условие само по себе отбирает верхушку. Пересечение с «топ-10 по выручке» стало 64 %,
 * и в 23 нишах из 67 подсветка совпадала с топом ЦЕЛИКОМ — ворота SC-005 падали.
 * Замер четырёх вариантов: доля выручки ≥ 0,5 % даёт пересечение 32 % и полное совпадение в 1 нише;
 * ≥ 1 % — 43 % и 9 ниш.
 *
 * ОТКЛОНЁН ВАРИАНТ, КОТОРЫЙ ПО ЧИСЛУ БЫЛ ЛУЧШЕ ВСЕХ: «доля ≥ 0,5 % И не входит в топ-5 по деньгам»
 * давал пересечение 17 % и ноль полных совпадений. Он прячет лидера рынка с плохой оценкой
 * ТОЛЬКО РАДИ НЕПОХОЖЕСТИ на сортировку — то есть подгоняет ответ под ворота вместо того, чтобы
 * решать задачу. Если у лидера плохая оценка, его надо показать первым, а не спрятать.
 */
export function recommend(fams) {
  const list = (fams || []).filter((f) => f && num(f.revenue) !== null);
  if (list.length < 3) return [];
  const total = list.reduce((s, f) => s + f.revenue, 0);
  const medRating = med(list.map((f) => num(f.rating)));
  if (medRating === null || total <= 0) return [];
  // значимой считается карточка, которая держит хотя бы полпроцента денег ниши (выбрано замером, см. выше)
  const matters = (f) => f.revenue / total >= 0.005;
  const out = [];
  for (const f of list) {
    const why = [];
    if (num(f.rating) !== null && f.rating < medRating - 0.2 && matters(f)) why.push("покупают, но ругаются");
    if (f.reviews > 0 && f.sales > 0 && f.reviews / f.sales < 0.2 && matters(f)) why.push("продаёт, а отзывов мало");
    if (why.length) out.push({ key: f.key, representative: f.representative, why });
  }
  return out;
}
