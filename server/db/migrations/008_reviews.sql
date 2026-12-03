-- spec 029: настоящие отзывы покупателей по выбранным товарам.
--
-- ПОЧЕМУ ОТДЕЛЬНЫЕ ТАБЛИЦЫ, А НЕ ПОЛЕ В АНАЛИЗЕ — ЭТО ЗАМЕР, А НЕ ВКУС.
-- Анализ хранится как core + сжатые агрегаты и весит медиану 138 КБ при максимуме 1994 КБ,
-- а предел одного анализа — около 3 МБ (замер spec 007). Остаток у самого тяжёлого — около мегабайта.
-- Отзыв весит в среднем 287 знаков; несколько тысяч отзывов в этот остаток не помещаются.
-- Хуже того, история версий (spec 009) хранит КОПИИ анализа — каждый сохранённый внутрь отзыв
-- умножался бы на число версий.
--
-- СЛЕДСТВИЕ, КОТОРОЕ НАДО ПРОГОВОРИТЬ: публичная ссылка и автономный HTML — это СНИМОК анализа.
-- Всё, что лежит здесь, туда не попадает по построению. Отдельного запрета не требуется —
-- требуется не делать исключения.

-- Один отзыв — одна строка.
CREATE TABLE review (
  id            uuid PRIMARY KEY,
  asin          text NOT NULL,
  market        text NOT NULL DEFAULT 'US',
  external_id   text NOT NULL,              -- идентификатор отзыва у источника
  rating        numeric(2,1),
  posted_on     date,
  title         text,
  body          text,
  verified      boolean,
  variant_asin  text,
  variant       text,
  helpful       integer,
  images        jsonb,
  country       text,
  url           text,
  fetched_at    timestamptz NOT NULL DEFAULT now(),
  -- ПРАВИЛО ПРОТИВ ДУБЛЕЙ ДЕРЖИТ БАЗА, А НЕ ДОГОВОРЁННОСТЬ В КОДЕ.
  -- Живая проба 2026-12-03: два варианта одной карточки вернули 30 ПОЛНОСТЬЮ совпадающих отзывов,
  -- и оба раза они были оплачены. Схлопывание карточек не даёт платить дважды, а это ограничение
  -- не даёт сохранить дважды — две разные беды, и лечатся они в разных местах.
  CONSTRAINT uq_review UNIQUE (asin, market, external_id)
);
CREATE INDEX ix_review_asin ON review (asin, market);
CREATE INDEX ix_review_fetched ON review (fetched_at);

-- Один сбор: что заказывали, что получили и сколько это стоило.
-- ЕДИНСТВЕННОЕ МЕСТО, ГДЕ ВИДНО РАСХОЖДЕНИЕ между обещанной и списанной суммой.
CREATE TABLE review_fetch (
  id             uuid PRIMARY KEY,
  analysis_id    uuid REFERENCES analyses(id) ON DELETE SET NULL,
  asins          jsonb NOT NULL,            -- представители карточек, ушедшие в платный запрос
  ratings        jsonb NOT NULL,            -- какие оценки заказывали
  cap_per_asin   integer NOT NULL,
  market         text NOT NULL DEFAULT 'US',
  estimated_usd  numeric(10,4),             -- что человеку показали ДО запуска
  actual_usd     numeric(10,4),             -- что списалось на самом деле
  run_ref        text,                      -- ссылка на запуск у источника
  status         text NOT NULL CHECK (status IN ('running', 'done', 'failed')),
  fail_reason    text,
  started_at     timestamptz NOT NULL DEFAULT now(),
  finished_at    timestamptz,
  started_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  -- неудача обязана быть названа: «не получилось» без причины человеку ничего не говорит
  CONSTRAINT ck_fetch_fail_has_reason CHECK (status <> 'failed' OR fail_reason IS NOT NULL)
);
CREATE INDEX ix_fetch_analysis ON review_fetch (analysis_id, started_at DESC);

-- Состояние каждой карточки в сборе. Без этой таблицы неудача по одному товару
-- выглядела бы неудачей всего сбора, а «отзывов нет» — ошибкой.
CREATE TABLE review_fetch_item (
  fetch_id   uuid NOT NULL REFERENCES review_fetch(id) ON DELETE CASCADE,
  asin       text NOT NULL,
  state      text NOT NULL CHECK (state IN ('ok', 'cached', 'empty', 'failed')),
  reason     text,
  collected  integer NOT NULL DEFAULT 0,
  PRIMARY KEY (fetch_id, asin),
  CONSTRAINT ck_item_fail_has_reason CHECK (state <> 'failed' OR reason IS NOT NULL)
);
