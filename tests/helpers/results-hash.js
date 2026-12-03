// Отпечаток результатов расчёта для тестов совместимости: новые возможности не должны менять то, что ядро считало раньше.
//  • spec 003 (ценовой диапазон), подсказка CVR: при пустом диапазоне результаты те же, что до появления фильтра;
//  • spec 005 (вход в нишу): стоп-вопрос о бюджете НАМЕРЕННО переведён на помесячный сценарий, поэтому `budget` и зависящий от него `verdict`
//    из отпечатка исключены (их поведение проверяют budget.test.js и cashflow.test.js). Всё остальное обязано совпадать с расчётом до spec 005.
//  • spec 020 (возвраты в экономике): НАМЕРЕННО меняет прибыль на единицу ТАМ, ГДЕ ВОЗВРАТЫ ЕСТЬ,
//    и через неё маржу, ROI, Gate 1, сетку Gate 2, безубыточный CVR, ось экономики и пограничные значения.
//    Там, где доля возвратов равна нулю или НЕИЗВЕСТНА, отпечаток обязан остаться прежним — это ворота SC-002.
//    Добавочные поля (returnCost, netGross, признаки) из отпечатка исключены: иначе совпадение означало бы
//    «сравниваем не то», а не «расчёт не тронут».
//  • spec 019 (концентрация ниши): НАМЕРЕННО меняет подпункт 1f — он мерил долю топ-5 БРЕНДОВ (зелёный в 1 нише из 65)
//    и стал мерить концентрацию ниши. Меняется value/status/source/unit/threshold у 1f и, как следствие, okCount Критерия 1.
//    Новые ПОЛЯ концентрации и летаргии из отпечатка исключены — они добавочные и на прежний расчёт не влияют.
//  • spec 016 (своя марка Amazon или вендор): НАМЕРЕННО меняет 1e и ось «конкуренция» там, где в нише продаёт Amazon:
//    раньше любой такой листинг валил 1e и снимал 2 балла, теперь это зависит от того, чей это бренд и какая у него доля.
//    Отпечаток фикстуры обновлён (в ней Amazon Basics); на нишах без Amazon отпечатки прежние.
//  • spec 022 (отзывы в отчёте): НАМЕРЕННО меняет статус подпункта 1d — он мерил СРЕДНЕЕ число отзывов
//    (42 ниши из 67 в «не OK») и стал мерить МЕДИАНУ (15 из 67). Статус 1d и зависящий от него okCount
//    Критерия 1 из отпечатка НЕ исключаются: изменение намеренное, и отпечаток обязан его показать.
//    Исключаются только ДОБАВОЧНЫЕ поля — действующий уровень барьера с его основанием и источник доли
//    с отзывом (сама доля живёт в entry и cashflow, а они исключены целиком строкой ниже). Там, где медиана и среднее дают ОДИН статус,
//    отпечаток обязан остаться прежним — это ворота SC-003.
//  • spec 026 (сезонность по длительности): НАМЕРЕННО меняет подпункт 1g — он мерил отношение лучшей недели
//    к худшей (зелёный в 1 нише из 66) и стал мерить ДОЛЮ ИСТОРИИ В ПРОСАДКАХ. Значение и статус 1g и
//    зависящий от них okCount Критерия 1 из отпечатка НЕ исключаются: изменение намеренное, и отпечаток
//    обязан его показать. Исключаются только ДОБАВОЧНЫЕ поля в extra подпункта — downShare, depth, months,
//    dips, longest, lowOf: без этого отпечаток сдвинулся бы и у ниш, где статус не изменился.
//    ЗДЕСЬ ВОРОТА ИНОГО РОДА, ЧЕМ В ПРЕЖНИХ СПЕКАХ: там отпечаток обязан был НЕ сдвинуться, здесь он
//    сдвинуться ОБЯЗАН, поэтому привычная формулировка ничего не доказала бы. Контроль сужен до
//    поимённого перечня полей, которым двигаться разрешено; всё остальное сверяется как раньше.
// Новые поля и метки времени в отпечаток не входят. Контрольные значения сняты на коде ДО spec 005 (коммит 06ec78a).
import { createHash } from "node:crypto";

export function stripNew(results) {
  const r = JSON.parse(JSON.stringify(results));
  delete r.computedAt; delete r.methodologyVersion; delete r.priceBand; delete r.cvrHint;
  for (const s of r.priceSegments?.segments || []) delete s.selected;
  delete r.budget; delete r.verdict;
  // priceDistribution — spec 024, ДОБАВОЧНОЕ: распределение цен по коридорам ничего не решает, оно объясняет.
  // productLine — spec 025, ДОБАВОЧНОЕ: предлагаемая товарная линейка ни на что не влияет (ворота SC-003).
  // Оба исключены ДО того, как поле появилось в расчёте: иначе первый же прогон уронит отпечаток,
  // и причину («задето лишнее» или «просто добавилось поле») пришлось бы выяснять задним числом.
  // reviewsFetch, reviewsByAsin — spec 029, ДОБАВОЧНЫЕ: сводка о собранных отзывах (что и когда собирали,
  // сколько получено, сколько стоило). Исключены ДО того, как поля появились в расчёте: иначе первый же
  // прогон уронит отпечаток, и причину («задето лишнее» или «просто добавились поля») пришлось бы
  // выяснять задним числом. Сами ТЕКСТЫ отзывов в анализе не лежат вовсе — они в отдельных таблицах,
  // потому что анализ весит до 1994 КБ при пределе около 3 МБ (замер 2026-12-03).
  for (const k of ["entry", "cashflow", "clickPrice", "borderline", "regulatory", "dataNotes", "config", "configScope", "amazon", "priceConfig", "sourceOverlap", "hero", "patentsToChecklist", "stage3", "launchPlan", "marketStructure", "priceDistribution", "productLine", "reviewsFetch", "reviewsByAsin"]) delete r[k]; // launchPlan — spec 020, добавочный
  if (r.economics) { // spec 020: добавочные поля возвратов — на прежний расчёт не влияют
    delete r.economics.returnRate; delete r.economics.returnSource; delete r.economics.returnCost;
    delete r.economics.netGross; delete r.economics.returnsCounted; delete r.economics.returnRateSuspicious; }
  // spec 022: добавочные поля — действующий уровень барьера и источник доли с отзывом
  if (r.reviewBarrierEffective) delete r.reviewBarrierEffective;
  // decidedBy — ДОБАВОЧНОЕ поле: оно говорит, какая величина решала, но само ничего не меняет.
  // Без исключения отпечаток сдвинулся бы у всех ниш, включая те, где статус не изменился,
  // и ворота SC-003 перестали бы что-либо доказывать.
  for (const it of Object.values(r.criterion1?.items || {})) delete it.decidedBy;
  // spec 026: ДОБАВОЧНЫЕ поля сезонности. Перечень поимённый — extra есть и у 1f (spec 019), и его трогать нельзя.
  for (const k of ["downShare", "depth", "months", "monthsLabel", "dips", "longest", "lowOf", "downWeeks", "normal", "weeks"]) delete r.criterion1?.items?.["1g"]?.extra?.[k];
  if (r.competition) { delete r.competition.amazonAsins; delete r.competition.amazonListings; delete r.competition.amazonRevenueShare; delete r.competition.own; delete r.competition.incumbent;
    // spec 019: добавочные поля — концентрация, поясняющие числа и летаргия. На то, что ядро считало раньше, они не влияют.
    delete r.competition.hhi; delete r.competition.top5ListingShare; delete r.competition.listingCount; delete r.competition.lethargyRevenueShare;
    for (const b of r.competition.brands || []) { delete b.reviewsSum; delete b.reviewsShare; delete b.lethargy; delete b.lethargyLabel; } } // own/incumbent — новые поля (spec «я уже в нише»), на прежние расчёты не влияют
  return r;
}
export const resultsHash = (results) => createHash("sha256").update(JSON.stringify(stripNew(results))).digest("hex").slice(0, 16);
