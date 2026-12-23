# Data Model: spec 032

**Миграции нет.** Меняется только форма объекта ниши, который хранится внутри `aggregates` анализа, — и только для файлов нового формата. Объект прежнего формата не меняется ни в одном поле.

## Объект ниши нового формата (результат `parsePoeV2`)

```text
{
  format: 2,                                   // у прежнего формата поля нет (читается как 1)
  meta: { nicheId, nicheTitle, marketplaceId, capturedAt, lastUpdated, currency, pageUrl },
  parts: { products, metrics, trends, reviews } // каждое: "present" | "empty" | "missing"
  periods: { share: "T180", shareRecent: "T90", term: "T30", trendStep: "month" },

  nicheSummary: {
    avgPrice,                                  // средняя цена ПОСЛЕДНЕЙ месячной точки
    productCount,                              // число товаров последней месячной точки
    searchVolumeT30, searchVolumeGrowthT30,    // как у Amazon, за 30 дней
    clickCountT30, searchConversionT30,
    searchVolume12m,                           // сумма 12 месячных точек подряд, иначе null
    searchVolumeGrowth12m,                     // 12 против предыдущих 12, иначе null
    monthlyFactor,                             // (searchVolume12m / 12) / searchVolumeT30, иначе null
    priceRangeMin, priceRangeMax,
  },
  // НЕТ: searchVolumeT360, searchVolumeT90, min/maxUnits*, returnRateT360

  asinMetrics: [{
    asin, brand, title, imageUrl, category, launchDate, bsr, rating, reviews,
    price,                                     // средняя цена за самый длинный период (T180)
    clickShareT30, clickShareT90, clickShareT180,
    clickCountT30, clickCountT90, clickCountT180,
    sellers,                                   // число продавцов за T180
  }],                                          // сортировка по clickShareT180
  // НЕТ: clickShareT360, clickCountT360

  searchTermMetrics: [{
    term, svT30, growthT30, clickShareT30, clickCountT30, convT30, purchasesT30,
  }],                                          // сортировка по svT30
  // НЕТ: svT360, svT90, growthT360Yoy, convT360, clickShareT360, topClicked

  trends: [{                                   // МЕСЯЧНЫЕ точки
    date, sv, price, conv, productCount, brandCount, sellers, newProducts,
    top5Brand, top20Brand, top5Prod, top20Prod, avgReviews, avgRating,
  }],
  // НЕТ: sponsoredCount, oos, successT90

  launchPotential: {},                         // пусто: готовых показателей нет (выводятся слоем доступа)
  pdr: { negative: [{topic, pct, verbatims}], positive: [...], returns: [{topic, pct}] },
  insights: {},
}
```

**Правила разбора**

- Значение, которого нет в файле или которое `null`, остаётся `null`. Ни одно не становится нулём.
- Товары без дублей по ASIN; товар без рейтинга, категории или места в рейтинге остаётся в списке.
- `parts.products = "missing"`, если операции со списком товаров в файле нет; `"empty"`, если она есть и список пуст.
- Месячные точки сортируются по дате; «подряд» значит: каждый следующий месяц идёт сразу за предыдущим.
- Если операция записана дважды (`имя` и `имя#2`), берётся ответ с большим числом точек или строк; при равенстве — без суффикса.
- Поля с неустановленным смыслом и незнакомые поля не переносятся.

## Слой доступа (`shared/poe-view.js`)

Каждая функция возвращает значение вместе с периодом и признаком происхождения; для прежнего формата — ровно то, что читалось напрямую.

| Функция | Прежний формат | Новый формат |
|---|---|---|
| `shareLong(a)` | `clickShareT360`, период T360 | `clickShareT180`, период T180 |
| `shareRecent(a)` | `clickShareT90` | `clickShareT90` |
| `clicksLong(a)` | `clickCountT360` | `clickCountT180` |
| `termShare(t)` / `termConv(t)` | T360 | T30 |
| `termSv(t)` | `svT360`, период T360 | `svT30`, период T30 |
| `termMonthlySv(t, poe)` | `svT360 / 12` | `svT30 × monthlyFactor`, выведено; `null` без годового объёма |
| `annualSv(poe)` | `searchVolumeT360` | `searchVolume12m`, выведено |
| `annualSvGrowth(poe)` | `searchVolumeGrowthT360` | `searchVolumeGrowth12m`, выведено |
| `recentSvGrowth(poe)` | `searchVolumeGrowthT90` | `null` (у Amazon есть только рост за 30 дней — другая величина) |
| `trendStat(poe, key)` | `launchPotential[key]` → `{current, qoq, yoy}` | из месячных точек: последняя / −3 / −12; `derived: true`; отсутствующая точка → `null` |
| `returnRate(poe)` | `returnRateT360` | `null` |
| `unitsRange(poe)` | min/max единиц | `null` |
| `trendStep(poe)` | `"week"` | `"month"` |

## Пороги (`shared/thresholds.js`, группа `criterion1`)

Добавляются, прежние не меняются:

| Ключ | Значение | Смысл |
|---|---|---|
| `seasonMonthlyPoints` | 12 | окно и минимальная длина месячного ряда |
| `seasonMonthlyOkMax` | 1 | не больше стольких слабых месяцев — OK |
| `seasonMonthlyFailMin` | 3 | столько и больше — НЕ OK |

Порог слабой точки общий с недельным рядом (`seasonLowOf` = 0,70).

## Результат расчёта

Новые поля результата — добавочные и дописываются в явный перечень ключей `compute.js`:

- `poeInfo`: `{ format, periods, parts, missing: [...] }` — для подписей периодов и текстов «в файле нет части».
- В `criterion1.items["1g"].extra` добавляется `step: "week" | "month"` и для месячного ряда `downMonths`.

Оба исключаются из контрольного отпечатка как добавочные **до** их появления (приём spec 024: ворота пишутся первыми, чтобы у падения была одна причина).

## Запрет смешивания

`upsertPoePart(parts, incoming)` возвращает `{ action: "rejected", reason: "format_mismatch" }`, если формат входящей части отличается от формата уже лежащих. Состав анализа при этом не меняется.
