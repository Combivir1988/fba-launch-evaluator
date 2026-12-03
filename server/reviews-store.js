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
import { aspectsOf, aspectSkipReason } from "../shared/reviews-aspects.js";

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
        `INSERT INTO review (id, asin, family_key, market, external_id, rating, posted_on, title, body, verified,
                             variant_asin, variant, helpful, images, country, url)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
         ON CONFLICT (asin, market, external_id) DO NOTHING RETURNING id`,
        [randomUUID(), v.asin, v.familyKey || v.asin, market, v.externalId, v.rating ?? null, v.postedOn ?? null, v.title ?? null,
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
         FROM review WHERE market = $1 AND (asin = ANY($2) OR family_key = ANY($2))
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
         FROM review WHERE market = $1 AND (asin = ANY($2) OR family_key = ANY($2))
        GROUP BY asin ORDER BY n DESC`,
      [market, asins],
    );
    return r.rows;
  };


  /** КАКИЕ ТОВАРЫ НА САМОМ ДЕЛЕ ПОКРЫТЫ СОБРАННЫМИ ОТЗЫВАМИ.
   *
   * ЖИВОЙ СЛУЧАЙ 2026-12-03, найден сразу после первого разбора на проде. Состав разбора брался
   * из СОХРАНЁННЫХ ОБОБЩЕНИЙ, а они появляются только у товаров, собранных уже после починки
   * потери данных: в базе лежало 208 отзывов по 14 товарам и ВСЕГО 5 обобщений, и разбор честно
   * посчитался по 46 отзывам из 208 — назвав себя при этом разбором «всех собранных».
   * Владелец просил обратное: один вывод по ВСЕМУ собранному.
   *
   * Поэтому состав определяется по самим отзывам, а не по тому, что успело сохраниться рядом
   * с ними. Ключ берётся `family_key` (он СТАБИЛЕН, D16), а не `asin` представителя. */
  const coveredKeys = async (asins, market) => {
    if (!asins.length) return [];
    const r = await db.query(
      `SELECT DISTINCT family_key FROM review
        WHERE market = $1 AND (asin = ANY($2) OR family_key = ANY($2))
        ORDER BY family_key`,
      [market, asins],
    );
    return r.rows.map((x) => x.family_key);
  };

  /**
   * СОХРАНЕНИЕ ОБОБЩЕНИЯ, ПРИШЕДШЕГО ВМЕСТЕ С ОТЗЫВАМИ (ворота SC-001).
   *
   * До этой правки блок приходил в событии `done` и нигде не сохранялся: перезагрузил
   * страницу — и оплаченного обобщения нет. Разбирать заново нечего, parseReviews собирает
   * его целиком — надо просто записать.
   *
   * Признаки переписываются ЦЕЛИКОМ (удалить и вставить), а не досыпаются: источник считает
   * их по всей карточке, и старый набор при новом сборе — это прошлое состояние товара,
   * а не дополнение к нынешнему. Непрошедшие проверку целостности НЕ чинятся догадкой
   * и возвращаются с названной причиной.
   */
  const saveSummary = async (p, market) => {
    const familyKey = p?.familyKey || p?.asin;
    if (!familyKey || !p?.asin) return null;
    // ОДНОЙ ТРАНЗАКЦИЕЙ: иначе упавшая на середине вставка признаков оставила бы товар
    // с ПОЛОВИНОЙ разбора — а половина выглядит на экране точно так же, как целое.
    return db.tx(async (t) => {
    const r = await t.query(
      `INSERT INTO review_summary (id, family_key, asin, market, brand, product_title,
                                   total_ratings, text_reviews, average_rating, star_shares, customers_say)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (family_key, market) DO UPDATE SET
         asin = EXCLUDED.asin, brand = EXCLUDED.brand, product_title = EXCLUDED.product_title,
         total_ratings = EXCLUDED.total_ratings, text_reviews = EXCLUDED.text_reviews,
         average_rating = EXCLUDED.average_rating, star_shares = EXCLUDED.star_shares,
         customers_say = EXCLUDED.customers_say, fetched_at = now()
       RETURNING id`,
      [randomUUID(), familyKey, p.asin, market, p.brand ?? null, p.title ?? null,
        p.totalRatings ?? null, p.textReviews ?? null, p.averageRating ?? null,
        p.starShares ? JSON.stringify(p.starShares) : null, p.customersSay ?? null],
    );
    const id = r.rows[0].id;
    await t.query(`DELETE FROM review_aspect WHERE summary_id = $1`, [id]);
    const good = aspectsOf(p.aspects);
    for (const a of good) {
      await t.query(
        `INSERT INTO review_aspect (id, summary_id, name_raw, mentions, positive, negative)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [randomUUID(), id, a.nameRaw, a.mentions, a.positive, a.negative]);
    }
    const skipped = (p.aspects || []).map(aspectSkipReason).filter(Boolean);
    return { id, familyKey, aspects: good.length, skipped };
    });
  };

  /**
   * ЧТЕНИЕ ОБОБЩЕНИЯ. Поиск идёт по КЛЮЧУ РОДСТВА И по ASIN (D16): представитель карточки
   * в новой выгрузке Xray может смениться, вариант может из выгрузки исчезнуть, а ниша
   * может не влезть в срез первых 400 товаров — любой из трёх случаев осиротил бы запись,
   * если искать только по тому ASIN, за который заплатили.
   */
  const summaryByAsins = async (asins, market) => {
    if (!asins.length) return [];
    const s = await db.query(
      `SELECT id, family_key, asin, brand, product_title, total_ratings, text_reviews,
              average_rating::float8 AS average_rating, star_shares, customers_say, fetched_at
         FROM review_summary
        WHERE market = $1 AND (family_key = ANY($2) OR asin = ANY($2))
        ORDER BY total_ratings DESC NULLS LAST`,
      [market, asins]);
    if (!s.rows.length) return [];
    const a = await db.query(
      `SELECT summary_id, name_raw, mentions, positive, negative FROM review_aspect WHERE summary_id = ANY($1)`,
      [s.rows.map((x) => x.id)]);
    const by = new Map();
    for (const x of a.rows) {
      if (!by.has(x.summary_id)) by.set(x.summary_id, []);
      by.get(x.summary_id).push(x);
    }
    return s.rows.map((x) => ({ ...x, aspects: by.get(x.id) || [] }));
  };

  /**
   * ТЕКСТЫ ПО ОПОЗНАВАТЕЛЯМ — только по явному нажатию человека (FR-027a).
   *
   * Это чтение ИЗ НАШЕЙ БАЗЫ: отзывы уже оплачены, и платный источник здесь не трогается
   * никогда (FR-027b). Отдаются ровно запрошенные записи и ровно те поля, которые подпирают
   * вывод, — не «все отзывы товара» и не «последние сто».
   */
  const textsByIds = async (ids, market, { limit = 50 } = {}) => {
    const want = [...new Set((ids || []).filter(Boolean))].slice(0, limit);
    if (!want.length) return [];
    const r = await db.query(
      `SELECT external_id, asin, rating, posted_on, title, body, verified
         FROM review WHERE market = $1 AND external_id = ANY($2)
        ORDER BY rating ASC NULLS LAST, posted_on DESC NULLS LAST`,
      [market, want]);
    return r.rows;
  };

  /**
   * РАЗБОР МОДЕЛЬЮ. Замещение по паре «товар + набор оценок»: разбор по 1–2★ и разбор по всем
   * оценкам — это РАЗНЫЕ ответы на разные вопросы, и затирать один другим нельзя.
   *
   * НЕУДАЧА НИЧЕГО НЕ УДАЛЯЕТ (FR-018, И-17): старое снимается ВНУТРИ той же транзакции и только
   * когда новое уже есть. Иначе упавший разбор оставлял бы человека вообще без разбора — хуже,
   * чем со вчерашним.
   */
  const saveInsights = async (familyKey, market, { ratings, reviewsUsed, model = null, insights }) => {
    if (!familyKey || !Array.isArray(insights) || !insights.length) return { saved: 0 };
    const rs = [...new Set((ratings || []).map(Number))].sort((a, b) => a - b);
    return db.tx(async (t) => {
      await t.query(
        `DELETE FROM review_insight WHERE family_key = $1 AND market = $2 AND ratings = $3`,
        [familyKey, market, JSON.stringify(rs)]);
      for (const x of insights) {
        await t.query(
          `INSERT INTO review_insight (id, family_key, market, ratings, reviews_used, kind, text, review_ids, support, model)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [randomUUID(), familyKey, market, JSON.stringify(rs), reviewsUsed, x.kind, x.text,
            JSON.stringify(x.reviewIds), x.support, model]);
      }
      return { saved: insights.length, ratings: rs };
    });
  };

  /** Разборы по товарам анализа. Поиск по ключу родства И по ASIN — та же починка D16. */
  const insightsByAsins = async (asins, market) => {
    if (!asins.length) return [];
    const r = await db.query(
      `SELECT family_key, market, ratings, reviews_used, kind, text, review_ids, support, model, created_at
         FROM review_insight WHERE market = $1 AND family_key = ANY($2)
        ORDER BY support DESC, text`,
      [market, asins]);
    return r.rows.map((x) => ({
      familyKey: x.family_key, ratings: x.ratings, reviewsUsed: x.reviews_used, kind: x.kind,
      text: x.text, reviewIds: x.review_ids, support: x.support, model: x.model, createdAt: x.created_at,
    }));
  };

  return { fresh, openFetch, markItem, saveReviews, closeFetch, byAsins, digest, summary,
    saveSummary, summaryByAsins, textsByIds, saveInsights, insightsByAsins, coveredKeys };
}
