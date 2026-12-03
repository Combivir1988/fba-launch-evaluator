/**
 * spec 030, правка владельца 2026-12-03: «в таблиці натискаєш на признак і кидає на розгорнуті
 * відгуки з цим недоліком».
 *
 * ЧЕСТНАЯ ГРАНИЦА, КОТОРУЮ НАДО ЗНАТЬ ДО ЧТЕНИЯ КОДА.
 * Источник НЕ присылает связи «признак → отзывы». Он присылает признак и числа по нему
 * («Size(48) +9 −39»), посчитанные по ВСЕМ отзывам товара с текстом — в живом замере по 433,
 * тогда как оплачено и лежит у нас тридцать. Значит показать «те самые 39 отзывов» физически
 * нельзя: их у нас нет и купить их по одному невозможно.
 *
 * Что можно сделать честно — ПОИСК ПО СЛОВАМ В СОБРАННЫХ ОТЗЫВАХ. Это НАША выборка, а не
 * разметка источника, и экран обязан говорить это прямо. Выдать результат поиска за «отзывы,
 * из которых посчитан признак» значило бы подменить одно другим незаметно для читателя:
 * числа совпадать не будут никогда, и человек решит, что сломан счёт.
 *
 * ПОЧЕМУ СЛОВАРЬ ЛЕЖИТ ЗДЕСЬ, А НЕ В `shared/` (то же решение D7, что и у перевода названий):
 * признак версии методики — это sha256 по содержимому всех файлов `shared/*.js`. Добавление
 * одного синонима через год сделало бы устаревшими все сохранённые итоги статистики и стоило
 * бы фонового пересчёта. На числа расчёта поиск по словам не влияет вовсе.
 *
 * ПОЧЕМУ ПОИСК ИДЁТ НА СЕРВЕРЕ. Тексты отзывов не покидают сервер иначе как по явному нажатию
 * (ворота SC-011). Отдай мы их браузеру ради фильтрации — правило было бы нарушено ровно тем
 * способом, против которого оно написано.
 */

/**
 * СЛОВА, ПО КОТОРЫМ ИЩЕМ. Отзывы английские, названия признаков тоже — поэтому основой служит
 * САМО НАЗВАНИЕ признака, разобранное на слова. Это не догадка о будущем: незнакомый признак,
 * который источник пришлёт завтра, ищется своими же словами и работает без правки кода.
 *
 * Таблица ниже — только те случаи, где название и слово покупателя РАСХОДЯТСЯ: никто не пишет
 * «value for money», пишут «price» и «worth it»; никто не пишет «odorless», пишут «smell».
 * Проверено по живым названиям сбора 2026-12-03.
 */
const EXTRA = {
  "Value for money": ["price", "cheap", "expensive", "worth", "money", "cost"],
  "Scratch-resistant": ["scratch", "scratches", "scratched"],
  "Ease of use": ["easy", "easier", "difficult", "hard to", "install", "simple"],
  "Odorless": ["smell", "odor", "odour", "stink"],
  "Scent": ["smell", "odor", "odour", "fragrance", "perfume"],
  "Drainage cleaning": ["clean", "cleaning", "clog", "clogged", "drain"],
  "Drainage": ["drain", "drainage", "water", "clog"],
  "Leakage": ["leak", "leaks", "leaking", "leaked", "drip"],
  "Sturdiness": ["sturdy", "flimsy", "break", "broke", "bend"],
  "Durability": ["durable", "last", "lasted", "broke", "wear"],
  "Suitability": ["fit", "fits", "work with", "suitable"],
  "Compatibility": ["fit", "fits", "compatible", "work with"],
  "Effectiveness": ["work", "works", "worked", "effective", "useless"],
  "Appearance": ["look", "looks", "color", "colour", "ugly"],
  "Thickness": ["thick", "thin", "thickness"],
  "Quality": ["quality", "cheap", "flimsy", "well made"],
  "Material": ["material", "plastic", "metal", "rubber", "fabric"],
  "Size": ["size", "small", "smaller", "big", "bigger", "large", "tiny", "fit"],
  "Versatility": ["versatile", "multiple", "various"],
  "Reliability": ["reliable", "fail", "failed", "stopped"],
};

/** Слова признака: собственное название плюс то, чем это называют покупатели. */
export function aspectWords(nameRaw) {
  const name = String(nameRaw || "").trim();
  if (!name) return [];
  const own = name.toLowerCase().split(/[^a-z0-9]+/i).filter((w) => w.length >= 3 && w !== "for" && w !== "and");
  return [...new Set([...own, ...(EXTRA[name] || [])])];
}

/** Попало ли слово в текст. Граница слова обязательна: без неё «fit» находится в «benefit»,
 *  и подборка «отзывы про размер» тихо набирается отзывами ни о чём — та же ошибка, что
 *  бренд `MET` внутри `helmet` в spec 023. */
function hit(text, word) {
  const w = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return new RegExp(`(^|[^a-z0-9])${w}(s|es|ed|ing)?([^a-z0-9]|$)`, "i").test(text);
}

/**
 * Отзывы, в которых об этом признаке речь. Порядок — от самой низкой оценки: искали «что
 * сломано», значит первыми обязаны идти жалобы.
 */
export function matchAspect(rows, nameRaw, { limit = 40 } = {}) {
  const words = aspectWords(nameRaw);
  if (!words.length) return { words, matched: [], scanned: (rows || []).length };
  const matched = [];
  for (const r of rows || []) {
    const text = `${r.title || ""} ${r.body || ""}`;
    if (!text.trim()) continue;
    if (words.some((w) => hit(text, w))) matched.push(r);
  }
  matched.sort((a, b) => (a.rating ?? 9) - (b.rating ?? 9));
  return { words, matched: matched.slice(0, limit), total: matched.length, scanned: (rows || []).length };
}
