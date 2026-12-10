// spec 031 · T028 — СКАЧАННЫЙ ФАЙЛ ПРОВЕРЯЕТСЯ СОДЕРЖИМЫМ, А НЕ ОБЕЩАНИЕМ.
//
// Автономный HTML кладёт в файл ВЕСЬ документ анализа и уходит из приложения насовсем: владелец его
// скачивает и может отдать кому угодно. Путь у него СВОЙ, отдельный от публичной ссылки, поэтому
// «ссылка чистая» ничего про него не доказывает.
//
// Модуль браузерный: он тянет CSS, Chart.js и рендерер через fetch по абсолютным путям. Подменяем
// только их — сам код сборки файла остаётся настоящим, иначе проверялась бы подделка.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { scanText, visibleTextOf } from "./forbidden-words.js";
import { vendorAnalysis, VENDOR } from "./vendor-hidden-user.test.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("T028: в скачанном HTML нет ни названия модели, ни поставщика — ни в видимом тексте, ни в данных", async () => {
  const assets = {
    "/css/app.css": read("../public/css/app.css"),
    "/vendor/chart.umd.js": "// заглушка: содержимое библиотеки к задаче не относится",
    "/js/render.js": read("../public/js/render.js"),
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u) => {
    const key = String(u);
    if (!(key in assets)) throw new Error("неожиданный запрос из сборки файла: " + key);
    return new Response(assets[key], { status: 200 });
  };
  // Браузер отдаёт общие модули по абсолютным путям («/shared/…»), а node ищет их от корня диска.
  // Поэтому в КОПИИ файла переписываются ТОЛЬКО адреса импортов: сам код сборки остаётся настоящим,
  // иначе тест проверял бы подделку. Копия кладётся рядом и удаляется после прогона.
  const tmp = new URL("./.tmp-export-031.mjs", import.meta.url);
  writeFileSync(tmp, read("../public/js/export.js").replace(/from "\/shared\//g, 'from "../shared/'));
  try {
    const { buildStandaloneHtml } = await import(tmp.href + "?v=" + Date.now());
    const a = vendorAnalysis();
    const html = await buildStandaloneHtml(a, {});

    assert.ok(!html.includes(VENDOR.model), "название модели вердикта уехало в скачанный файл");
    assert.ok(!html.includes(VENDOR.patentModel), "название модели патентного скана уехало в скачанный файл");
    assert.ok(!html.includes(VENDOR.provider), "название поставщика уехало в скачанный файл");
    // Видимый текст проверяется отдельно: в файле лежит и рендерер, где законно живут имена переменных.
    assert.equal(scanText(visibleTextOf(html)).length, 0,
      "в видимом тексте файла есть запрещённые слова: " + JSON.stringify(scanText(visibleTextOf(html)).slice(0, 3)));

    // И ГЛАВНОЕ: живой документ при этом НЕ ИСПОРЧЕН. Чистка «на месте» стёрла бы ai.model в открытом
    // анализе, а следующее сохранение унесло бы пустое поле В БАЗУ — навсегда.
    assert.equal(a.ai.model, VENDOR.model, "сборка файла испортила живой анализ: следующее сохранение потеряло бы модель");
    assert.equal(a.patents.model, VENDOR.patentModel, "сборка файла испортила патентный блок живого анализа");
    assert.equal(a.config?.schema?.model, VENDOR.model, "сборка файла испортила схему полей живого анализа");
  } finally {
    globalThis.fetch = realFetch;
    rmSync(tmp, { force: true });
  }
});
