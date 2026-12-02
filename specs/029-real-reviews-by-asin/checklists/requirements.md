# Specification Quality Checklist: настоящие отзывы покупателей по выбранным ASIN

**Purpose**: проверка полноты и качества спецификации перед планированием
**Created**: 2026-12-02
**Feature**: [spec.md](../spec.md)

## Content Quality

- [x] No implementation details (languages, frameworks, APIs)
- [x] Focused on user value and business needs
- [x] Written for non-technical stakeholders
- [x] All mandatory sections completed

## Requirement Completeness

- [x] No [NEEDS CLARIFICATION] markers remain
- [x] Requirements are testable and unambiguous
- [x] Success criteria are measurable
- [x] Success criteria are technology-agnostic (no implementation details)
- [x] All acceptance scenarios are defined
- [x] Edge cases are identified
- [x] Scope is clearly bounded
- [x] Dependencies and assumptions identified

## Feature Readiness

- [x] All functional requirements have clear acceptance criteria
- [x] User scenarios cover primary flows
- [x] Feature meets measurable outcomes defined in Success Criteria
- [x] No implementation details leak into specification

## Notes

Названия конкретного сборщика, его параметров и цен в спецификации **нет намеренно**: это выбор реализации,
и он принадлежит плану. В спецификации остались только свойства, которые человек почувствует, —
что операция платная, что сумма видна заранее, что за одно и то же не платят дважды.

**Что планирование обязано установить ЗАМЕРОМ, а не выбрать по вкусу** (в спецификации эти места
намеренно оставлены решением плана):

1. **Какую величину суммы показывать** (FR-002). Распределение отзывов по оценкам заранее неизвестно.
   Варианты — верхняя граница, диапазон, оценка с названной неопределённостью — различаются тем, насколько
   человек ошибётся в ожиданиях. Выбор обосновывается замером на живых нишах, с названной ценой каждого варианта.
2. **Правило подсветки рекомендованных товаров** (FR-008, ворота SC-005). Запрет назван в спецификации:
   совпадение с «топ по выручке» считается вырождением. Кандидаты (лидеры, новички, товары с низкой оценкой
   при высокой выручке, товары с подозрительно малым числом отзывов) сравниваются замером на живых нишах.
3. **Вес собранного и где оно хранится** (FR-019, SC-008). Предыдущая работа уже упиралась в предел хранения
   анализа. Нужны числа: вес отзыва, вес самой большой ниши, запас до предела, и решение — что хранится
   в анализе, что рядом, что не хранится вовсе.
4. **Что попадает в публичную ссылку и выгруженный файл** (FR-020). Умолчание спецификации — не попадает;
   план обязан это подтвердить и закрыть тестом.
5. **Проверка предположения о двойной оплате** при двух порядках сортировки (раздел Assumptions).

**Денежная оговорка, которую нельзя потерять при планировании**: это первая операция приложения,
где повтор стоит живых денег на внешнем счёте, а не кредитов внутреннего сервиса. Правило «одна операция
одного анализа выполняется один раз» обязано распространиться на неё с первого дня.
