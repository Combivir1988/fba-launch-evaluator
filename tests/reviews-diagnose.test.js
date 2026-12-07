// spec 029/030 — РАЗБОР ЖУРНАЛА ИСТОЧНИКА. Живой случай 2026-12-07, анализ владельца «Bike Lock».
//
// Два прогона подряд с разницей в две минуты: оба SUCCEEDED, оба — ноль отзывов по шести
// карточкам, за оба взята стартовая плата. Приложение могло сказать только «похоже на защиту
// Amazon» — догадку, по которой и было сделано второе нажатие.
//
// ASIN в образце ВЫМЫШЛЕННЫЕ: репозиторий публичный.
import test from "node:test";
import assert from "node:assert/strict";
import { diagnoseRunLog, failureText } from "../server/reviews-diagnose.js";

/** Форма — ровно та, что отдаёт источник (строки сокращены, порядок сохранён). */
const LOG = [
  "2026-12-07T09:57:31.383Z [apify] INFO  Hello from the Actor!",
  "2026-12-07T09:57:40.398Z [apify] INFO  Amazon shows no AI review summary to this account, trying another cookie.",
  "2026-12-07T09:57:43.653Z [apify] ERROR Failed to retrieve the AI summary after retries.",
  "2026-12-07T09:57:45.834Z [apify] INFO  Amazon showed a 'continue shopping' check, passing it automatically.",
  "2026-12-07T09:57:46.946Z [apify] INFO  ASIN: B0TEST00A1, this product does not exist, skipping.",
  "2026-12-07T09:58:23.434Z [apify] ERROR Too many failures on the same page, stop this filter link. Last error: Risk control page detected (redirected to login/captcha page: https://www.amazon.com/ap/signin), filterUrl: https://www.amazon.com/product-reviews/B0TEST00B2?sortBy=helpful&pageNumber=1",
  "2026-12-07T09:59:31.028Z [apify] ERROR Too many failures on the same page, stop this filter link. Last error: Risk control page detected (redirected to checkpoint page (human verification)), filterUrl: https://www.amazon.com/product-reviews/B0TEST00C3?sortBy=helpful&pageNumber=1",
].join("\n");

test("защита Amazon НАЗВАНА и посчитана по карточкам", () => {
  const d = diagnoseRunLog(LOG);
  assert.equal(d.riskMarkers, 2, "каждая запись о риск-контроле обязана быть посчитана");
  assert.deepEqual(d.blocked.sort(), ["B0TEST00B2", "B0TEST00C3"],
    "опознаватели закрытых карточек берутся из самой ссылки, по которой источника не пустили");
  assert.equal(d.summaryFailed, true, "неудача со сводкой мнений — отдельный факт, он объясняет пустые признаки");
});

test("«ТОВАРА НЕ СУЩЕСТВУЕТ» ПРИ ВКЛЮЧЁННОЙ ЗАЩИТЕ НЕ ПЕРЕСКАЗЫВАЕТСЯ КАК ФАКТ", () => {
  // ЗАМЕР 2026-12-07, независимый источник (Keepa): источник сказал «не существует» про ТРИ
  // товара из шести, и все шесть оказались живы, продаются и обновлялись в тот же день — один
  // из них 54-й в своей подкатегории. Пересказать эти слова значило бы посоветовать выкинуть
  // из ниши живого конкурента.
  const d = diagnoseRunLog(LOG);
  assert.deepEqual(d.notFound, [], "при защите в журнале «товара нет» фактом не считается");
  assert.deepEqual(d.unreadable, ["B0TEST00A1"], "такая карточка называется непрочитанной, а не несуществующей");
  const t = failureText(d, 6);
  assert.ok(!/не нашёл|не существует|сняли с продажи/i.test(t), "в тексте для человека не должно быть чужой выдумки: " + t);
  assert.match(t, /Amazon не пустил/, "причина обязана быть названа");
  assert.match(t, /3 карточек из 6|3 из 6/, "число закрытых карточек обязано быть в тексте: " + t);
  assert.match(t, /позже/, "повтор прямо сейчас упрётся в то же самое, и об этом надо сказать");
});

test("защиты нет — «товара нет» остаётся фактом и называется", () => {
  const log = "2026-12-07T09:57:46.946Z [apify] INFO  ASIN: B0TEST00D4, this product does not exist, skipping.";
  const d = diagnoseRunLog(log);
  assert.equal(d.riskMarkers, 0);
  assert.deepEqual(d.notFound, ["B0TEST00D4"]);
  assert.match(failureText(d, 2), /не нашёл/);
});

test("журнала нет вовсе — говорим это, а не выдумываем причину", () => {
  const t = failureText(diagnoseRunLog(""), 4);
  assert.match(t, /не объяснил почему/);
  assert.ok(!/Amazon не пустил/.test(t), "без доказательства защиту называть нельзя");
});

test("ПРОВОДКА: сбор берёт причину из журнала, а строки прогона — ту же самую", async () => {
  // Урок spec 029, стоивший $1.31: ядро исправно, проводки нет, и ни один тест этого не видит.
  const { collect } = await import("../server/reviews.js");
  const marks = [];
  const closed = [];
  const store = {
    fresh: async () => new Map(),
    openFetch: async () => "f1",
    markItem: async (id, asin, state, extra) => marks.push({ asin, state, reason: extra?.reason }),
    closeFetch: async (id, x) => closed.push(x),
    saveReviews: async () => 0,
    saveSummary: async () => null,
  };
  const out = await collect({
    asins: [
      { asin: "B0TEST00B2", reviews: 100, asinRevenue: 9000, rating: 4.2 },
      { asin: "B0TEST00A1", reviews: 100, asinRevenue: 8000, rating: 4.1 },
    ],
    selected: ["B0TEST00B2", "B0TEST00A1"],
    ratings: [1, 2, 3, 4, 5], cap: 30, market: "US", confirmed: true, store,
    fetcher: async () => ({ rows: [], log: LOG, status: "SUCCEEDED", actualUsd: 0.03, runRef: "r" }),
  });
  assert.equal(out.nothingReturned, true);
  assert.match(String(out.failReason), /Amazon не пустил/,
    "причина прогона обязана прийти из журнала, а не из догадки");
  assert.ok(out.blockedCards > 0, "число закрытых карточек обязано доехать наружу");
  const b2 = marks.find((m) => m.asin === "B0TEST00B2");
  assert.match(String(b2?.reason), /не пустил/, "у закрытой карточки своя причина, а не «источник не вернул отзывов»");
  const a1 = marks.find((m) => m.asin === "B0TEST00A1");
  assert.ok(!/не нашёл|не существует/i.test(String(a1?.reason)),
    "карточка, которую источник объявил несуществующей при включённой защите, не имеет права быть так записана: " + a1?.reason);
  assert.match(String(closed[0]?.failReason), /Amazon не пустил/);
  assert.equal(closed[0]?.status, "failed");
});

test("СТОРОЖ ПРОВОДКИ: живой сборщик действительно читает журнал прогона", async () => {
  // Урок spec 029, стоивший $1.31: все тесты звали ядро напрямую и подсовывали свой
  // источник, поэтому дыра в проводке жила незамеченной. Здесь читается ИСХОДНИК того
  // сборщика, который работает на проде, а не подставной.
  const fs = await import("node:fs");
  const url = await import("node:url");
  const src = fs.readFileSync(url.fileURLToPath(new URL("../server/reviews.js", import.meta.url)), "utf8");
  const lines = src.split(/\r?\n/);
  const from = lines.findIndex((l) => l.startsWith("export function makeFetcher"));
  assert.ok(from >= 0, "makeFetcher пропал");
  let to = lines.length;
  for (let i = from + 1; i < lines.length; i++) if (lines[i].trimEnd() === "}") { to = i; break; }
  const body = lines.slice(from, to).join(String.fromCharCode(10));
  assert.match(body, /actor-runs\/\$\{started\.id\}\/log/,
    "журнал прогона обязан читаться из самого источника, иначе причина отказа останется у него");
  assert.match(body, /\blog,/, "прочитанный журнал обязан возвращаться наружу");
});
