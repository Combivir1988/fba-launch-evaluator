// Пороги методологии (SKILL.md fba-launch-evaluator + курс «Выбор товара на Amazon»).
// Это ДАННЫЕ, не код: редактируются в UI (панель «Пороги») и сохраняются в анализе.

export const METHODOLOGY_VERSION = "2026-09-20"; // + вход в нишу: трафик, когорта новичков, отзывы, деньги по месяцам (spec 005); стоп-вопрос о бюджете — по пику вложений

export const DEFAULT_THRESHOLDS = {
  criterion1: {
    passCount: 6,                       // минимум зелёных из 8
    nicheRevenueMonthly: 500_000,       // 1a, $/мес
    priceOk: 30, priceWarn: 25,         // 1b, $
    adjSv: 3000,                        // 1c, /мес
    reviewsOk: 300, reviewsFail: 1000,  // 1d
    topBrandShare: 0.25,                // 1e
    hhiOk: 1500, hhiFail: 2500,         // 1f — концентрация ниши, шкала 0…10 000 (spec 019)
    // 1g — сезонность (spec 026). Мера сменилась: было отношение лучшей недели к худшей (зелёный в 1 нише
    // из 66), стала ДОЛЯ ИСТОРИИ В ПРОСАДКАХ. Ключи переименованы НАМЕРЕННО: оставить seasonOk значило бы,
    // что личный набор с seasonOk: 0.25 молча начнёт означать «четверть года в просадках — это нормально».
    seasonDownOk: 0.08,                 // меньше месяца года ниже обычного спроса → OK (замер: ok 47 из 66)
    seasonDownFail: 0.20,               // больше двух с половиной месяцев → НЕ OK (замер: fail 12 из 66)
    seasonLowOf: 0.70,                  // ниже этой доли медианы неделя считается слабой (при 85 % ровной остаётся 1 ниша из 66)
    seasonMinRun: 2,                    // просадка — не короче двух недель подряд: одиночная слабая неделя не сезон
    // 1g на МЕСЯЧНОМ ряду (spec 032): новый формат Amazon даёт тренды по месяцам, недельных точек нет.
    // Параметры выбраны замером на 60 живых недельных рядах, свёрнутых в месяцы (эталон — недельный статус
    // ok 42 · warn 6 · fail 12; перебрано 48 сочетаний). Механический перенос «не короче 2 точек» совпал в 82 %
    // и смягчил fail 12 → 9; лучшее по совпадению (87 %) назвало одну сезонную нишу ровной. Выбранное:
    // совпало 83 %, распределение то же 42 · 6 · 12, ошибок через ступень 0. Пороги — в МЕСЯЦАХ, не долях:
    // на двенадцати точках доля кратна 8,3 %, и «меньше 8 %» означало бы «ни одного слабого месяца».
    seasonMonthlyPoints: 12,            // окно и минимальная длина месячного ряда; меньше — «нет данных»
    seasonMonthlyOkMax: 1,              // не больше одного слабого месяца из двенадцати → OK
    seasonMonthlyFailMin: 3,            // три и больше → НЕ OK; между — погранично
    launchOk: 0.30, launchFail: 0.10,   // 1h, успешность запусков
    provenReviews: 100,                 // «проверенный» конкурент для медианы цены
    minTrendWeeks: 8,                   // меньше — «недостаточно истории»
  },
  economics: {
    marginMin: 0.30, profitMin: 15, cheapPrice: 25, cheapMarginMin: 0.40, // Gate 1
    cvrGrid: [0.08, 0.10, 0.12, 0.15], cvrPassMax: 0.12,                   // Gate 2
    roiOk: 1.5, roiLoss: 1.0, roiSuspicious: 2.0,                           // ROI
    c2PassCount: 8, roiAdsMin: 0.20, marginAdsMin: 0.25,                    // 2j / 2k
    cvrRealistic: [0.08, 0.15], ppcShareRealistic: [0.5, 0.9],             // 2c / 2e
    periodDays: 90,                                                         // горизонт 2g–2k
    // Возвраты (spec 020). Модель САМАЯ СТРОГАЯ: возвращённый товар списывается целиком.
    // При resalableShare = 0 и returnFee = 0 стоимость возвратов сводится к r x price x (1 - referral) —
    // каждый возврат стоит ровно той чистой выручки, которую продажа должна была принести.
    // Менять умолчания нельзя молча: на них держится тождество формулы и цифры всех прежних анализов.
    resalableShare: 0, returnFee: 0, returnRateSuspicious: 0.5,
  },
  budget: { receivingDays: 15, batches: 2 },                                // бюджет первой закупки
  traffic: { top2ShareMax: 0.80, relevantMin: 30, minSv: 100, groupsMin: 3, minCompetitors: 3, minPerfScore: 8, clusterWant: 15, clusterLimit: 40 }, // трафик по ключам + Cerebro multi-ASIN
  poe: { searchConvLow: 0.01, sponsoredHigh: 0.80, top20ProductsHigh: 0.70 },  // концентрация по POE
  challenger: {
    activateTopBrand: 0.25, passCount: 6,
    loyaltyOk: 0.05, loyaltyFail: 0.15,             // критерий 3
    leaderRatingSafe: 4.6, complaintMinPct: 15,     // критерий 4
    playersMin: 3, playerShareMin: 0.10, top5Ok: 0.30, top5Fail: 0.65, // критерий 5
  },
  reviewsMoat: { breakable: 500, medium: 2000 },   // ров отзывов лидера
  // Летаргия брендов (spec 019). Показатель ОПИСАТЕЛЬНЫЙ: ни на вердикт, ни на статусы критериев не влияет.
  // smooth — ОДИН коэффициент на числитель и знаменатель. Второго поля здесь нет намеренно: только при равенстве
  // слагаемых бренд с долей отзывов, равной доле выручки, даёт ровно 1,00 при любом размере; при неравенстве
  // индекс начинает мерить «крупный против мелкого». moneyMin — порог ПО ДЕНЬГАМ: без него ярлык гиганта
  // достаётся мёртвым листингам (замер: у брендов с выручкой <1 % индекс доходит до 42).
  lethargy: { smooth: 0.01, moneyMin: 0.10, giantMin: 2.0, tiredMin: 1.5, efficientMax: 0.8 },
  scorecard: {
    weights: { market: 0.25, competition: 0.25, economics: 0.25, brandFit: 0.15, opRisk: 0.10 },
    bands: { goPriority: 80, go: 60, rework: 40 },
  },
  reconciliation: { noise: 0.10, borderline: 0.30 }, // сверка источников
  checklist: { designTestMin: 30, lifecycleMonthsMin: 25, listingsHigh: 3000 },
  // Вход в нишу (spec 005). Пороги достижимости — предварительные, на вердикт не влияют.
  entry: { minOverlap: 5, cohortMinAgeMonths: 2, cohortMaxAgeMonths: 24, minCohort: 3, inheritedReviewRate: 0.10, reachOkPct: 75, reachWarnPct: 90, reachOkProducts: 5, dateGapDays: 90, clickPriceGap: 0.15 },
  // Сценарии продаж (spec 020): отличается только скорость выхода на цель, сама цель общая.
  // Замер 2026-11-12: самый глубокий пик вложений — у БЫСТРОГО роста, а не у медленного
  // (медленные продажи = более редкие и меньшие дозаказы). Денег не хватает, когда всё получается.
  // reviewRate 0,02 — УМОЛЧАНИЕ на случай, когда когорты новичков нет. Где она есть, доля считается
  // по ней (spec 022): замер 2026-11-14 по 182 участникам когорт — медиана 3,53 %, 90-й процентиль 12,18 %,
  // 95-й 19,08 %, 99-й 101,74 %. Выше 100 % физически невозможно (отзывов больше, чем продано за всё время),
  // такие участники отбрасываются — их 2 из 182. reviewRateCap 0,20 — потолок на случай, когда битая
  // не одна строка, а большая часть когорты: отсекает 9 участников из 182 и 2 медианы по нишам из 30.
  cashflow: { horizonMonths: 12, rampMonths: 6, reviewRate: 0.02, reviewRateCap: 0.20, reviewRateMinMembers: 3, vineReviews: 30, newListingCvrFactor: 0.7,
    slowFactor: 1.5, fastFactor: 0.6, safetyDays: 14 },
  // План измерений (spec 020). Эти два числа НЕ выводятся из экономики ниши: первое — вопрос
  // статистической достоверности, второе — сколько терпеть, прежде чем вмешиваться. Остальные
  // пороги плана вычисляются из расчёта и в настройках не хранятся.
  launchPlan: { minSessions: 300, acosDaysInRow: 7 },
  borderline: { pct: 0.15 },
  // Радар товарных идей (spec 021). На расчёт ниши и вердикт НЕ влияет: compute() этих порогов не читает.
  // thresholdMult — во сколько раз выше фона СВОЕГО раздела; фон — медиана, поэтому один виральный
  // элемент его не сдвигает. minAgeDays — пол возраста: без него вышедшее час назад получило бы
  // бесконечную скорость и заняло ленту собой. minSample — меньше элементов в окне, и отбор не делается
  // вовсе: без фона «выделяется» не определено, а показывать всё подряд запрещено.
  ideas: { thresholdMult: 3, goalRatioMin: 1.0, compareWindowDays: 90, minAgeDays: 1, minSample: 5, keepItemDays: 7, failsBeforePause: 5, freshShareMin: 0.5 },
  priceBand: { smallSample: 15, minSample: 5 },
  // Этап 2 — конфигурация продукта (spec 010): область страниц, кэш, пачки AI, числовые поля как дискретные
  config: { topForSchema: 40, maxAsins: 150, cacheDays: 30, batchSize: 6, numericDistinctMax: 12, minAnalogs: 5 },
  // Amazon как продавец (spec 012): block — однозначно No-Go, consider — учитывать в общей картине (1e, scorecard, чеклист); область: вся ниша или ценовой диапазон
  // Этап 3 — SEO-листинг (spec 017): сколько ключей берём в работу, что считаем обязательным и белым пятном, лимиты полей Amazon.
  // Лимиты вынесены в пороги намеренно: правила Amazon меняются, и это не повод править код. backendBytes — БАЙТЫ UTF-8, остальное — знаки.
  stage3: { topKeywords: 50, mustHaveShare: 0.5, whiteSpaceShare: 0.05, titleMax: 75, highlightsMax: 125, bulletMax: 500, backendBytes: 250 },
  amazon: { mode: "block", scope: "niche", vendorWatch: 0.15, vendorBlock: 0.6 }, // spec 016: своя марка Amazon — No-Go всегда; вендор — по доле рынка // ценовой диапазон: меньше smallSample листингов — предупреждение, меньше minSample — конкурентные показатели не считаются
};

/** Глубокое слияние пользовательских порогов с дефолтами. */
export function mergeThresholds(custom) {
  const out = structuredClone(DEFAULT_THRESHOLDS);
  if (!custom || typeof custom !== "object") return out;
  for (const [k, v] of Object.entries(custom)) {
    if (v && typeof v === "object" && !Array.isArray(v) && out[k]) Object.assign(out[k], v);
    else if (v !== undefined) out[k] = v;
  }
  return out;
}

// ---------- личные наборы порогов (spec 011) ----------
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
/** Только известные пороги правильного типа и только те, что отличаются от умолчаний (набор хранит diff, чтобы новые умолчания не «замораживались»). */
export function thresholdOverrides(custom) {
  const out = {};
  for (const [g, obj] of Object.entries(custom || {})) {
    const d = DEFAULT_THRESHOLDS[g]; if (!d || typeof d !== "object" || !obj || typeof obj !== "object" || Array.isArray(obj)) continue;
    for (const [k, v] of Object.entries(obj)) {
      const dv = d[k]; if (dv === undefined) continue;
      const okNum = isNum(dv) && isNum(v);
      const okStr = typeof dv === "string" && typeof v === "string" && v.length <= 40;
      const okArr = Array.isArray(dv) && Array.isArray(v) && v.length > 0 && v.every(isNum);
      const okObj = dv && typeof dv === "object" && !Array.isArray(dv) && v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length > 0 && Object.entries(v).every(([kk, vv]) => isNum(dv[kk]) && isNum(vv));
      if (!okNum && !okStr && !okArr && !okObj) continue;
      if (JSON.stringify(v) === JSON.stringify(dv)) continue;
      (out[g] ||= {})[k] = v;
    }
  }
  return out;
}
export const PRESET_LIMITS = { max: 20, nameMax: 60, idMax: 40 };
/** Наборы порогов из настроек учётной записи: форма проверяется, лишнее отбрасывается; при грубом нарушении — ошибка. */
export function sanitizePresets(list) {
  if (!Array.isArray(list)) throw new Error("наборы — не список");
  if (list.length > PRESET_LIMITS.max) throw new Error(`не больше ${PRESET_LIMITS.max} наборов`);
  const ids = new Set();
  return list.map((p, i) => {
    if (!p || typeof p !== "object") throw new Error(`набор ${i + 1}: не объект`);
    const id = String(p.id ?? "").trim().slice(0, PRESET_LIMITS.idMax) || "p" + (i + 1); if (ids.has(id)) throw new Error("повторяющийся id"); ids.add(id);
    const name = String(p.name ?? "").trim().slice(0, PRESET_LIMITS.nameMax); if (!name) throw new Error(`набор ${i + 1}: пустое имя`);
    const thresholds = thresholdOverrides(p.thresholds);
    const updatedAt = typeof p.updatedAt === "string" && !Number.isNaN(Date.parse(p.updatedAt)) ? p.updatedAt : new Date().toISOString();
    return { id, name, thresholds, updatedAt };
  });
}
