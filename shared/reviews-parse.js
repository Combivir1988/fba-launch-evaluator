// spec 029: разбор ответа источника. Чистая функция — ни запросов, ни ключей.
//
// Форма ответа ПРОВЕРЕНА оплаченной пробой 2026-12-03 на 90 настоящих отзывах, а не взята из описания.

/** Служебный элемент, который источник подмешивает в список вариантов товара. */
const JUNK_VARIANT = /^what'?s this\??$/i;

/** Поля автора. Источник обязан оставлять их пустыми, когда личные данные не запрошены.
 *  Проба: пусты в 90 записях из 90. Но поля в ответе ЕСТЬ — значит проверять надо при КАЖДОМ разборе,
 *  а не один раз и навсегда. */
export const PERSONAL_FIELDS = ["Reviewer", "ReviewerId", "ReviewerProfileUrl"];

const str = (v) => (v === null || v === undefined ? null : String(v).trim() || null);
const numOf = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };

/** Остались ли в ответе личные данные вопреки запрету. Возвращает перечень полей, а не «да/нет»:
 *  знать, ЧТО именно утекло, важнее, чем знать, что что-то утекло. */
export function personalLeaks(rows) {
  const hit = new Set();
  for (const r of rows || []) for (const f of PERSONAL_FIELDS) {
    const v = r?.[f];
    if (v !== null && v !== undefined && String(v).trim() !== "") hit.add(f);
  }
  return [...hit];
}

/**
 * Разбор. Поля ПРОДУКТА (бренд, название, сводка источника, разбор по признакам) повторяются
 * в каждой строке — берутся из ПЕРВОЙ строки каждой карточки.
 * @param {Array} rows сырые записи источника
 * @param {object} o   { ratings: число[] — какие оценки оставить }
 */
export function parseReviews(rows, { ratings = null } = {}) {
  const want = ratings && ratings.length ? new Set(ratings.map(Number)) : null;
  const byAsin = new Map();
  const reviews = [];
  const seen = new Set();
  for (const r of rows || []) {
    const asin = str(r?.ASIN);
    if (!asin) continue;
    if (!byAsin.has(asin)) {
      byAsin.set(asin, {
        asin,
        brand: str(r?.Brand),
        title: str(r?.ProductTitle),
        // сколько отзывов С ТЕКСТОМ у товара на самом деле — этим уточняется поправка оценки суммы
        textReviews: numOf(r?.RatingTypeTotalReviewsCount),
        totalRatings: numOf(r?.TotalRatings),
        averageRating: numOf(r?.AverageRating),
        starDistribution: r?.StarDistribution ?? null,
        customersSay: str(r?.CustomersSay),
        aspects: Array.isArray(r?.ReviewAspects) ? r.ReviewAspects : [],
        collected: 0,
      });
    }
    const externalId = str(r?.ReviewId);
    if (!externalId) continue;
    const dedupe = `${asin}\u0000${externalId}`;
    if (seen.has(dedupe)) continue;       // два порядка сортировки дублей не дают, но повтор дешевле отсечь, чем ловить
    seen.add(dedupe);
    const rating = numOf(r?.ReviewScore);
    // ОТБОР ПО ОЦЕНКЕ НА НАШЕЙ СТОРОНЕ: источник может вернуть больше, чем просили, и это уже оплачено
    if (want && rating !== null && !want.has(Math.round(rating))) continue;
    const variant = (Array.isArray(r?.Variant) ? r.Variant : [])
      .map((v) => str(v)).filter((v) => v && !JUNK_VARIANT.test(v)).join(" · ") || null;
    reviews.push({
      asin, externalId, rating,
      postedOn: str(r?.ReviewDate),
      title: str(r?.ReviewTitle),
      body: str(r?.ReviewContent),
      verified: r?.Verified === undefined || r?.Verified === null ? null : /^true$/i.test(String(r.Verified)),
      variantAsin: str(r?.VariantASIN),
      variant,
      helpful: numOf(r?.HelpfulVotes),
      images: Array.isArray(r?.Images) ? r.Images.filter(Boolean) : [],
      country: str(r?.ReviewCountry),
      url: str(r?.ReviewUrl),
    });
    byAsin.get(asin).collected++;
  }
  return { reviews, products: [...byAsin.values()], leaks: personalLeaks(rows) };
}

/**
 * Попутное уточнение поправки: источник отдаёт число отзывов С ТЕКСТОМ, выгрузка знает ВСЕ оценки.
 * Отношение одного к другому и есть множитель, на который завышена оценка суммы.
 * Считается БЕЗ отдельных трат — число приходит с каждым сбором.
 */
export function textShareFrom(products, xrayReviewsByAsin = {}) {
  const pairs = (products || [])
    .map((p) => ({ text: p.textReviews, all: Number(xrayReviewsByAsin[p.asin]) }))
    .filter((x) => Number.isFinite(x.text) && Number.isFinite(x.all) && x.all > 0 && x.text > 0);
  if (!pairs.length) return null;
  const ratios = pairs.map((x) => x.text / x.all).sort((a, b) => a - b);
  const mid = ratios.length % 2 ? ratios[(ratios.length - 1) / 2] : (ratios[ratios.length / 2 - 1] + ratios[ratios.length / 2]) / 2;
  return { share: mid, samples: pairs.length };
}
