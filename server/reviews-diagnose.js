// spec 029/030: РАЗБОР ЖУРНАЛА ПЛАТНОГО ИСТОЧНИКА. Чистая функция — ни сети, ни базы.
//
// ЗАЧЕМ. Источник отдаёт успех (SUCCEEDED) и ноль записей, а ПРИЧИНА остаётся только в его
// журнале. Приложение до этой правки могло сказать лишь «похоже на защиту Amazon» — догадка,
// по которой человек нажимает «Собрать» ещё раз и платит стартовые $0.03 за второй такой же
// отказ. Ровно это и случилось 2026-12-07: два прогона подряд с разницей в две минуты.
//
// ГЛАВНОЕ ПРАВИЛО ЗДЕСЬ ДОБЫТО ЗАМЕРОМ, А НЕ ПРИДУМАНО.
// Источник пишет про часть ASIN «this product does not exist, skipping». 2026-12-07 он сказал
// это про три товара из шести, и независимая проверка по Keepa показала, что ВСЕ ШЕСТЬ живы,
// продаются и обновлялись в тот же день (один из них — 54-й в своей подкатегории). То есть
// «товара не существует» у этого источника означает не отсутствие товара, а страницу, которую
// ему не дали прочитать: в журнале прямо перед каждой такой строкой стоит проверка «continue
// shopping». Поэтому: ЕСЛИ В ЖУРНАЛЕ ЕСТЬ ХОТЬ ОДИН ПРИЗНАК ЗАЩИТЫ — слова «товара нет»
// не передаются человеку как факт. Пересказать их значило бы советовать выкинуть из ниши
// живого конкурента.
const RISK = /Risk control page detected|redirected to (?:login|captcha|checkpoint)/i;
const FILTER_ASIN = /product-reviews\/([A-Z0-9]{10})/g;
const NOT_FOUND = /ASIN:\s*([A-Z0-9]{10}),\s*this product does not exist/g;
const SUMMARY_FAIL = /Failed to retrieve the AI summary/i;

/** @returns {{riskMarkers:number, blocked:string[], unreadable:string[], notFound:string[], summaryFailed:boolean}} */
export function diagnoseRunLog(text) {
  const src = String(text || "");
  const lines = src.split(/\r?\n/);
  const blocked = new Set();
  let riskMarkers = 0;
  for (const l of lines) {
    if (!RISK.test(l)) continue;
    riskMarkers++;
    for (const m of l.matchAll(FILTER_ASIN)) blocked.add(m[1]);
  }
  const claimedMissing = [...src.matchAll(NOT_FOUND)].map((m) => m[1]);
  const seen = new Set();
  const missing = claimedMissing.filter((a) => (seen.has(a) ? false : seen.add(a)));
  return {
    riskMarkers,
    blocked: [...blocked],
    // Защита в журнале есть → «товара нет» непроверяемо, и мы называем это «не удалось прочитать».
    unreadable: riskMarkers > 0 ? missing : [],
    notFound: riskMarkers > 0 ? [] : missing,
    summaryFailed: SUMMARY_FAIL.test(src),
  };
}

/**
 * Человеческая причина отказа. Называет ЧИСЛО карточек, а не настроение, и прямо говорит,
 * что повтор прямо сейчас стоит денег и упрётся в то же самое.
 */
export function failureText(d, cards) {
  const n = cards || 0;
  if (!d || (!d.riskMarkers && !d.notFound.length)) {
    return `источник вернул ноль отзывов по всем карточкам (${n}) и не объяснил почему; за отзывы не списано, но стартовая плата за запуск взята`;
  }
  if (d.riskMarkers) {
    const hit = new Set([...d.blocked, ...d.unreadable]).size || n;
    return `Amazon не пустил источник к страницам отзывов: закрыто ${hit} карточек из ${n} `
      + `(в журнале прогона — проверка «я не робот» и переброс на вход). Это защита Amazon, а не отсутствие отзывов: `
      + `товары на месте и продаются. Повтор прямо сейчас упрётся в то же самое, а стартовая плата за каждый запуск берётся всё равно — `
      + `попробуйте позже.`;
  }
  return `источник не нашёл на Amazon ${d.notFound.length} из ${n} товаров (${d.notFound.join(", ")}) — возможно, их сняли с продажи`;
}
