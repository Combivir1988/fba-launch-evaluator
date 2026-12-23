// Общая точка входа для файла ниши Amazon (spec 032): опознаёт формат и зовёт нужный разборщик.
// Прежний разборщик parse-poe.js при этом НЕ меняется — файлы прежнего формата разбираются как раньше.
import { isPoeJson, parsePoe } from "./parse-poe.js";
import { isPoeV2Json, parsePoeV2 } from "./parse-poe-v2.js";

/** Это файл ниши Amazon — прежнего или нового формата. Решает содержимое, а не пометка версии в meta. */
export const isAnyPoeJson = (obj) => isPoeV2Json(obj) || isPoeJson(obj);

export function parseAnyPoe(obj) {
  if (isPoeV2Json(obj)) return parsePoeV2(obj);
  return parsePoe(obj);
}
