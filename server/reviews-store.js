// spec 029: хранилище отзывов. Только чтение и запись — что собирать и сколько это стоит,
// решает чистое ядро в shared/reviews-pick.js.
//
// ДВА ПРАВИЛА ДЕРЖИТ БАЗА, А НЕ ЭТОТ ФАЙЛ:
//  • uq_review (товар + рынок + идентификатор отзыва) — один и тот же отзыв не сохранится дважды,
//    даже если источник отдал его повторно (живая проба: два варианта одной карточки вернули
//    30 полностью совпадающих отзывов);
//  • ck_fetch_fail_has_reason — «не получилось» без причины не бывает, а именно это выглядело бы
//    на экране пустотой.
//
// ТЕКСТЫ ОТЗЫВОВ ЗДЕСЬ, А НЕ В АНАЛИЗЕ: анализ весит до 1994 КБ при пределе около 3 МБ,
// и история версий хранит его копии. Следствие: в публичную ссылку они не попадают по построению.
import { randomUUID } from "node:crypto";

/** Свежесть собранного — как у страниц листингов. Единица — ПАРА «карточка + набор оценок»: */
export const FRESH_DAYS = 30;

/** Ключ свежести. Собранное по 1–2★ НЕ делает карточку собранной для 5★ — это разные отзывы,
 *  и пометить карточку «уже собрана» значило бы молча отдать человеку не то, что он просил. */
export const freshKey = (asin, market, ratings) => `${asin}\u0000${market}\u0000${[...ratings].map(Number).sort((a, b) => a - b).join(",")}`;

export function createReviewsStore(db) {
  /** Какие карточки уже собраны по этим оценкам и ещё свежи — они в платный запрос не пойдут. */
  const fresh = async (asins, market, ratings) => {
    if (!asins.length) return new Map();
    const r = await db.query(
      `SELECT f.asins, f.ratings, MAX(f.finished_at) AS at
         FROM review_fetch f
        WHERE f.status = 'done' AND f.market = $1
          AND f.finished_at > now() - ($2 || ' days')::interval
        GROUP BY f.asins, f.ratings`,
      [market, String(FRESH_DAYS)],
    );
    const want = [...ratings].map(Number).sort((a, b) => a - b);
    const covered = new Map();
    for (const row of r.rows) {
      const had = (row.ratings || []).map(Number);
      // покрыт только тот, чьи оценки ЦЕЛИКОМ входят в уже собранные
      if (!want.every((x) => had.includes(x))) continue;
      for (const a of row.asins || []) if (asins.includes(a)) covered.set(a, row.at);
    }
    return covered;
  };

  const openFetch = async ({ analysisId, asins, ratings, cap, market, estimatedUsd, userId }) => {
    const id = randomUUID();
    await db.query(
      `INSERT INTO review_fetch (id, analysis_id, asins, ratings, cap_per_asin, market, estimated_usd, status, started_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'running',$8)`,
      [id, analysisId || null, JSON.stringify(asins), JSON.stringify(ratings), cap, market, estimatedUsd, userId || null],
    );
    return id;
  };

  const markItem = (fetchId, asin, state, { reason = null, collected = 0 } = {}) =>
    db.query(
      `INSERT INTO review_fetch_item (fetch_id, asin, state, reason, collected) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (fetch_id, asin) DO UPDATE SET state = EXCLUDED.state, reason = EXCLUDED.reason, collected = EXCLUDED.collected`,
      [fetchId, asin, state, reason, collected],
    );

  /** Сохранение отзывов. Повторы отсекает ограничение базы, а не проверка перед вставкой. */
  const saveReviews = async (list, market) => {
    let saved = 0;
    for (const v of list) {
      if (!v?.asin || !v?.externalId) continue;
      const r = await db.query(
        `INSERT INTO review (id, asin, market, external_id, rating, posted_on, title, body, verified,
                             variant_asin, variant, helpful, images, country, url)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
         ON CONFLICT (asin, market, external_id) DO NOTHING RETURNING id`,
        [randomUUID(), v.asin, market, v.externalId, v.rating ?? null, v.postedOn ?? null, v.title ?? null,
          v.body ?? null, v.verified ?? null, v.variantAsin ?? null, v.variant ?? null, v.helpful ?? null,
          JSON.stringify(v.images || []), v.country ?? null, v.url ?? null],
      );
      if (r.rows.length) saved++;
    }
    return saved;
  };

  const closeFetch = (id, { status, actualUsd = null, runRef = null, failReason = null }) =>
    db.query(
      `UPDATE review_fetch SET status = $2, actual_usd = $3, run_ref = $4, fail_reason = $5, finished_at = now() WHERE id = $1`,
      [id, status, actualUsd, runRef, failReason],
    );

  /** Что показать в разделе: отзывы по карточкам этого анализа. Тексты НЕ едут в анализ —
   *  раздел запрашивает их отдельно, и именно поэтому они не попадают в публичную ссылку. */
  const byAsins = async (asins, market, { limit = 500 } = {}) => {
    if (!asins.length) return [];
    const r = await db.query(
      `SELECT asin, external_id, rating, posted_on, title, body, verified, variant_asin, variant,
              helpful, images, country, url, fetched_at
         FROM review WHERE market = $1 AND asin = ANY($2)
        ORDER BY asin, posted_on DESC NULLS LAST LIMIT $3`,
      [market, asins, limit],
    );
    return r.rows;
  };

  /** Сводка для анализа: лёгкая, без единого текста отзыва. */
  const summary = async (analysisId) => {
    const f = await db.query(
      `SELECT id, asins, ratings, cap_per_asin, market, estimated_usd, actual_usd, run_ref, status,
              fail_reason, started_at, finished_at
         FROM review_fetch WHERE analysis_id = $1 ORDER BY started_at DESC LIMIT 20`, [analysisId]);
    if (!f.rows.length) return null;
    const items = await db.query(
      `SELECT fetch_id, asin, state, reason, collected FROM review_fetch_item WHERE fetch_id = ANY($1)`,
      [f.rows.map((x) => x.id)]);
    return { fetches: f.rows, items: items.rows };
  };

  /** ОБОБЩЁННАЯ КАРТИНА ПО КАЖДОМУ ТОВАРУ. Считает БАЗА, а не браузер, и это не оптимизация:
   *  так тексты отзывов вообще не покидают сервер. Решение хозяина 2026-12-03 — «выводить нужно
   *  только обобщённую информацию»: смысловое обобщение (о чём говорят) — второй выпуск,
   *  а счётная картина (сколько, какие оценки, за какой срок) доступна уже сейчас и бесплатно. */
  const digest = async (asins, market) => {
    if (!asins.length) return [];
    const r = await db.query(
      `SELECT asin,
              count(*)::int AS n,
              round(avg(rating), 2)::float8 AS avg_rating,
              count(*) FILTER (WHERE rating >= 4.5)::int AS r5,
              count(*) FILTER (WHERE rating >= 3.5 AND rating < 4.5)::int AS r4,
              count(*) FILTER (WHERE rating >= 2.5 AND rating < 3.5)::int AS r3,
              count(*) FILTER (WHERE rating >= 1.5 AND rating < 2.5)::int AS r2,
              count(*) FILTER (WHERE rating < 1.5)::int AS r1,
              count(*) FILTER (WHERE verified)::int AS verified,
              count(*) FILTER (WHERE body IS NOT NULL AND body <> '')::int AS with_text,
              min(posted_on)::text AS first_at, max(posted_on)::text AS last_at
         FROM review WHERE market = $1 AND asin = ANY($2)
        GROUP BY asin ORDER BY n DESC`,
      [market, asins],
    );
    return r.rows;
  };

  return { fresh, openFetch, markItem, saveReviews, closeFetch, byAsins, digest, summary };
}
