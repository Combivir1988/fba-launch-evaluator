// spec 030: признаки товара из разбора источника. ЧИСТЫЕ ФУНКЦИИ — ни базы, ни сети.
//
// Источник присылает признаки ВМЕСТЕ С ОТЗЫВАМИ и считает их по ВСЕЙ карточке, а не по
// оплаченным отзывам: замер 2026-12-03 — собрано 30 отзывов, признаки посчитаны по 433
// отзывам с текстом. Именно поэтому они отвечают на вопрос «что сломано», которого
// не видно ни по средней оценке, ни по темам POE.

/** Признак приходит так: { aspect_name: "Value for money(76)", positiv: "40", negativ: "36" }. */
const NAME_N = /^(.*?)\s*\((\d+)\)\s*$/;

const intOf = (v) => {
  // ЗАМЕР: positiv и negativ приходят СТРОКАМИ, всегда. Наивное сложение даёт
  // "145" + "33" = "14533" — ошибка, которая не падает, а выдаёт правдоподобную чушь.
  if (typeof v === "number") return Number.isFinite(v) ? Math.trunc(v) : null;
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!/^-?\d+$/.test(s)) return null;
  return parseInt(s, 10);
};

/**
 * Разбор одного признака. Возвращает null при ЛЮБОМ несоответствии — чинить догадкой запрещено.
 * Причина возвращается отдельным полем, чтобы вызывающий мог её назвать в журнале.
 */
export function parseAspect(a) {
  const raw = typeof a?.aspect_name === "string" ? a.aspect_name : "";
  const m = NAME_N.exec(raw);
  if (!m) return null;                                  // название не вида Name(N)
  const nameRaw = m[1].trim();
  if (!nameRaw) return null;
  const mentions = parseInt(m[2], 10);
  const positive = intOf(a?.positiv ?? a?.positive);
  const negative = intOf(a?.negativ ?? a?.negative);
  if (positive === null || negative === null) return null;
  if (positive < 0 || negative < 0) return null;
  if (positive + negative !== mentions) return null;    // равенство держит и база (ck_aspect_sum)
  if (mentions <= 0) return null;                       // признак без упоминаний не существует
  return { nameRaw, mentions, positive, negative, badShare: negative / mentions };
}

/** Почему признак пропущен — для журнала. Отдельной функцией, чтобы parseAspect оставался простым. */
export function aspectSkipReason(a) {
  const raw = typeof a?.aspect_name === "string" ? a.aspect_name : "";
  const m = NAME_N.exec(raw);
  if (!m) return "название не вида Name(N)";
  if (!m[1].trim()) return "пустое название";
  const mentions = parseInt(m[2], 10);
  const p = intOf(a?.positiv ?? a?.positive);
  const n = intOf(a?.negativ ?? a?.negative);
  if (p === null || n === null) return "«хвалят» или «ругают» не число";
  if (p < 0 || n < 0) return "отрицательное число";
  if (p + n !== mentions) return `сумма ${p} + ${n} не равна ${mentions}`;
  if (mentions <= 0) return "ноль упоминаний";
  return null;
}

/**
 * ПОРЯДОК — ответ на вопрос «что сломано»: по убыванию доли недовольных,
 * при равенстве — по убыванию упоминаний. Признак с долей 0,81 стоит выше признака
 * с долей 0,19, сколько бы упоминаний у второго ни было.
 */
export const byBadShare = (a, b) => b.badShare - a.badShare || b.mentions - a.mentions
  || String(a.nameRaw).localeCompare(String(b.nameRaw));

/** Список признаков одного товара: разобранные, в порядке «что сломано». */
export function aspectsOf(list) {
  const out = [];
  for (const a of list || []) { const p = parseAspect(a); if (p) out.push(p); }
  return out.sort(byBadShare);
}

/**
 * Свод по нише (US3): признаки, сложенные поперёк всех товаров анализа.
 *
 * Доля недовольных считается ОТ СУММЫ, а не усредняется по товарам: усреднение дало бы
 * маленькому товару тот же вес, что большому, и свод перестал бы описывать рынок.
 */
export function nicheAspects(summaries) {
  return rollUp((summaries || []).map((s) => aspectsOf(s?.aspects)));
}

/**
 * Тот же свод, но из УЖЕ РАЗОБРАННЫХ признаков (например, прочитанных из базы).
 *
 * Отдельная функция, а не второй разборщик: свод по нише рисует браузер, а `public/js/render.js` —
 * классический скрипт без import (он целиком инлайнится в автономный HTML). Считать свод там
 * значило бы написать это правило ВТОРОЙ РАЗ и ждать, пока две копии разойдутся. Поэтому
 * считает сервер — этой самой функцией, проверенной тестами, — а браузер только рисует.
 */
export function rollUp(lists) {
  const by = new Map();
  for (const list of lists || []) {
    for (const a of list || []) {
      const cur = by.get(a.nameRaw) || { nameRaw: a.nameRaw, mentions: 0, positive: 0, negative: 0, cards: 0 };
      cur.mentions += a.mentions; cur.positive += a.positive; cur.negative += a.negative; cur.cards += 1;
      by.set(a.nameRaw, cur);
    }
  }
  return [...by.values()]
    .map((x) => ({ ...x, badShare: x.mentions ? x.negative / x.mentions : 0 }))
    .sort(byBadShare);
}

/**
 * Дедупликация отзывов по опознавателю ПЕРЕД разбором (D15).
 *
 * БАЗА ЭТОГО НЕ ЛОВИТ: ограничение UNIQUE (asin, market, external_id) не срабатывает,
 * потому что у двух вариантов одной карточки asin РАЗНЫЙ, и обе записи законно лежат рядом.
 * Замер на образце: 90 записей → 60, лишних ровно 30 (уникальных пар «ASIN + опознаватель»
 * при этом 90 из 90 — то есть база их пропустила все).
 *
 * Без дедупликации модель получила бы каждый отзыв дважды, и число «отзывов за выводом»
 * оказалось бы вдвое завышенным: ворота SC-002 формально прошли бы, а число было бы ложным.
 */
export function dedupeReviews(list) {
  const seen = new Set();
  const out = [];
  for (const r of list || []) {
    const id = r?.id ?? r?.externalId ?? r?.external_id ?? r?.ReviewId;
    if (!id) continue;
    const k = String(id);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(r);
  }
  return out;
}

/** Сколько записей сняла дедупликация — называется человеку, а не прячется. */
export const dupeCount = (list) => (list?.length || 0) - dedupeReviews(list).length;
