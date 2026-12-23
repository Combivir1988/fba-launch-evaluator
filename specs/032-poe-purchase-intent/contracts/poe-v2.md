# Контракт: файл нового формата → внутренний объект

Источник — файл расширения POE Analyzer ≥ 1.6.0: `meta.schemaVersion = 2`, данные в `data.purchaseIntentOps[<имя операции>] = { variables, data, capturedAt }`. Имена операций сопоставляются без учёта регистра первой буквы.

## Опознание

Файл — нового формата, если `data.purchaseIntentOps` — объект с хотя бы одной операцией, имя которой содержит `PurchaseIntent`. `meta.schemaVersion` — подтверждение, а не условие: решает содержимое.

## Соответствие полей

**Операция `getPurchaseIntent` → `data.purchaseIntent`**

| Поле файла | Внутреннее поле |
|---|---|
| `id` | `meta.nicheId` |
| `title` | `meta.nicheTitle` |
| `obfuscatedMarketplaceId` | `meta.marketplaceId` |
| `metrics.searchVolumeT30` | `nicheSummary.searchVolumeT30` |
| `metrics.searchVolumeGrowthRateT30` | `nicheSummary.searchVolumeGrowthT30` |
| `metrics.clickCountT30` | `nicheSummary.clickCountT30` |
| `metrics.searchConversionRateT30` | `nicheSummary.searchConversionT30` |
| `segmentationMetadata.priceRange.min/maxAvgSellingPrice` | `nicheSummary.priceRangeMin/Max` |
| `purchaseIntentSearchTerms[].keywords` | `searchTermMetrics[].term` |
| `…searchVolumeT30` | `svT30` |
| `…searchVolumeGrowthRateT30` | `growthT30` |
| `…clickShareT30` / `clickCountT30` | `clickShareT30` / `clickCountT30` |
| `…searchConversionRateT30` | `convT30` |
| `…purchaseCountT30` | `purchasesT30` |
| `metrics.annualizedEntitlementT30`, `tags`, сеансовые метрики, показы | **не переносятся** |

**Операция `GetPurchaseIntentAsinMetrics` → `data.purchaseIntentAsinMetrics[]`**

| Поле файла | Внутреннее поле |
|---|---|
| `asin`, `brand`, `asinTitle`, `imageUrl`, `category`, `launchDate` | `asin`, `brand` (пусто → «(без бренда)»), `title`, `imageUrl`, `category`, `launchDate` |
| `avgBestSellerRank` | `bsr` |
| `customerReviewStarRating` / `customerReviewCount` | `rating` / `reviews` |
| `metricsT30/T90/T180.clickShare` | `clickShareT30/T90/T180` |
| `metricsT30/T90/T180.clickCount` | `clickCountT30/T90/T180` |
| `metricsT180.avgSellingPrice` | `price` |
| `metricsT180.sellingPartnerCount` | `sellers` |

**Операция `getPurchaseIntentTrendsMetrics` → `data.purchaseIntentTrendsMetrics.t30.dataPoints[]`**

| Поле файла | Внутреннее поле |
|---|---|
| `datasetDate` | `date` |
| `searchVolume` | `sv` |
| `avgSellingPrice` | `price` |
| `searchConversionRate` | `conv` |
| `productCount`, `brandCount`, `sellingPartnerCount`, `newProductCount` | `productCount`, `brandCount`, `sellers`, `newProducts` |
| `top5BrandClickShare`, `top20BrandClickShare`, `top5ProductsClickShare`, `top20ProductsClickShare` | `top5Brand`, `top20Brand`, `top5Prod`, `top20Prod` |
| `avgProductReviewCount`, `avgProductRating` | `avgReviews`, `avgRating` |
| `benchmark`, `t7`, `avgSearchAttributedUnitsSold`, `topProductCount`, `top5ProductAvgSellingPrice` | **не переносятся** |

**Операция `GetPurchaseIntentCustomerReviewInsights` → `…customerReviewTopics[]`**

| Поле файла | Внутреннее поле |
|---|---|
| `name` + `negativeReviewInsights.{percentOfMentions, verbatims}` | `pdr.negative[]` `{topic, pct, verbatims}` (до 10, по убыванию доли) |
| `name` + `positiveReviewInsights.{…}` | `pdr.positive[]` |
| `name` + `returnsInsights.percentOfMentions` | `pdr.returns[]` `{topic, pct}` (доля > 0, до 10) |
| `subTopics`, `trends` тем | **не переносятся** (вне зоны) |

## Выводимые поля

| Поле | Правило | Когда `null` |
|---|---|---|
| `searchVolume12m` | сумма `sv` двенадцати последних месячных точек | точек меньше 12, либо среди последних 12 есть пропуск месяца или `sv = null` |
| `searchVolumeGrowth12m` | `sum(последние 12) / sum(предыдущие 12) − 1` | нет 24 точек подряд, либо знаменатель ≤ 0 |
| `monthlyFactor` | `(searchVolume12m / 12) / searchVolumeT30` | нет годового объёма либо `searchVolumeT30` ≤ 0 |
| `nicheSummary.avgPrice` | `price` последней месячной точки | точек нет |
| `nicheSummary.productCount` | `productCount` последней точки | точек нет |

## Инварианты

- **И-1.** В объекте нового формата нет ни одного ключа, содержащего `T360`.
- **И-2.** Ни одно отсутствующее значение не равно нулю: `returnRate`, `unitsRange`, `recentSvGrowth` — `null`.
- **И-3.** Сумма `clickShareT180` по товарам ≤ 1,0001; то же для T90 и T30.
- **И-4.** `searchVolume12m` либо равен сумме ровно двенадцати точек, либо `null` — частичной суммы не бывает.
- **И-5.** `monthlyFactor` не применяется, если он `null`: `termMonthlySv` тогда `null`, а не `svT30`.
- **И-6.** `trendStat(...).yoy` берётся из точки ровно на двенадцать месяцев раньше последней; если её нет или значение в ней `null` — `yoy = null`.
- **И-7.** Разбор файла прежнего формата не затронут: `parsePoe` возвращает объект, побайтно равный прежнему.
- **И-8.** Слой доступа для объекта прежнего формата возвращает то же значение, что прямое чтение поля, включая `null` и `undefined`.
- **И-9.** `upsertPoePart` не добавляет часть другого формата и не меняет состав при отказе.
- **И-10.** `parts.products = "missing"` и `"empty"` дают разные тексты в каждом разделе, который зависит от товаров.
- **И-11.** Сезонность месячного ряда не считается при числе точек меньше `seasonMonthlyPoints`; недельное правило к месячному ряду не применяется и наоборот.
- **И-12.** Данные для AI и ТЗ по новому формату не содержат ключей с `T360`; каждый объём и доля идут с названным периодом.

## Контрольные примеры

| Пример | Вход | Ожидание |
|---|---|---|
| A | образец целиком | контрольные значения из research.md |
| B | образец без операции со списком товаров | `parts.products = "missing"`; текст называет вкладку товаров |
| C | образец, список товаров пуст | `parts.products = "empty"`; текст «в нише нет товаров» |
| D | образец, оставлено 11 месячных точек | `searchVolume12m = null`, `monthlyFactor = null`, `termMonthlySv = null`, 1g «нет данных» |
| E | образец, удалена одна точка из середины последних 12 | `searchVolume12m = null` (пропуск месяца) |
| F | образец, 12–23 точки | годовой объём есть, годовой рост `null` |
| G | в анализе файл прежнего формата, добавляется образец | отказ `format_mismatch`, состав не изменён |
| H | два образца разных ниш | объединение: товары без дублей, доли T180 от суммы кликов T180 |
| I | образец, у товара `customerReviewStarRating = null` | товар в списке, `rating = null` |
| J | файл прежнего формата | результат и отпечаток прежние |
| K | образец, 12 точек со слабыми 1 / 2 / 3 месяцами | 1g: ok / warn / fail |
