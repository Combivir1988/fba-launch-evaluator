// СТОРОЖ ПРОВОДКИ КНОПОК. Живой случай 2026-12-07: владелец нажимал «↓ Ландшафт в DOCX»,
// и не происходило НИЧЕГО — ни файла, ни ошибки, ни следа в консоли.
//
// Причина: разметка ставила data-action="patents-docx", обработчик downloadPatentsDocx()
// существовал и был правильный, а слушатель кликов собирал только [data-action^="config-"],
// [data-action^="tz-"], [data-action="price-apply"], [data-action="ai"], [data-action="patents"]
// и [data-action="settings"]. Строка "patents-docx" не подходит ни под один из них: точный
// селектор [data-action="patents"] её не ловит, префиксов у неё нет. Кнопка была мёртвой
// ПО ПОСТРОЕНИЮ, а не иногда.
//
// Это ТОТ ЖЕ класс ошибки, что в spec 025 и spec 029: два источника правды (разметка и то,
// что её оживляет), правка в одном и забытый второй — и тишина вместо падения. Проверка в
// jsdom здесь бесполезна: разметка верна, обработчик верен, нет только дорожки между ними.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");

test("КАЖДАЯ кнопка разметки достижима слушателем кликов", () => {
  const markup = read("../public/js/render.js");
  // У слушателя селекторы лежат в строках с экранированными кавычками — снимаем экранирование.
  const wiring = read("../public/js/app.js").split(String.fromCharCode(92) + '"').join('"');

  const actions = [...new Set([...markup.matchAll(/data-action="([a-z0-9-]+)"/g)].map((m) => m[1]))].sort();
  assert.ok(actions.length > 10, "разметка перестала давать кнопки — сторож ослеп: " + actions.length);

  const exact = new Set([...wiring.matchAll(/\[data-action="([a-z0-9-]+)"\]/g)].map((m) => m[1]));
  const prefixes = [...wiring.matchAll(/\[data-action\^="([a-z0-9-]+)"\]/g)].map((m) => m[1]);
  const dead = actions.filter((a) => !exact.has(a) && !prefixes.some((p) => a.startsWith(p)));

  assert.deepEqual(dead, [],
    "кнопки есть на экране, а нажатие никуда не ведёт (ни файла, ни ошибки, ни следа): " + dead.join(", "));
});

test("патентный ландшафт скачивается ТЕМ ЖЕ способом, что и ТЗ", () => {
  // Своя копия создавала ссылку, НЕ добавляла её в документ и гасила сразу после click() —
  // браузер вправе не успеть. Общий download() добавляет в документ и гасит через полсекунды.
  const app = read("../public/js/app.js");
  const lines = app.split(/\r?\n/);
  const from = lines.findIndex((l) => l.includes("async function downloadPatentsDocx"));
  assert.ok(from >= 0, "обработчик пропал");
  let to = lines.length;
  for (let i = from + 1; i < lines.length; i++) if (lines[i].trimEnd() === "}") { to = i; break; }
  const body = lines.slice(from, to).join(String.fromCharCode(10));
  assert.match(body, /download\(name, await r\.blob\(\)\)/, "скачивание обязано идти общим путём");
  assert.ok(!/revokeObjectURL/.test(body), "собственного способа скачивания здесь быть не должно");
});
