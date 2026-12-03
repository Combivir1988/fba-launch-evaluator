-- spec 030: обобщение собранных отзывов.
--
-- ПОЧЕМУ ЭТО ВООБЩЕ НУЖНО: источник присылает ВМЕСТЕ С ОТЗЫВАМИ готовую сводку мнений
-- и разбор по признакам с раскладом «хвалят / ругают». Приложение их разбирало, один раз
-- отправляло на экран и нигде не сохраняло — перезагрузил страницу, и нет. То есть часть
-- ответа была уже ОПЛАЧЕНА и выбрасывалась.
--
-- Признаки считаются по ВСЕЙ карточке, а не по оплаченным отзывам: замер 2026-12-03 —
-- собрано 30 отзывов, признаки посчитаны по 433 отзывам с текстом из 2002 оценок.
-- Именно они отвечают на вопрос «что сломано»: при СРЕДНЕЙ оценке 4,3 у товара стоит
-- Size +9 −39 (81 % недовольных), Material +10 −26 (72 %), Scratch-resistant +8 −24 (75 %),
-- тогда как Quality +145 −33 (19 %). Ни оценка, ни темы POE этого не показывают.
--
-- ГДЕ ЖИВЁТ: отдельно от анализа, тем же решением, что и тексты отзывов в миграции 008.
-- Анализ весит до 1994 КБ при пределе около 3 МБ, а история версий хранит КОПИИ анализа.
-- Следствие: публичная ссылка и скачанный HTML — это снимок анализа, поэтому ничего отсюда
-- туда не попадает ПО ПОСТРОЕНИЮ. Отдельного запрета не требуется.

-- ====================================================================================
-- КЛЮЧ РОДСТВА (D16) — почему не ASIN того варианта, за который заплатили.
--
-- Представитель карточки — это самый денежный вариант (shared/reviews-pick.js), и в новой
-- выгрузке Xray победить может другой. Сама по себе смена представителя записи не сиротит:
-- поиск идёт по всему списку товаров анализа. Но два случая её теряют:
--   1) оплаченный вариант ИСЧЕЗ из новой выгрузки (снят с продажи, или выгрузка мельче);
--   2) ниша больше 400 товаров и он не попал в срез asins.slice(0, 400) — в проверенной нише
--      719 товаров, так что случай не умозрительный.
-- parentAsin от выручки и от глубины выгрузки не зависит и переживает оба.
--
-- ЭТО ДЕФЕКТ ПЕРВОГО ВЫПУСКА, А НЕ НОВОГО: миграция 008 не хранит родство вообще, значит
-- ОТЗЫВЫ теряются ровно так же. Поэтому колонка добавляется и в review — чинятся обе половины.
-- ====================================================================================
ALTER TABLE review ADD COLUMN family_key text;
UPDATE review SET family_key = asin WHERE family_key IS NULL;   -- прежние 162 отзыва: родства мы не знаем,
-- и придумывать его задним числом нельзя. Вариант «сам себе родитель» — это ровно то, что даёт
-- families() для товара без вариаций, то есть не догадка, а честное «родство неизвестно».
ALTER TABLE review ALTER COLUMN family_key SET NOT NULL;
CREATE INDEX ix_review_family ON review (family_key, market);

-- Обобщение товара. Одна строка на карточку.
CREATE TABLE review_summary (
  id             uuid PRIMARY KEY,
  family_key     text NOT NULL,             -- по нему идёт поиск (D16)
  asin           text NOT NULL,             -- вариант, по которому платили: факт происхождения
  market         text NOT NULL DEFAULT 'US',
  brand          text,
  product_title  text,
  total_ratings  integer,                   -- сколько у товара оценок всего
  text_reviews   integer,                   -- сколько из них С ТЕКСТОМ — за них и платят
  average_rating numeric(2,1),
  -- ЭТО ДОЛИ В ПРОЦЕНТАХ, А НЕ ШТУКИ. Замер: {"1":6,"2":4,"3":8,"4":13,"5":69} даёт ровно 100
  -- при 2002 оценках. Имя поля обязано это говорить: сохрани мы их как число отзывов, первый же
  -- читатель сложил бы их как штуки и получил правдоподобную ложь, а заметить было бы некому.
  star_shares    jsonb,
  customers_say  text,                      -- сводка мнений источника, по-английски, как пришла
  fetched_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_review_summary UNIQUE (family_key, market),
  CONSTRAINT ck_summary_family CHECK (length(family_key) > 0)
);

-- Признак товара: «Size(48) +9 −39». Признаков 6–8 на карточку.
CREATE TABLE review_aspect (
  id          uuid PRIMARY KEY,
  summary_id  uuid NOT NULL REFERENCES review_summary(id) ON DELETE CASCADE,
  name_raw    text NOT NULL,                -- как прислал источник: «Value for money»
  mentions    integer NOT NULL,             -- число в скобках у источника
  positive    integer NOT NULL,
  negative    integer NOT NULL,
  -- РАВЕНСТВО ДЕРЖИТ БАЗА. Замер: в образце positiv + negativ = N выполняется всегда.
  -- Если источник пришлёт другое, запись не ляжет, и это станет видно сразу,
  -- а не через месяц через неверную долю недовольных.
  CONSTRAINT ck_aspect_sum CHECK (positive + negative = mentions),
  CONSTRAINT ck_aspect_nonneg CHECK (positive >= 0 AND negative >= 0),
  CONSTRAINT uq_aspect UNIQUE (summary_id, name_raw)
);
-- для свода по нише: он складывает признаки поперёк товаров
CREATE INDEX ix_aspect_name ON review_aspect (name_raw);

-- Разбор собранных ТЕКСТОВ моделью. Одна строка на утверждение.
CREATE TABLE review_insight (
  id           uuid PRIMARY KEY,
  family_key   text NOT NULL,
  market       text NOT NULL DEFAULT 'US',
  ratings      jsonb NOT NULL,              -- набор оценок, по которому считали
  reviews_used integer NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('claim', 'praise')),
  text         text NOT NULL,
  -- ОПОЗНАВАТЕЛИ ОТЗЫВОВ, ПРОВЕРЕННЫЕ НА СУЩЕСТВОВАНИЕ (D8). Модель возвращает их, а НЕ число:
  -- число считаем мы как длину проверенного списка. Число от модели проверить нечем.
  review_ids   jsonb NOT NULL,
  support      integer NOT NULL,
  model        text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  -- УТВЕРЖДЕНИЕ БЕЗ ОТЗЫВОВ ПОД НИМ НЕ МОЖЕТ СУЩЕСТВОВАТЬ В БАЗЕ.
  -- Это ворота SC-002, закреплённые базой, а не намерением: строка с нулевой опорой не ляжет.
  CONSTRAINT ck_insight_support CHECK (support > 0),
  CONSTRAINT ck_insight_ids CHECK (jsonb_array_length(review_ids) = support),
  CONSTRAINT ck_insight_family CHECK (length(family_key) > 0)
);
CREATE INDEX ix_insight_family ON review_insight (family_key, market);
