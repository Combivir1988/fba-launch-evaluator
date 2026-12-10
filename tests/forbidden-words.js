// Перечень того, что обычный пользователь видеть не должен, и правило, по которому
// сторож отличает ТЕКСТ ДЛЯ ЧЕЛОВЕКА от ИМЕНИ В КОДЕ (spec 031, FR-001, FR-028, FR-029).
//
// ПОЧЕМУ ЭТОТ ФАЙЛ ЛЕЖИТ В tests/, А НЕ В shared/ (D3):
// любой файл в shared/ входит в признак версии методики (server/stats.js), поэтому дописывание
// ОДНОГО слова через год делало бы устаревшими ВСЕ сохранённые итоги статистики и стоило бы
// фонового пересчёта. Перечень к расчётам отношения не имеет — ему там не место.
// Тот же довод уже применён в spec 030 (D7, словарь названий признаков).
//
// ПОЧЕМУ ОТСЕВ ИМЁН СДЕЛАН ПРАВИЛОМ, А НЕ СПИСКОМ ИСКЛЮЧЕНИЙ (D4):
// список исключений протухает молча — через год появится cfg.apifyToken, его в списке не будет,
// и сторож начнёт падать на собственном коде. Правило же описывает ПРИЗНАК имени, а не его написание.

/** Корни, по которым ищем. Регистр не важен: сравнение идёт по нижнему. */
export const FORBIDDEN = [
  // внешние сервисы
  "scrapfly", "apify", "openrouter",
  // провайдеры ИИ и их площадки
  "aistudio", "ai studio", "nvidia", "deepseek", "mistral",
  // семейства и названия моделей
  "nemotron", "qwen", "glm", "gemma", "gemini", "gpt-", "sonnet", "opus",
  // технический признак уровня модели
  ":free",
];
// Слово «mock» запрещённым НЕ считается: это режим работы без сервера, а не название сервиса.
// «Google Patents» тоже не запрещён и запрещён быть не может — это ИСТОЧНИК ФАКТОВ патентного
// скана, и читатель отчёта обязан знать, откуда взяты патенты. Поэтому в перечне нет корня
// «google» самого по себе: он снёс бы источник вместе с провайдером.

/** Максимальный «словесный пробег» вокруг совпадения: буквы, цифры, подчёркивание. */
function runAround(text, i, len) {
  let a = i, b = i + len;
  while (a > 0 && /[A-Za-z0-9_]/.test(text[a - 1])) a -= 1;
  while (b < text.length && /[A-Za-z0-9_]/.test(text[b])) b += 1;
  return { run: text.slice(a, b), start: a };
}

/** Правило, а не перечень: совпадение — ИМЯ В КОДЕ, если
 *  (а) пробег написан ПРОПИСНЫМИ_С_ПОДЧЁРКИВАНИЯМИ (переменная окружения), либо
 *  (б) перед пробегом стоит точка, а перед точкой — конец идентификатора (обращение к полю: cfg.scrapflyKey).
 *  Второе условие НЕ срабатывает на «openrouter.ai/settings/credits»: там точка ПОСЛЕ слова, а не перед. */
export function isCodeName(text, i, len) {
  const { run, start } = runAround(text, i, len);
  if (/^[A-Z0-9_]+$/.test(run) && /_/.test(run)) return true;
  if (start > 1 && text[start - 1] === "." && /[A-Za-z0-9_$)\]]/.test(text[start - 2])) return true;
  return false;
}

/** Все совпадения в тексте, кроме имён в коде. */
export function scanText(text, where = "") {
  const out = [];
  const low = String(text).toLowerCase();
  for (const w of FORBIDDEN) {
    let i = low.indexOf(w);
    while (i !== -1) {
      if (!isCodeName(text, i, w.length)) out.push({ word: w, where, excerpt: String(text).slice(Math.max(0, i - 40), i + w.length + 40).replace(/\s+/g, " ") });
      i = low.indexOf(w, i + w.length);
    }
  }
  return out;
}

/** Строковые литералы файла JS: '…', "…" и текстовые куски шаблонов `…` (подстановки ${…} пропускаются — это КОД).
 *  Читаем именно литералы, а не исходник целиком: в исходнике законно живут имена переменных,
 *  и сторож, читающий файл целиком, падал бы на собственном коде (D4).
 *
 *  РАЗБОР ПОСИМВОЛЬНЫЙ, А НЕ РЕГУЛЯРКОЙ, И ЭТО НЕ ПЕДАНТИЗМ. Первая версия искала литералы одним
 *  выражением и находила в render.js ТРИ упоминания сервиса из семи: шаблоны в этом файле вложены
 *  друг в друга, и регулярка, дойдя до первой обратной кавычки, глотала целые куски файла вместе
 *  со строками, которые обязана была проверить. Сторож при этом выглядел работающим. */
export function literalsOf(src) {
  const out = [];
  const s = String(src);
  let i = 0, prev = "";                      // prev — последний значащий символ, по нему отличаем деление от регулярки
  const push = (t) => { if (t) out.push(t); };

  const readString = (q) => {                // '…' или "…"
    let t = "";
    i += 1;
    while (i < s.length) {
      const c = s[i];
      if (c === "\\") { t += s[i + 1] || ""; i += 2; continue; }
      if (c === q) { i += 1; break; }
      if (c === "\n") break;                 // незакрытая строка — не наше дело, выходим
      t += c; i += 1;
    }
    push(t);
  };

  const readTemplate = () => {               // `…${код}…` — берём только текстовые куски
    let t = "";
    i += 1;
    while (i < s.length) {
      const c = s[i];
      if (c === "\\") { t += s[i + 1] || ""; i += 2; continue; }
      if (c === "`") { i += 1; break; }
      if (c === "$" && s[i + 1] === "{") {    // пропускаем подстановку целиком, считая скобки
        push(t); t = "";
        i += 2;
        let depth = 1;
        while (i < s.length && depth > 0) {
          const d = s[i];
          if (d === "'" || d === '"') { readString(d); continue; }
          if (d === "`") { readTemplate(); continue; }   // шаблон внутри подстановки — тоже текст
          if (d === "{") depth += 1;
          else if (d === "}") depth -= 1;
          i += 1;
        }
        continue;
      }
      t += c; i += 1;
    }
    push(t);
  };

  while (i < s.length) {
    const c = s[i];
    if (c === "/" && s[i + 1] === "/") { while (i < s.length && s[i] !== "\n") i += 1; continue; }
    if (c === "/" && s[i + 1] === "*") { i += 2; while (i < s.length && !(s[i] === "*" && s[i + 1] === "/")) i += 1; i += 2; continue; }
    if (c === "/" && /[(,=:[!&|?{};+\-*%^~]/.test(prev)) {        // литерал регулярного выражения
      i += 1;
      let cls = false;
      while (i < s.length) {
        const d = s[i];
        if (d === "\\") { i += 2; continue; }
        if (d === "[") cls = true; else if (d === "]") cls = false;
        else if (d === "/" && !cls) { i += 1; break; }
        else if (d === "\n") break;
        i += 1;
      }
      prev = "/";
      continue;
    }
    if (c === "'" || c === '"') { readString(c); prev = c; continue; }
    if (c === "`") { readTemplate(); prev = "`"; continue; }
    if (!/\s/.test(c)) prev = c;
    i += 1;
  }
  return out;
}

/** Видимая часть HTML: без <script> и <style>. Значения атрибутов ОСТАЮТСЯ — title показывается человеку. */
export function visibleTextOf(html) {
  return String(html).replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ");
}
