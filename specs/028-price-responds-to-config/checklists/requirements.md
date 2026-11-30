# Specification Quality Checklist: Цена конфигурации отвечает на вопрос, который ей задали

**Purpose**: Validate specification completeness and quality before proceeding to planning
**Created**: 2026-11-30
**Feature**: [spec.md](../spec.md)

## Content Quality

- [x] No implementation details (languages, frameworks, APIs)
- [x] Focused on user value and business needs
- [x] Written for non-technical stakeholders
- [x] All mandatory sections completed

Примечание: раздел «Контекст» приводит числа замера и описывает устройство отбора словами — это принятая в проекте форма (спеки 019–027): разбор дефекта обязан быть проверяемым. Требования (FR) и условия приёмки (SC) при этом без реализации; имена файлов и строк в них не упоминаются.

## Requirement Completeness

- [x] No [NEEDS CLARIFICATION] markers remain
- [x] Requirements are testable and unambiguous
- [x] Success criteria are measurable
- [x] Success criteria are technology-agnostic
- [x] All acceptance scenarios are defined
- [x] Edge cases are identified
- [x] Scope is clearly bounded
- [x] Dependencies and assumptions identified

## Feature Readiness

- [x] All functional requirements have clear acceptance criteria
- [x] User scenarios cover primary flows
- [x] Feature meets measurable outcomes defined in Success Criteria
- [x] No implementation details leak into Requirements / Success Criteria

## Notes

Спецификация НАМЕРЕННО не называет числовых порогов решения и не выбирает лекарство. Четыре вещи обязан установить замером этап планирования, и ни одна из них не должна быть угадана:

1. **Почему взвешенная медиана не двигается при меняющемся наборе.** Две гипотезы уже проверены по неверному знаменателю (вся таблица вместо группы аналогов) и не подтвердились. Мерить по группе аналогов: концентрацию выручки внутри группы, число разных цен внутри группы, поведение простой медианы на тех же наборах.
2. **Сколько полей должно участвовать в отборе** и что считать «человек этого не выбирал». Сегодня участвуют все (медиана 14, максимум 21), и при 19 полях отбор невыполним.
3. **Цена каждого варианта подачи** для случая «аналогов нет»: убрать число — вернуть тупик, ради выхода из которого ветку и писали; оставить как есть — человек крутит списки вхолостую.
4. **Сдвигает ли работа вердикты** и у скольких анализов. Блок кормит экономику через кнопку «Подставить в экономику».

Отдельно: если замер покажет, что виновата весовая схема, это прямое противоречие измеренному решению spec 024, и разрешать его надо числами, а не переголосованием.
