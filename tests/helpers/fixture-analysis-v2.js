// Документ анализа на файле НОВОГО формата Amazon (spec 032). Образец — настоящий файл ниши «bubble mat».
import { randomUUID } from "node:crypto";
import { parsePoeV2 } from "../../shared/parse-poe-v2.js";
import { parseXray } from "../../shared/parse-xray.js";
import { parseCerebro } from "../../shared/parse-cerebro.js";
import { newAnalysis } from "../../shared/analysis.js";
import { compute } from "../../shared/compute.js";
import { readCsv, readJson, XRAY, CEREBRO } from "../helpers.js";

export const POE2 = "POE2_bubble_mat_2026-12-23.json";
export const rawV2 = () => readJson(POE2);

/** Сырой файл с правкой: fn получает копию и меняет её на месте. */
export function rawV2With(fn) { const o = rawV2(); fn(o, o.data.purchaseIntentOps); return o; }

/**
 * @param {{ raw?: object, withHelium?: boolean, inputs?: object }} o
 *   withHelium — добавить выгрузки Xray и Cerebro (чужой ниши: для проверки, что расчёт идёт, а не что числа осмысленны).
 */
export function fixtureAnalysisV2({ raw = null, withHelium = false, inputs = {} } = {}) {
  const a = newAnalysis({ id: randomUUID(), niche: "bubble mat", coreKeyword: "bubble mat" });
  a.aggregates = { poe: parsePoeV2(raw || rawV2()) };
  a.sources = { xray: null, cerebro: null, poe: { fileName: POE2 }, sqp: null };
  if (withHelium) {
    const xray = parseXray(readCsv(XRAY));
    a.aggregates.xray = xray; a.aggregates.cerebro = parseCerebro(readCsv(CEREBRO), { coreKeyword: "bike tube", brands: xray.asins.map((x) => x.brand) });
    a.sources.xray = { fileName: XRAY }; a.sources.cerebro = { fileName: CEREBRO };
  }
  Object.assign(a.inputs, { price: 24.99, cogs: 4.37, shippingPerUnit: 1.13, fbaFee: 5.41, cpc: 1.27, budget: 18750 }, inputs);
  a.results = compute(a);
  return a;
}
