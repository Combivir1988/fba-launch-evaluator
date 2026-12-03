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
/**
 * Число или «мы не знаем». ПУСТОЕ ЗНАЧЕНИЕ — ЭТО НЕ НОЛЬ, И ПРОВЕРКА НА ЭТО СТОИТ ПЕРВОЙ.
 *
 * ЖИВОЙ СЛУЧАЙ 2026-12-03: источник прислал `TotalRatings: null` и `AverageRating: null` по всем
 * пяти товарам ниши, а в базу легли НОЛЬ и НОЛЬ — потому что `Number(null)` это 0, и
 * `Number.isFinite(0)` правда. На экране получилось бы «оценок 0 · средняя 0.0» у товара, у
 * которого отзывы есть: не пропуск данных, а правдоподобная ложь, возразить которой нечем.
 * Тот же `Number("")` равен 0 — пустая строка ведёт себя так же.
 *
 * Это ровно запрет D3 из spec 020: `?? 0` превращает «мы не знаем» в «их нет» молча. Там он
 * касался доли возвратов, здесь — оценок товара; правило одно и то же.
 *
 * Последствие было не только показное: `ReviewScore: null` превращался в 0, и при выборе оценок
 * 1–4★ такой отзыв МОЛЧА отбрасывался (ноль ни в один набор не входит), хотя оплачен.
 */
const numOf = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * Разбивка по звёздам. ЭТО ПРОЦЕНТЫ, А НЕ ШТУКИ — замер образца 2026-12-03:
 * {"1":6,"2":4,"3":8,"4":13,"5":69} в сумме даёт ровно 100 при 2002 оценках.
 * Значения приходят числами, но приводятся явно: соседнее поле «хвалят/ругают»
 * приходит строками, и полагаться на тип источника здесь нельзя.
 */
export function sharesOf(v) {
  if (!v || typeof v !== "object") return null;
  const out = {};
  for (const k of ["1", "2", "3", "4", "5"]) {
    const n = numOf(v[k] ?? v[Number(k)]);
    if (n !== null) out[k] = n;
  }
  return Object.keys(out).length ? out : null;
}

/** Сумма долей. Около 100 — проценты; около числа оценок — источник сменил форму. */
export const sharesSum = (s) => (s ? Object.values(s).reduce((a, b) => a + b, 0) : null);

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
 * @param {object} o   { ratings: число[] — какие оценки оставить,
 *                       familyOf: { [asin]: ключ родства } — из families(), см. D16 }
 */
export function parseReviews(rows, { ratings = null, familyOf = null } = {}) {
  const want = ratings && ratings.length ? new Set(ratings.map(Number)) : null;
  // КЛЮЧ РОДСТВА (D16). Платим за один вариант карточки, а представитель карточки в новой
  // выгрузке Xray может смениться — и запись осиротеет. parentAsin от выручки и от глубины
  // выгрузки не зависит. Карта приходит снаружи: разбор про выгрузку Xray ничего не знает.
  // Товар без вариаций — сам себе родитель: ровно то, что отдаёт families().
  const famOf = (asin) => (familyOf && familyOf[asin]) || asin;
  const byAsin = new Map();
  const reviews = [];
  const seen = new Set();
  for (const r of rows || []) {
    const asin = str(r?.ASIN);
    if (!asin) continue;
    if (!byAsin.has(asin)) {
      byAsin.set(asin, {
        asin,
        familyKey: famOf(asin),
        brand: str(r?.Brand),
        title: str(r?.ProductTitle),
        // сколько отзывов С ТЕКСТОМ у товара на самом деле — этим уточняется поправка оценки суммы
        textReviews: numOf(r?.RatingTypeTotalReviewsCount),
        totalRatings: numOf(r?.TotalRatings),
        averageRating: numOf(r?.AverageRating),
        // spec 030: это ДОЛИ В ПРОЦЕНТАХ, а не штуки. Замер 2026-12-03:
        // {"1":6,"2":4,"3":8,"4":13,"5":69} даёт в сумме ровно 100 при 2002 оценках.
        // Прежнее имя starDistribution об этом молчало, и первый же читатель сложил бы
        // их как число отзывов — получив правдоподобную ложь, заметить которую было бы некому.
        starShares: sharesOf(r?.StarDistribution),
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
      asin, familyKey: famOf(asin), externalId, rating,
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
