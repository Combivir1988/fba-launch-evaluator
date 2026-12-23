// spec 032 — СТОРОЖ (ворота SC-003a): годовые поля прежнего формата Amazon не читаются в расчёте напрямую.
//
// Новый формат (Purchase Intent) годовых полей не имеет. Место, которое читает `a.clickShareT360` напрямую,
// на новом файле молча получит пустоту — и расчёт выдаст «конкурентов нет» вместо ошибки. Поэтому все
// читатели идут через shared/poe-view.js, а этот тест читает исходники и падает на прямом чтении.
// Приём тот же, что у tips.test.js, stats-guard.test.js и stage-visibility.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const DIR = new URL("../shared/", import.meta.url);
// Кому разрешено знать имена полей: два разборщика, два модуля объединения ниш (они собирают объект
// той же формы — в том числе пустой блок готовых показателей у нового формата) и сам слой доступа.
const ALLOWED = new Set(["parse-poe.js", "parse-poe-v2.js", "merge-poe.js", "merge-poe-v2.js", "poe-view.js"]);
const FORBIDDEN = /\b(clickShareT360|clickCountT360|svT360|convT360|growthT360Yoy|searchVolumeT360|searchVolumeGrowthT360|searchVolumeGrowthT90|returnRateT360|minUnitsT360|maxUnitsT360|launchPotential)\b/;

/** Исходник без комментариев: слово в пояснении — не чтение поля (урок spec 021: сторож совпал с закомментированной строкой). */
export function stripComments(src) {
  let out = "", i = 0, q = null;
  while (i < src.length) {
    const c = src[i], d = src[i + 1];
    if (q) { out += c; if (c === "\\") { out += d ?? ""; i += 2; continue; } if (c === q) q = null; i++; continue; }
    if (c === '"' || c === "'" || c === "`") { q = c; out += c; i++; continue; }
    if (c === "/" && d === "/") { while (i < src.length && src[i] !== "\n") i++; continue; }
    if (c === "/" && d === "*") { i += 2; while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i++; i += 2; continue; }
    out += c; i++;
  }
  return out;
}

export function directReads() {
  const hits = [];
  for (const f of readdirSync(DIR).filter((x) => x.endsWith(".js") && !ALLOWED.has(x))) {
    const lines = stripComments(readFileSync(new URL(f, DIR), "utf8")).split("\n");
    lines.forEach((line, i) => { const m = FORBIDDEN.exec(line); if (m) hits.push(`${f}:${i + 1} ${m[1]}`); });
  }
  return hits;
}

test("сторож сам работает: комментарий не считается чтением, код — считается", () => {
  assert.equal(FORBIDDEN.test(stripComments("// a.clickShareT360 — пояснение\nconst x = 1; /* svT360 */")), false);
  assert.equal(FORBIDDEN.test(stripComments("const s = a.clickShareT360 ?? 0;")), true);
});

test("СТОРОЖ SC-003a: годовые поля ниши не читаются вне разборщиков, объединения и слоя доступа", () => {
  const hits = directReads();
  assert.deepEqual(hits, [], "прямое чтение годового поля — на новом формате Amazon оно молча даст пустоту:\n  " + hits.join("\n  "));
});
