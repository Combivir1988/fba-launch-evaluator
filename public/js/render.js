/* FBA Launch Evaluator — рендер дашборда. Классический скрипт (window.FBARender), без import:
   тот же код инлайнится в автономный HTML-экспорт. Требует Chart.js (window.Chart). */
(function () {
  "use strict";
  const VLABEL = { go: "Go", go_conditional: "Go, условно", rework: "Доработка", no_go: "No-Go" };
  const STATUS_LABEL = { ok: "OK", warn: "ПОГРАНИЧНО", fail: "НЕ OK", na: "нет данных", pending: "ожидает", pass: "PASS", rework: "ДОРАБОТКА", no_go: "NO-GO" };
  const KIND_ICON = { confirmed: "🟢", assumed: "🟡", decided: "🔵", unknown: "⚪" };
  const SRC_LABEL = { xray: "Xray", cerebro: "Cerebro", poe: "POE", proxy: "ПРОКСИ POE", manual: "вручную", sqp: "SQP" };

  const HIDDEN_NOTE = "экономика скрыта автором"; // то же слово, что в снимке публичной ссылки (shared/share-snapshot.js)
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const isNum = (v) => typeof v === "number" && Number.isFinite(v);
  /** Barrier словом — по ДЕЙСТВУЮЩЕМУ уровню (spec 022). Одно место, чтобы формулировки не разошлись. */
  const BARRIER_WORD = (R) => { const t = R.reviewBarrierEffective?.tier ?? R.competition?.reviewBarrier?.tier;
    return t === "moat" ? "непробиваем" : t === "medium" ? "средний" : t === "breakable" ? "пробиваем" : "—"; };
  /** Что Amazon означает ДЛЯ ЭТОЙ ниши, а не как выставлен порог.
   *  Раньше чеклист печатал настройку: при режиме «однозначно No-Go» и вендоре со средней долей
   *  (level = watch) карта говорила «вердикт не блокируется», а чеклист — «однозначно No-Go».
   *  Два блока одного отчёта противоречили друг другу; решение принимает amazon.js:69. */
  const AMZ_OUTCOME = (az) => (az.blocks ? "вердикт No-Go" : az.mode === "block" ? "порог «No-Go» не сработал: нет ни своей марки Amazon, ни доминирующего вендора" : "в общей картине");
  const fmtN = (v, d = 0) => (isNum(v) ? v.toLocaleString("ru-RU", { maximumFractionDigits: d, minimumFractionDigits: d }) : "—");
  const fmtMoney = (v, d = 0) => (isNum(v) ? (v < 0 ? "−" : "") + "$" + Math.abs(v).toLocaleString("ru-RU", { maximumFractionDigits: d, minimumFractionDigits: d }) : "—");
  const fmtK = (v) => (!isNum(v) ? "—" : Math.abs(v) >= 1e6 ? "$" + (v / 1e6).toFixed(2) + "M" : Math.abs(v) >= 1e3 ? "$" + Math.round(v / 1e3) + "k" : "$" + Math.round(v));
  const fmtPct = (v, d = 0) => (isNum(v) ? (v * 100).toLocaleString("ru-RU", { maximumFractionDigits: d, minimumFractionDigits: d }) + " %" : "—");
  const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString("ru-RU", { dateStyle: "medium", timeStyle: "short" }) : "—");
  const st = (s) => `<span class="status ${esc(s)}">${esc(STATUS_LABEL[s] || s)}</span>`;

  // ===== spec 031: на чём работает приложение видит только администратор =====
  // Названия моделей, провайдера, стоимость запроса и имя сервиса загрузки страниц —
  // не часть отчёта о нише, а устройство приложения. Обычному пользователю и постороннему
  // читателю публичной ссылки вместо названия показывается ОДНА И ТА ЖЕ нейтральная пометка:
  // пустое место читалось бы как «сломалось», и человек решил бы, что работа не выполнена.
  // У снимка и автономного HTML опции свои (static: true), признака admin там нет ВОВСЕ —
  // то есть для постороннего условие ложно ПО ПОСТРОЕНИЮ, а не потому, что кто-то его не забыл.
  const AI_MARK = "ИИ";
  /** Чип с названием модели — администратору; всем остальным нейтральная пометка. */
  const aiChip = (o, model, title) => `<span class="chip" title="${esc(o?.admin && model ? title : "Эту часть работы выполнил ИИ")}">${esc(o?.admin && model ? model : AI_MARK)}</span>`;
  /** То же в строку подписи: «модель X» администратору, «ИИ» остальным. */
  const aiBy = (o, model) => (o?.admin && model ? "модель " + esc(model) : AI_MARK);
  const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const series = () => ["--s1", "--s2", "--s3", "--s4", "--s5", "--s6", "--s7", "--s8"].map(cssVar);

  // ---------- charts ----------
  function chartDefaults() {
    if (!window.Chart) return;
    const C = window.Chart;
    C.defaults.color = cssVar("--text-2");
    C.defaults.borderColor = cssVar("--grid");
    C.defaults.font.family = cssVar("--font") || "system-ui, sans-serif";
    C.defaults.font.size = 12;
    C.defaults.plugins.legend.labels.boxWidth = 10;
    C.defaults.plugins.legend.labels.boxHeight = 10;
    // НЕ подменять объект defaults.animation целиком: Chart.js берёт список полей анимации (type, fn, easing…) из его ключей,
    // и с {duration} без type терялся интерполятор цвета — каждое наведение бросало «this._fn is not a function», подсказки не рисовались.
    if (!chartDefaults.anim && C.defaults.animation && typeof C.defaults.animation === "object") chartDefaults.anim = { ...C.defaults.animation };
    C.defaults.animation = matchMedia("(prefers-reduced-motion: reduce)").matches ? false : { ...(chartDefaults.anim || {}), duration: 250 };
    C.defaults.maintainAspectRatio = false;
  }
  function chartFail(canvas, msg) {
    const box = canvas.closest(".chartbox") || canvas.parentElement;
    if (box) box.innerHTML = `<div class="notice fail" style="height:100%;display:flex;align-items:center;justify-content:center;text-align:center">${esc(msg)}</div>`;
  }
  /** Подсказка при наведении на график — только числа (значение с единицей), без пояснений: пояснение «что это» живёт за значком «?» в углу графика (cfg.desc).
   *  Для линий и столбцов подсказка появляется при наведении на любую точку колонки, не только на саму фигуру. */
  function withChartTips(cfg) {
    const desc = cfg.desc; delete cfg.desc; if (!desc) return cfg;
    const o = (cfg.options = cfg.options || {}); const p = (o.plugins = o.plugins || {}); const t = (p.tooltip = p.tooltip || {}); t.callbacks = t.callbacks || {};
    t.displayColors = t.displayColors ?? (cfg.type !== "doughnut");
    if (!o.interaction && (cfg.type === "line" || cfg.type === "bar")) o.interaction = { mode: "index", intersect: false };
    if (!o.interaction) o.interaction = { mode: "nearest", intersect: false }; // кольцо, радар: подсказка ближайшего сектора при наведении в любую точку графика
    cfg.__desc = desc; return cfg;
  }
  /** Значок «?» в углу графика: пояснение «что это» через общую систему подсказок — видно, куда навести, и работает без попадания в столбец. */
  function chartWhat(canvas, desc) {
    const box = canvas.closest(".chartbox"); if (!box || !desc) return;
    let m = box.querySelector(".chart-what"); if (!m) { m = document.createElement("span"); m.className = "chart-what"; m.textContent = "?"; m.setAttribute("aria-label", "Что показывает график"); box.appendChild(m); }
    setTip(m, desc, true);
  }
  function mkChart(container, id, cfg) {
    const canvas = container.querySelector(`#${id}`);
    if (!canvas) return null; cfg = withChartTips(cfg);
    if (!window.Chart) { chartFail(canvas, "Chart.js не загрузился (vendor/chart.umd.js) — проверьте блокировщик скриптов и консоль браузера (F12)"); return null; }
    container.__charts = container.__charts || {};
    if (container.__charts[id]) { try { container.__charts[id].destroy(); } catch {} }
    try {
      const ctx = canvas.getContext("2d");
      if (!ctx) { chartFail(canvas, "Браузер не даёт 2D-контекст canvas (расширение приватности / аппаратное ускорение)"); return null; }
      const ch = new window.Chart(ctx, cfg);
      container.__charts[id] = ch; chartWhat(canvas, cfg.__desc);
      // страховка: если контейнер ещё не имел размера на момент создания — перерисовать
      requestAnimationFrame(() => { try { if (!ch.width || !ch.height) ch.resize(); } catch {} });
      return ch;
    } catch (e) {
      console.error("chart", id, e);
      chartFail(canvas, "График не отрисован: " + (e?.message || e));
      return null;
    }
  }
  const grid = { color: cssVar("--grid") };
  const tooltipMoney = (d) => (ctx) => `${ctx.dataset.label ? ctx.dataset.label + ": " : ""}${fmtMoney(ctx.parsed.y ?? ctx.parsed.x, d)}`;

  // ---------- sections ----------
  // ---------- ценовой диапазон анализа (spec 003) ----------
  const bandOf = (R) => (R.priceBand?.active ? R.priceBand : null);
  const inBandR = (price, b) => !b || (isNum(price) && (b.min === null || price >= b.min) && (b.max === null || price <= b.max));
  const shareWord = (b) => (b.weightLabel === "revenue" ? "выручки ниши" : "кликов ниши");
  function bandNote(R, o) {
    const pb = R.priceBand; if (!pb) return "";
    if (pb.valid === false) return o.static ? "" : `<div class="notice bandnote">Ценовой диапазон не применён: ${esc(pb.error || "некорректные границы")}. Анализ посчитан по всей нише.</div>`;
    if (!pb.active) return "";
    const warn = [];
    if (pb.sample === "insufficient") warn.push(`в диапазоне меньше минимума листингов — конкурентные показатели диапазона не считаются («нет данных»)`);
    else if (pb.sample === "small") warn.push(`малая выборка — доли брендов и медианы в диапазоне ненадёжны`);
    if (pb.myPriceOutside) warn.push("цена вашего товара вне заданного диапазона");
    return `<div class="notice info bandnote"><b>Анализ сужен до цен ${esc(pb.label)}:</b> ${fmtN(pb.inCount)} из ${fmtN(pb.totalCount)} листингов${isNum(pb.revenueShare) ? `, ${fmtPct(pb.revenueShare)} ${shareWord(pb)}` : ""}${pb.noPrice ? `; без цены в отчёте — ${fmtN(pb.noPrice)}` : ""}. Конкуренты, бренды, отзывы и критерии 3–8 — по диапазону; спрос по ключам, сезонность и размер рынка (1a) — по всей нише.${warn.length ? ` <b>Внимание:</b> ${esc(warn.join("; "))}.` : ""}</div>`;
  }
  const bandChip = (R, kind) => (bandOf(R) ? (kind === "band" ? ` <span class="chip band" title="Посчитано только по листингам ценового диапазона ${esc(R.priceBand.label)}">в диапазоне</span>` : ' <span class="chip whole" title="Поисковый спрос и размер рынка не делятся по цене — показатель по всей нише">вся ниша</span>') : "");

  function mergedNote(A) {
    const m = A.aggregates?.poe?.merged; if (!m) return "";
    return `<div class="notice info bandnote"><b>POE объединён из ${m.count} ниш:</b> ${m.niches.map((n) => `${esc(n.title)} — ${fmtPct(n.weight)}`).join(" · ")}. Товаров без дублей ${fmtN(m.asinsTotal)} (общих ${fmtN(m.overlapAsins)}), запросов ${fmtN(m.termsTotal)} (общих ${fmtN(m.overlapTerms)}). Доли кликов, конверсия клика и новички посчитаны по общему рынку; что сложено, а что взято приближённо — в секции «Вход в нишу» → «Особенности данных POE».</div>`;
  }
  /** Файлы от разных ниш: без этого предупреждения видно только пустые столбцы, а не причину (2026-10-02). */
  function overlapNote(R) {
    const ov = R.sourceOverlap; if (!ov || ov.level === "ok") return "";
    const none = ov.level === "none";
    return `<div class="notice ${none ? "fail" : ""} bandnote"><b>${none ? "Xray и POE, похоже, от разных ниш:" : "Xray и POE почти не пересекаются:"}</b> общих товаров ${fmtN(ov.hit)} из ${fmtN(ov.poeTotal)} в POE (в Xray ${fmtN(ov.xrayTotal)}).
      Продажи в штуках, возраст листинга и проверка унаследованных отзывов берутся из Xray по ASIN — ${none ? "сейчас они пустые" : "сейчас они посчитаны по горстке товаров"}; доли кликов, конкуренты и спрос считаются по разным рынкам.
      Загрузите Xray по той же нише, что и POE (или наоборот).</div>`;
  }
  /** Ссылка на этап 2 в шапке: секция далеко внизу дашборда, без неё её не находят. */
  function stage2Note(A, R, o) {
    if (o.static || !A.aggregates?.xray?.asins?.length) return "";
    const C = A.config || {}; const st = C.tz ? `ТЗ: ${C.tz.rows.length} требований` : C.table ? `извлечено ${Object.keys(C.table.rows).length} листингов, ТЗ не составлено` : C.schema ? `схема: ${C.schema.fields.length} полей, извлечение не запущено` : "не начат";
    return `<div class="noprint" style="margin-top:.4rem"><a href="#sec-config" class="chip ${C.table ? "ok" : "na"}" data-goto="sec-config" title="Открыть вкладку «Этап 2 · конфигурация продукта и ТЗ»">Этап 2 · конфигурация продукта и ТЗ: ${esc(st)} →</a></div>`;
  }
  /** Фото ниши рядом с названием: «dog calming diffuser» ни о чём не говорит, пока не увидишь товар (2026-10-19). */
  function heroPhoto(R) {
    const h = R.hero; if (!h?.imageUrl) return "";
    const tip = `${h.title || h.asin}${h.brand ? " · " + h.brand : ""} — самый релевантный листинг выгрузки${h.source === "poe" ? " POE" : " Xray"}`;
    return `<a class="herophoto" href="https://www.amazon.com/dp/${esc(h.asin)}" target="_blank" rel="noopener" title="${esc(tip)}"><img src="${esc(h.imageUrl)}" alt="${esc(h.title || h.asin)}" loading="lazy" referrerpolicy="no-referrer"></a>`;
  }
  function secHero(A, R, o) {
    if (o?.stage === 3) return ""; // на этапе 3 шапка с вердиктом ниши не нужна: это другая работа — текст листинга
    const ai = A.ai; const v = ai?.verdict || R.verdict.ceiling;
    const srcs = ["xray", "cerebro", "poe", "sqp"].filter((k) => A.sources?.[k]).map((k) => { const m = A.sources[k]; return `<span class="chip" title="${esc(k === "poe" && m.parts?.length > 1 ? m.parts.map((p) => p.nicheTitle || p.fileName).join(" + ") : m.fileName || "")}">${SRC_LABEL[k]}${k === "poe" && m.parts?.length > 1 ? ` · ${m.parts.length} ниш(и)` : ""} · ${fmtN(m.rows)} ${k === "xray" || k === "poe" ? "ASIN" : "строк"}${m.duplicatesDropped ? ` · дублей удалено ${m.duplicatesDropped}` : ""}</span>`; }).join(" ");
    const snap = o.snapshot ? `<div class="notice info snapnote">Подготовил(а): <b>${esc(o.snapshot.preparedBy || "—")}</b> · снимок от ${fmtDate(o.snapshot.snapshotAt)} · только чтение${o.snapshot.mode === "no_economics" ? " · закупочная экономика скрыта автором" : ""}</div>` : "";
    return `${snap}<div class="hero">
      <div class="heromain">${heroPhoto(R)}<div class="herotext"><h1>${esc(A.niche || "Без названия")}</h1>
        <div class="meta">Ключ: <b>${esc(A.coreKeyword || "—")}</b> · ${esc(A.marketplace || "US")} · расчёт ${fmtDate(R.computedAt)} · методология ${esc(R.methodologyVersion || "")}</div>
        <div class="chips" style="margin-top:.4rem">${srcs || '<span class="chip na">файлы не загружены</span>'}</div>
        <p class="muted" style="margin-top:.4rem">${esc(R.gate0.note)}</p>${mergedNote(A)}${overlapNote(R)}${bandNote(R, o)}${stage2Note(A, R, o)}</div></div>
      <div class="verdict ${esc(v)}"><div class="k muted">${ai ? "Вердикт AI" + (ai.adjustedByRules ? " (скорректирован правилами)" : "") : "Потолок по правилам"}</div>
        <div class="big">${esc(VLABEL[v])}</div>
        <div class="muted">Критерий 1: <b>${R.criterion1.okCount} из 8</b> · решающий: ${esc(ai?.decisiveGate || R.verdict.decisiveGate || "—")}</div>
        ${ai?.staleSince ? '<div class="notice" style="margin-top:.4rem">Входные данные изменились после AI-анализа — вердикт может устареть.</div>' : ""}</div></div>`;
  }

  function secOverview(A, R) {
    const c = R.criterion1.items, poe = A.aggregates?.poe, comp = R.competition, tr = R.traffic, sc = R.scorecard;
    const lp = poe?.launchPotential || {};
    const t = (k, v, s, cls = "") => `<div class="tile ${cls}"><div class="k">${k}</div><div class="v">${v}</div><div class="s">${s || ""}</div></div>`;
    // spec 032: у нового формата Amazon (Purchase Intent) периоды другие, и подпись берётся из данных, а не из константы.
    const pi = R.poeInfo, v2 = pi?.format === 2, st = pi?.stats || {};
    const svTile = !poe ? "" : v2
      ? t("SV ниши за год", isNum(pi.annualSv) ? fmtN(Math.round(pi.annualSv)) : "нет данных", isNum(pi.annualSv) ? "сумма 12 месяцев" + (isNum(pi.annualSvGrowth) ? " · рост за год " + fmtPct(pi.annualSvGrowth) : "") + (isNum(pi.svT30) ? " · за 30 дн. " + fmtN(pi.svT30) : "") : `месячных точек ${fmtN(pi.trendPoints)}, для года нужно 12 подряд`, isNum(pi.annualSv) ? "" : "na")
      : t("SV ниши T360", fmtN(poe.nicheSummary.searchVolumeT360), "рост за год " + fmtPct(poe.nicheSummary.searchVolumeGrowthT360), "");
    const countTile = !poe ? "" : v2
      ? t("Товары / бренды", `${fmtN(st.productCount?.current)} / ${fmtN(st.brandCount?.current)}`, `продавцов ${fmtN(st.sellerCount?.current)} · последний месяц`, "")
      : t("Товары / бренды", `${fmtN(lp.productCount?.current)} / ${fmtN(lp.brandCount?.current)}`, `продавцов ${fmtN(lp.sellingPartnerCount?.current)}`, "");
    const missingBlock = pi?.missing?.length ? `<div class="notice warn" style="margin:.2rem 0 .7rem"><b>Файл ниши неполный: в нём нет ${esc(pi.missing.map((k) => ({ products: "списка товаров", metrics: "метрик ниши и поисковых запросов", trends: "трендов по месяцам", reviews: "тем отзывов" }[k] || k)).join(", "))}.</b> Расширение эту часть не собрало. Соберите нишу ещё раз (при пакетном сборе расширение само открывает вкладку товаров) и загрузите файл заново. Разделы, которым нужна эта часть, пусты по этой причине, а не потому, что в нише ничего нет.</div>` : "";
    return `<h2>Обзор</h2>${missingBlock}<div class="tiles">
      ${t("Выручка ниши", fmtK(c["1a"].value) + "/мес", (SRC_LABEL[c["1a"].source] || "нет данных") + (bandOf(R) ? ` · в диапазоне ${isNum(c["1a"].bandValue) ? fmtK(c["1a"].bandValue) + " (" + fmtPct(c["1a"].bandShare) + ")" : fmtPct(c["1a"].bandShare) + " кликов"}` : ""), c["1a"].status)}
      ${t("Средняя цена" + bandChip(R, "band"), fmtMoney(c["1b"].value, 2), c["1b"].source === "xray" ? "медиана проверенных" : SRC_LABEL[c["1b"].source] || "", c["1b"].status)}
      ${t("Adj. SV" + bandChip(R, "whole"), fmtN(c["1c"].value) + "/мес", SRC_LABEL[c["1c"].source] || "", c["1c"].status)}
      ${t("Отзывы (ср. / мед.)" + bandChip(R, "band"), `${fmtN(c["1d"].value)} / ${fmtN(c["1d"].median)}`, (c["1d"].source === "poe" ? "POE: только с текстом · " : "") + (c["1d"].decidedBy === "median" ? "статус по медиане · " : "") + "барьер: " + BARRIER_WORD(R), c["1d"].status)}
      ${t("Top brand" + bandChip(R, "band"), fmtPct(c["1e"].value), esc(comp.topBrand || ""), c["1e"].status)}
      ${t("Концентрация" + bandChip(R, "band"), isNum(c["1f"].value) ? fmtN(Math.round(c["1f"].value)) : "—", isNum(c["1f"].value) ? `топ-5 листингов ${fmtPct(comp.top5ListingShare)} · листингов в выборке ${fmtN(comp.listingCount)}` : "нет данных Xray", c["1f"].status)}
      ${svTile}
      ${countTile}
      ${tr.poeConcentration && !(v2 && !isNum(tr.poeConcentration.sponsoredPct)) ? t("Спонсорских", fmtPct(tr.poeConcentration.sponsoredPct), tr.poeConcentration.flags.adWar ? "рекламная война" : "доля товаров с PPC", tr.poeConcentration.flags.adWar ? "warn" : "") : ""}
      ${tr.poeConcentration ? t("Конверсия поиска", fmtPct(tr.poeConcentration.searchConv, 1), tr.poeConcentration.flags.unmetDemand ? "< 1 % — спрос не удовлетворён" : "взвешенная по SV", tr.poeConcentration.flags.unmetDemand ? "warn" : "") : ""}
      ${tr.poeConcentration && isNum(tr.poeConcentration.returnRate) ? t("Возвраты", fmtPct(tr.poeConcentration.returnRate, 1), "returnRateT360", "") : ""}
      ${v2 ? t("Возвраты", "нет данных", "новый формат Amazon долю возвратов не сообщает — введите её в панели", "na") : ""}
      ${t("Критерий 1", `${R.criterion1.okCount}/8`, R.criterion1.redItems.length ? "красные: " + R.criterion1.redItems.join(", ") : R.criterion1.pass ? "пройден" : "ниже порога", R.criterion1.pass ? "ok" : "fail")}
      ${t("Scorecard", isNum(sc.total) ? Math.round(sc.total) + " %" : "—", sc.band ? ({ go_priority: "Go priority", go: "Go", rework: "Доработка", no_go: "No-Go" }[sc.band]) + (sc.weakest ? " · слабая ось: " + axisName(sc.weakest) : "") : "", sc.band === "no_go" ? "fail" : sc.band === "rework" ? "warn" : sc.band ? "ok" : "na")}
    </div>`;
  }
  const axisName = (k) => ({ market: "Market", competition: "Competition", economics: "Economics", brandFit: "Brand-fit", opRisk: "Op. risk" }[k] || k);

  function secCriterion1(A, R) {
    const c1 = R.criterion1;
    const rows = Object.entries(c1.items).map(([k, it]) => {
      const val = it.value === null ? "—" : it.pct ? fmtPct(it.value, 1) : k === "1a" ? fmtK(it.value) : k === "1b" ? fmtMoney(it.value, 2) : fmtN(it.value, k === "1h" ? 0 : 0);
      return `<div class="gate ${esc(it.status)}"><div class="id">${k}</div><div>${esc(NAMES1[k])} ${it.source ? `<span class="chip src">${esc(SRC_LABEL[it.source] || it.source)}</span>` : ""}${bandOf(R) ? bandChip(R, it.inBand ? "band" : "whole") : ""}</div>
        <div class="val">${val}</div><div class="thr muted">${esc(it.threshold)}</div><div>${st(it.status)}</div>
        ${it.note ? `<div class="note">${esc(it.note)}</div>` : ""}${k === "1a" && bandOf(R) ? `<div class="note">Статус — по всей нише (порог описывает размер рынка). В диапазоне ${esc(R.priceBand.label)}: <b>${isNum(it.bandValue) ? fmtK(it.bandValue) + "/мес — " : ""}${fmtPct(it.bandShare)} ${shareWord(R.priceBand)}</b> (справочно).</div>` : ""}</div>`;
    }).join("");
    return `<h2>Критерий 1 — Рыночный контекст <span class="chip ${c1.pass ? "ok" : "fail"}">${c1.okCount} из 8 · ${c1.label}</span></h2>
      <div>${rows}</div>
      <div class="verdict ${c1.pass ? "go" : "rework"}" style="margin-top:.7rem"><b>${c1.okCount} из 8 зелёных</b> (порог ${c1.passCount}; в счёт идут только чёткие OK — пограничные не считаются).
      ${c1.redItems.length ? " Красные: " + c1.redItems.join(", ") + "." : ""} ${c1.proxyCount ? ` ${c1.proxyCount} метрик(и) — прокси POE, требуют сверки по Xray/Cerebro.` : ""} ${c1.naCount ? ` Нет данных: ${c1.naCount}.` : ""}</div>`;
  }
  const NAMES1 = { "1a": "Niche Revenue", "1b": "Средняя цена (медиана проверенных)", "1c": "Adj. SV главного ключа", "1d": "Отзывы по нише (барьер)", "1e": "Доминация бренда / Amazon", "1f": "Концентрация ниши", "1g": "Сезонность (время ниже обычного спроса)", "1h": "Успешность запусков" };

  // Ползунки «Живой экономики». ОДНО описание на два применения — отрисовку секции и перенос значений в уже
  // отрисованные ползунки при частичном пересчёте (syncQuick). Два списка разошлись бы при первой же правке:
  // ровно так и появилась ошибка, когда ползунок CVR в панели двигался, а его двойник в дашборде оставался прежним.
  // [ключ, подпись, откуда берётся значение, min, max, шаг, формат, масштаб]
  const QUICK = [
    ["price", "Цена, $", (inp, eff) => eff.price, 5, 200, 0.5, (v) => fmtMoney(v, 2), 1],
    ["cogs", "COGS, $", (inp) => inp.cogs ?? 0, 0, 100, 0.25, (v) => fmtMoney(v, 2), 1],
    ["cpc", "CPC, $", (inp, eff) => eff.cpc ?? 0, 0, 6, 0.05, (v) => fmtMoney(v, 2), 1],
    ["cvr", "CVR, %", (inp) => inp.cvr, 0.03, 0.30, 0.005, (v) => fmtPct(v, 1), 100],
    ["ppcShare", "Доля PPC, %", (inp) => inp.ppcShare, 0, 1, 0.05, (v) => fmtPct(v), 100],
    ["unitsPerDay", "Шт/день", (inp) => inp.unitsPerDay, 1, 100, 1, (v) => fmtN(v), 1],
  ];
  /** Текст рядом с ползунком. Нужен и приложению: иначе одно и то же число пишется по-разному в зависимости от того, каким путём его изменили. */
  const quickText = (key, v) => { const q = QUICK.find((x) => x[0] === key); return q ? q[6](v) : String(v); };

  function secQuick(A, R, o) {
    if (o.static) return "";
    const inp = A.inputs, eff = R.effective;
    return `<h2>Живая экономика <span class="chip">двигайте ползунки — пересчёт мгновенный, без AI</span></h2><div class="quick-sliders noprint">
      ${QUICK.map(([key, label, pick, min, max, step, fmt, scale]) => sl(key, label, pick(inp, eff), min, max, step, fmt, scale)).join("\n      ")}
    </div>`;
  }

  /** Поля панели и ползунки дашборда показывают ОДНО И ТО ЖЕ число, и расходиться им нельзя.
   *  Частичный пересчёт секцию «quick» намеренно не перерисовывает — это оборвало бы перетаскивание, —
   *  поэтому значения переносятся в уже отрисованные ползунки. Тот, за который держат прямо сейчас, не трогаем. */
  function syncQuick(container, A, R) {
    const inp = A.inputs, eff = R.effective;
    const active = container.ownerDocument?.activeElement ?? null;
    for (const [key, , pick, , , , fmt, scale] of QUICK) {
      const el = container.querySelector(`[data-quick="${key}"]`);
      if (!el || el === active) continue;
      const v = pick(inp, eff);
      if (!isNum(v)) continue;
      el.value = String(v * scale);
      // Текст берётся из настоящего значения, а не из ползунка: за пределами его шкалы ползунок упирается в край, а число остаётся верным.
      const out = el.parentElement.querySelector("output"); if (out) out.textContent = fmt(v);
    }
  }
  function secEconomics(A, R, o) {
    const e = R.economics, inp = A.inputs;
    const sliders = "";
    if (e.pending) return `<h2>Экономика <span class="chip pending">ожидает COGS</span></h2>${sliders}
      <div class="notice info">Критерий 2 (2a–2k) и критерий 6 пусты (⚪), пока менеджер не введёт цену и COGS от поставщика. AI не заполняет их оценками. Введите COGS в панели «Экономика» — Gate 1/2 посчитаются мгновенно.</div>`;
    const g1 = e.gate1, g2 = e.gate2;
    // 2g–2i считаются на ЦЕЛЕВОМ уровне продаж; рядом — те же 90 дней по сценарию разгона из «Денег по месяцам», чтобы две секции не спорили.
    const f90 = R.cashflow && !R.cashflow.pending ? R.cashflow.first90 : null, ramped = f90 && Math.round(f90.units) < Math.round(f90.targetUnits);
    const scen90 = (k) => { const val = f90 && ramped ? { "2g": f90.ads, "2h": f90.revenue, "2i": f90.profit }[k] : undefined; return val === undefined ? "" : ` — это целевой уровень продаж; по сценарию разгона за первые ${f90.days} дн.: <b>${fmtMoney(val)}</b>`; };
    const c2rows = Object.entries(e.criterion2).map(([k, v]) => `<tr><td><b>${k}</b> ${esc(NAMES2[k])}</td><td class="num">${fmtC2(k, v.value)}</td><td>${st(v.status)}</td><td class="muted">${esc(v.note || "")}${k === "2c" && R.cvrHint?.note ? "; " + esc(R.cvrHint.note) : ""}${scen90(k)}</td></tr>`).join("");
    const s2 = e.criterion2Summary;
    return `<h2>Экономика — Gate 1 / Gate 2 <span class="chip ${g1.status === "pass" ? "ok" : g1.status === "rework" ? "warn" : "fail"}">Gate 1 ${STATUS_LABEL[g1.status]}</span><span class="chip ${g2.status === "pass" ? "ok" : g2.status === "rework" ? "warn" : g2.status === "pending" ? "pending" : "fail"}">Gate 2 ${STATUS_LABEL[g2.status]}</span></h2>
      ${sliders}
      <div class="cards">
        <div class="card ${g1.status === "pass" ? "ok" : g1.status === "rework" ? "warn" : "fail"}"><h4>Gate 1 — без рекламы</h4><div class="big">${fmtMoney(g1.net0, 2)}/юнит</div>
          ${e.returnsCounted
            ? `<div class="muted">возвраты <b>${fmtPct(e.returnRate, 1)}</b> (${e.returnSource === "manual" ? "введено вручную" : "из отчёта"}) съели <b>${fmtMoney(e.returnCost, 2)}</b> из ${fmtMoney(e.netGross, 2)}${e.returnRateSuspicious ? ` <span class="chip warn">проверьте значение</span>` : ""}</div>`
            : `<div class="muted">Возвраты не учтены: доля неизвестна. Загрузите отчёт ниши или введите её вручную — прибыль здесь без них.</div>`}
          <div>маржа <b>${fmtPct(g1.margin0, 1)}</b> ${g1.condMargin ? "✓" : "✗"} · профит ${g1.condProfit ? "✓" : "✗"}</div><div class="muted">${esc(g1.note || `порог: маржа > 30 % и профит > $15`)}</div></div>
        <div class="card ${e.roiHint === "ok" ? "ok" : e.roiHint === "suspicious" || e.roiHint === "low" ? "warn" : "fail"}"><h4>ROI без рекламы</h4><div class="big">${fmtPct(e.roi)}</div><div>прибыль без рекламы ÷ полная себестоимость${isNum(e.criterion2?.["2j"]?.value) ? ` · с рекламой: <b>${fmtPct(e.criterion2["2j"].value, 1)}</b> (2j)` : ""}</div>
          <div class="muted">${{ ok: "≥ 150 % — норма", low: "100–150 % — ниже порога 150 %", loss: "< 100 % — убыток", suspicious: "> 200 % — перепроверь данные" }[e.roiHint] || ""}</div></div>
        <div class="card ${g2.status === "pass" ? "ok" : g2.status === "rework" ? "warn" : g2.status === "pending" ? "pending" : "fail"}"><h4>Gate 2 — стресс-тест рекламы</h4>
          <div class="big">${g2.atCvr ? fmtMoney(g2.atCvr.net, 2) : "—"}/юнит</div><div>при CVR ${fmtPct(inp.cvr, 1)}, CPC ${fmtMoney(g2.cpc, 2)}, PPC ${fmtPct(g2.ppcShare)} · ACOS ${g2.atCvr ? fmtPct(g2.atCvr.acos) : "—"}</div>
          <div class="muted">безубыточный CVR: <b>${fmtPct(e.breakEvenCvr, 1)}</b> · PASS если Net > 0 при CVR ≤ 12 %</div></div>
        <div class="card"><h4>Маржа без / с рекламой</h4><div class="big">${fmtPct(e.marginNoAds, 1)} → ${fmtPct(e.marginWithAds, 1)}</div><div class="muted">разные вещи — показываем оба (Amazon Calculator vs реальный PPC-сплит)</div></div>
      </div>
      <div class="two" style="margin-top:.8rem">
        <div><h4>Net after ads по CVR</h4><div class="chartbox short"><canvas id="ch-gate2"></canvas></div></div>
        <div class="tablewrap"><table><thead><tr><th>CVR</th><th class="num">Ad cost/юнит</th><th class="num">Net after ads</th><th class="num">ACOS</th></tr></thead><tbody>
          ${gate2Rows(g2).map((r) => `<tr class="${r.current ? "leader" : ""}"><td>${fmtPct(r.cvr, Number.isInteger(+(r.cvr * 100).toFixed(6)) ? 0 : 1)}${r.current ? ' <span class="chip band" title="Конверсия, заданная ползунком CVR">ваш</span>' : ""}</td><td class="num">${fmtMoney(r.adCost * g2.ppcShare, 2)}</td><td class="num" style="color:${r.net > 0 ? "var(--ok)" : "var(--fail)"}"><b>${fmtMoney(r.net, 2)}</b></td><td class="num">${fmtPct(r.acos)}</td></tr>`).join("")}</tbody></table>
          <p class="muted" style="font-size:.8rem">Ad cost = CPC / CVR × доля PPC. Статус Gate 2 считается по сетке 8 / 10 / 12 / 15 % (PASS, если Net > 0 при 12 %); строка «ваш» — ваша текущая конверсия. Кейс Jitsu: в дешёвых сегментах критичен абсолютный доллар профита.</p></div>
      </div>
      <h3 style="margin-top:1rem">Критерий 2 — детальная экономика <span class="chip ${s2.pass ? "ok" : s2.pending ? "pending" : "fail"}">${s2.okCount} из 11 · 2f/2j/2k ${s2.mandatoryOk ? "OK" : "не все OK"}</span></h3>
      <div class="tablewrap"><table><thead><tr><th>Показатель</th><th class="num">Значение</th><th>Статус</th><th>Примечание</th></tr></thead><tbody>${c2rows}</tbody></table></div>
      <p class="muted" style="font-size:.8rem"><b>На целевом уровне</b> (${fmtN(inp.unitsPerDay)} шт/день, как после разгона), ${s2.period.days} дн.: ${fmtN(s2.period.units)} шт, реклама ${fmtMoney(s2.period.adSpend)}, выручка ${fmtMoney(s2.period.revenue)}, прибыль ${fmtMoney(s2.period.totalProfit)}.${f90 && ramped ? ` <b>По сценарию разгона</b> (старт ${fmtN(R.cashflow.startSales)} шт/мес — ${{ input: "задан вами", cohort: "медиана продаж новичков ниши", zero: "с нуля, данных о новичках нет", target: "это сама цель, а не старт: " + (R.cashflow.startCappedFrom?.source === "cohort" ? "новички ниши продают " + fmtN(Math.round(R.cashflow.startCappedFrom.value)) + " шт/мес — больше вашей цели, поэтому разгона нет" : "введённый старт выше цели") }[R.cashflow.startSource]}), первые ${f90.days} дн. продаж: ${fmtN(f90.units)} шт, реклама ${fmtMoney(f90.ads)}, выручка ${fmtMoney(f90.revenue)}, прибыль ${fmtMoney(f90.profit)}. Статусы Критерия 2, прибыль на юнит, ROI и маржа от объёма продаж не зависят — различаются только эти суммы. Чтобы сценарий стартовал сразу с цели, впишите её в поле «Стартовые продажи, шт/мес».` : ""}</p>`;
  }
  const NAMES2 = { "2a": "Цена продажи", "2b": "COGS", "2c": "Конверсия", "2d": "Bid/CPC", "2e": "PPC/органика", "2f": "Чистая прибыль/юнит", "2g": "Всего потрачено (реклама)", "2h": "Revenue", "2i": "Всего прибыли", "2j": "% ROI с рекламой", "2k": "% Маржинальность с рекламой" };
  const fmtC2 = (k, v) => (["2c", "2e", "2j", "2k"].includes(k) ? fmtPct(v, 1) : fmtMoney(v, 2));
  function sl(key, label, val, min, max, step, fmt, scale = 1) {
    const v = isNum(val) ? val : min;
    return `<div class="slider"><label>${label}</label><input type="range" data-quick="${key}" data-scale="${scale}" min="${min * scale}" max="${max * scale}" step="${step * scale}" value="${v * scale}" aria-label="${label}"><output>${fmt(v)}</output></div>`;
  }
  /** Строки стресс-теста: сетка порогов + текущая конверсия (помечена), если её нет в сетке. */
  function gate2Rows(g2) {
    const rows = g2.byCvr.map((r) => ({ ...r, current: g2.atCvr && Math.abs(r.cvr - g2.atCvr.cvr) < 1e-9 }));
    if (g2.atCvr && !rows.some((r) => r.current)) rows.push({ ...g2.atCvr, current: true });
    return rows.sort((a, b) => a.cvr - b.cvr);
  }
  function drawEconomics(container, R) {
    const g2 = R.economics.gate2; if (!g2?.byCvr?.length) return;
    // Ось CVR — от 4 % до 20 % или до текущего CVR, если он выше; точка текущего CVR стоит ровно на его значении (шаг оси — 1 %, при необходимости добавляется промежуточная отметка).
    const cur = g2.atCvr ? Math.round(g2.atCvr.cvr * 1000) / 1000 : null; const hi = Math.max(0.20, cur ? Math.ceil(cur * 100 + 1) / 100 : 0);
    const xs = []; for (let c = 0.04; c <= hi + 1e-9; c += 0.01) xs.push(+c.toFixed(2));
    if (cur !== null && cur >= 0.04 && !xs.some((c) => Math.abs(c - cur) < 1e-9)) xs.push(cur); xs.sort((a, b) => a - b);
    const net0 = R.economics.gate1.net0;
    const ys = xs.map((c) => net0 - (g2.cpc / c) * g2.ppcShare);
    const [s1, s2] = series();
    mkChart(container, "ch-gate2", { type: "line", desc: "Что это: прибыль на один проданный юнит после расходов на рекламу (Net after ads) при разной конверсии клика (CVR). Красный пунктир — конверсия безубыточности, серая линия — ноль прибыли. Значения в $ за юнит.", data: { labels: xs.map((c) => (Number.isInteger(+(c * 100).toFixed(6)) ? Math.round(c * 100) : (c * 100).toFixed(1).replace(".", ",")) + " %"), datasets: [
      { label: "Net after ads, $/юнит", data: ys, borderColor: s1, backgroundColor: s1, borderWidth: 2, pointRadius: 0, tension: .2 },
      { label: "Текущий CVR", data: xs.map((c) => (cur !== null && Math.abs(c - cur) < 1e-9 ? g2.atCvr.net : null)), borderColor: s2, backgroundColor: s2, pointRadius: 6, pointHoverRadius: 8, showLine: false },
    ] }, options: { plugins: { legend: { display: true }, tooltip: { callbacks: { label: tooltipMoney(2) } } }, scales: { x: { grid, title: { display: true, text: "CVR" } }, y: { grid, ticks: { callback: (v) => fmtMoney(v) } } } },
      plugins: [breakEvenLine(xs, R.economics.breakEvenCvr)] });
  }
  /** Пунктир безубыточной конверсии (вертикаль между отметками оси) и нулевой линии прибыли. */
  function breakEvenLine(xs, be) {
    return { id: "breakEven", afterDatasetsDraw(chart) {
      const { ctx, chartArea: a, scales: { x, y } } = chart; if (!a) return;
      ctx.save(); ctx.setLineDash([5, 4]); ctx.lineWidth = 1;
      const y0 = y.getPixelForValue(0); if (y0 >= a.top && y0 <= a.bottom) { ctx.strokeStyle = cssVar("--muted"); ctx.beginPath(); ctx.moveTo(a.left, y0); ctx.lineTo(a.right, y0); ctx.stroke(); }
      if (isNum(be) && be >= xs[0] && be <= xs[xs.length - 1]) {
        let i = xs.findIndex((c) => c >= be); if (i < 0) i = xs.length - 1;
        const px = i === 0 || Math.abs(xs[i] - be) < 1e-9 ? x.getPixelForValue(i) : x.getPixelForValue(i - 1) + (x.getPixelForValue(i) - x.getPixelForValue(i - 1)) * ((be - xs[i - 1]) / (xs[i] - xs[i - 1]));
        ctx.strokeStyle = cssVar("--fail"); ctx.beginPath(); ctx.moveTo(px, a.top); ctx.lineTo(px, a.bottom); ctx.stroke();
        ctx.setLineDash([]); ctx.fillStyle = cssVar("--fail"); ctx.font = "11px " + (cssVar("--font") || "sans-serif"); ctx.textBaseline = "top";
        const label = "безубыточный CVR " + fmtPct(be, 1); const w = ctx.measureText(label).width; ctx.textAlign = px + 6 + w > a.right ? "right" : "left"; ctx.fillText(label, px + (ctx.textAlign === "right" ? -6 : 6), a.top + 4);
      }
      ctx.restore();
    } };
  }

  function secBudget(A, R) {
    const b = R.budget, q = b.quickScreen;
    const ans = { ok: "Да", warn: "Почти", fail: "Нет", na: "Нет данных" };
    const qs = Object.values(q).map((x) => `<div class="card ${esc(x.status)}"><div>${st(x.status)} <b>${ans[x.status] || ""}</b></div><div style="margin-top:.3rem">${esc(x.text)}</div>${x.detail ? `<div class="muted" style="font-size:.85rem">${esc(x.detail)}</div>` : ""}</div>`).join("");
    return `<h2>Бюджет первой закупки и стоп-вопросы <span class="chip ${b.status === "ok" ? "ok" : b.status === "fail" ? "fail" : b.status === "warn" ? "warn" : "na"}">${b.status === "pending" ? "нужен COGS" : b.status === "unknown" ? "укажите бюджет" : STATUS_LABEL[b.status]}</span></h2>
      ${b.pending ? '<div class="notice info">Введите COGS — партия, помесячный сценарий и пик вложений посчитаются автоматически.</div>' : `<div class="cards">
        <div class="card"><h4>Партия</h4><div class="big">${fmtMoney(b.batchCost)}</div><div class="muted">${fmtMoney(b.landed, 2)} × ${fmtN(b.batchUnits)} шт (${b.leadDays} дн: производство + доставка + приёмка)</div></div>
        ${b.basis === "cash" ? `<div class="card"><h4>Пик вложений</h4><div class="big">${fmtMoney(b.need)}</div><div class="muted">по сценарию «Деньги по месяцам»; справочно, ${b.batches} партии ${fmtMoney(b.twoBatches)} + реклама ${fmtMoney(b.adsReserve)} = ${fmtMoney(b.needTwoBatches)}</div></div>` : `<div class="card"><h4>Нужно всего</h4><div class="big">${fmtMoney(b.need)}</div><div class="muted">${b.batches} партии ${fmtMoney(b.twoBatches)} + реклама ${fmtMoney(b.adsReserve)}</div></div>`}
        <div class="card ${b.status === "ok" ? "ok" : b.status === "fail" ? "fail" : b.status === "warn" ? "warn" : "na"}"><h4>Бюджет</h4><div class="big">${fmtMoney(b.budget)}</div><div class="muted">${isNum(b.gap) ? (b.gap >= 0 ? "запас " : "дефицит ") + fmtMoney(Math.abs(b.gap)) : "не указан"}</div></div>
        <div class="card"><h4>Наценка</h4><div class="big">${isNum(b.markup) ? b.markup.toFixed(1) + "×" : "—"}</div><div class="muted">дешёвый товар — 5×, дорогой — 3.3×</div></div></div>`}
      <h3 style="margin-top:.9rem">Четыре стоп-вопроса</h3><p class="muted" style="font-size:.85rem">Любой ответ «Нет» — дальше можно не анализировать. Красная карточка = «Нет», жёлтая = на грани, серая = не хватает данных.</p><div class="cards">${qs}</div>`;
  }

  function secTraffic(A, R) {
    const tr = R.traffic; if (!tr.source) return `<h2>Трафик по ключам</h2><div class="empty">Загрузите Cerebro (или POE) — распределение трафика и Adj. SV.</div>`;
    const multi = Boolean(tr.multiAsin); const hasSales = tr.cluster.some((k) => isNum(k.keywordSales));
    const rows = tr.cluster.slice(0, 25).map((k) => `<tr><td>${esc(k.phrase)}</td><td class="num">${fmtN(k.sv)}</td>${hasSales ? `<td class="num">${fmtN(k.keywordSales)}</td>` : ""}${multi ? `<td class="num">${isNum(k.rankingCompetitors) ? k.rankingCompetitors : "—"}${isNum(k.competitorRankAvg) ? ` <small class="muted">(ср. ${fmtN(k.competitorRankAvg)})</small>` : ""}</td>` : ""}<td class="num">${fmtTrend(k.svTrend)}</td><td class="num">${isNum(k.bid) ? fmtMoney(k.bid, 2) : "—"}</td><td class="num">${isNum(k.competingProducts) ? (k.competingIsBound ? ">" : "") + fmtN(k.competingProducts) : "—"}</td><td class="num">${isNum(k.abaClickShare) ? fmtN(k.abaClickShare, 1) + (tr.source === "poe" ? "" : " %") : "—"}</td></tr>`).join("");
    const pc = tr.poeConcentration;
    return `<h2>Трафик по ключам${bandChip(R, "whole")} <span class="chip ${tr.status === "ok" ? "ok" : tr.status === "fail" ? "fail" : "warn"}">${tr.source === "cerebro" ? "Cerebro" : "POE"} · ${STATUS_LABEL[tr.status]}</span></h2>
      <div class="tiles">
        <div class="tile"><div class="k">SV core</div><div class="v">${fmtN(tr.svCore)}</div><div class="s">/мес</div></div>
        <div class="tile"><div class="k">Adj. SV</div><div class="v">${fmtN(tr.adjSv)}</div><div class="s">core + 0.4 × Σ кластера (${tr.clusterCount})</div></div>
        <div class="tile ${tr.top2Share > 0.8 ? "fail" : "ok"}"><div class="k">Доля топ-2 ключей</div><div class="v">${fmtPct(tr.top2Share)}</div><div class="s">> 80 % — плохо</div></div>
        <div class="tile ${isNum(tr.relevantCount) && tr.relevantCount >= 30 ? "ok" : "warn"}"><div class="k">Релевантных ключей</div><div class="v">${fmtN(tr.relevantCount)}</div><div class="s">нужно ≥ 30 (SV ≥ ${fmtN(tr.minSv ?? 100)})</div></div>
        ${isNum(tr.clusterSales) && tr.clusterSales > 0 ? `<div class="tile"><div class="k">Продаж по кластеру</div><div class="v">${fmtN(tr.clusterSales)}</div><div class="s">Keyword Sales, шт/мес</div></div>` : ""}
        ${isNum(tr.groups) ? `<div class="tile ${tr.groups >= 3 ? "ok" : "warn"}"><div class="k">Групп ключей</div><div class="v">${tr.groups}</div><div class="s">нужно ≥ 3</div></div>` : ""}
        ${pc ? `<div class="tile ${pc.flags.top20Heavy ? "warn" : ""}"><div class="k">Топ-20 продуктов (клики)</div><div class="v">${fmtPct(pc.top20Products)}</div><div class="s">топ-5 продуктов ${fmtPct(pc.top5Products)}</div></div>` : ""}
      </div>
      <div class="stack" style="margin-top:.8rem"><div class="chartbox tall"><canvas id="ch-kw"></canvas></div>
      <div class="tablewrap"><table class="kwtable"><thead><tr><th>Запрос</th><th class="num">SV/мес</th>${hasSales ? '<th class="num" title="Keyword Sales — продаж/мес по ключу (продают ключи, не объём)">Продаж/мес</th>' : ""}${multi ? '<th class="num" title="Сколько из заданных в Cerebro конкурентов ранжируются по фразе">Конкур. в топе</th>' : ""}<th class="num">Тренд</th><th class="num">Bid</th><th class="num">Конкур. товаров</th><th class="num">${tr.source === "poe" ? "Click share" : "ABA click %"}</th></tr></thead><tbody>${rows}</tbody></table>${multi ? `<p class="muted" style="font-size:.8rem">Cerebro по нескольким ASIN: в кластер автоматически попадают фразы, по которым ранжируются ≥ ${esc(String(A.inputs.clusterMinCompetitors ?? Math.max(1, (A.aggregates?.cerebro?.flags?.maxCompetitors ?? 4) - 1)))} конкурентов (правило отбора), SV ≥ ${fmtN(tr.minSv)}.</p>` : ""}</div></div>`;
  }
  function drawTraffic(container, R) {
    const tr = R.traffic; if (!tr.cluster?.length) return;
    const top = tr.cluster.slice(0, 15);
    mkChart(container, "ch-kw", { type: "bar", desc: "Что это: поисковый объём ключей кластера — запросов в месяц по Cerebro. Чем длиннее столбец, тем больше спроса даёт ключ.", data: { labels: top.map((k) => k.phrase), datasets: [{ label: "SV/мес", data: top.map((k) => k.sv), backgroundColor: series()[0], borderRadius: 4, barPercentage: .7 }] },
      options: { indexAxis: "y", plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => "SV: " + fmtN(c.parsed.x) + " запросов/мес" } } }, scales: { x: { grid, ticks: { callback: (v) => fmtN(v) } }, y: { grid: { display: false }, ticks: { autoSkip: false, font: { size: 11 } } } } } });
  }

  /** Кто именно продаёт в нише: своя марка Amazon или чужой бренд-вендор, и насколько он велик (spec 016). */
  const AZ_LEVEL = { own: ["fail", "собственная марка Amazon"], dominant: ["fail", "вендор доминирует"], watch: ["warn", "смотрите внимательно"], normal: ["", "обычные конкуренты"], unknown: ["warn", "отмечено вручную"] };
  function amazonBlock(R) {
    const az = R.amazon; if (!az?.present) return "";
    const [cls, label] = AZ_LEVEL[az.level] || ["", ""];
    const pct = (x) => fmtPct(x, 1);
    const verdictLine = az.blocks ? "это решающий гейт: вердикт No-Go"
      : az.level === "watch" ? "вердикт не блокируется, но за этим брендом стоит следить"
      : az.level === "normal" ? "на вердикт не влияет — это обычные конкуренты"
      : "учитывается в общей картине (1e, scorecard, чеклист)";
    const why = az.level === "own" ? `Amazon продаёт <b>свою марку</b> (${esc(az.ownBrands.map((b) => b.brand).join(", "))}) — против неё не заходят ни при какой доле.`
      : az.level === "unknown" ? "Отмечено вручную в чеклисте — конкретных листингов в Xray нет, проверьте выдачу сами."
      : `Amazon продаёт чужие бренды (вендоры). Решает доля рынка: до ${pct(az.watchAt)} — обычный конкурент, ${pct(az.watchAt)}–${pct(az.blockAt)} — смотреть внимательно, выше ${pct(az.blockAt)} — No-Go.`;
    const trend = (t) => (!t ? '<span class="muted">тренд не посчитан — нужен POE</span>'
      : `${t.dir === "up" ? "растёт" : t.dir === "down" ? "сжимается" : "держится"} · клики ${pct(t.t360 ?? t.t180)} ${t.period === "T180" ? "за 180 дней" : "за год"} → ${pct(t.t90)} за 90 дней`);
    const vendorRows = az.vendors.map((v) => `<tr><td>${esc(v.brand)}</td><td class="num">${pct(v.share)}</td><td class="num">${fmtN(v.listings)}</td><td class="num">${fmtK(v.revenue)}</td><td>${trend(v.trend)}</td></tr>`).join("");
    const vendorTable = az.vendors.length ? `<div class="tablewrap" style="margin-top:.4rem"><table class="amztable"><thead><tr><th>Бренд, который продаёт Amazon</th><th class="num">Доля ниши</th><th class="num">Листингов</th><th class="num">Выручка</th><th>Тренд</th></tr></thead><tbody>${vendorRows}</tbody></table></div>` : "";
    const listRows = az.listings.map((l) => `<tr><td><a href="${esc(l.url || "https://www.amazon.com/dp/" + l.asin)}" target="_blank" rel="noopener">${esc(l.asin)}</a>${l.title ? `<br><small class="muted">${esc(String(l.title).slice(0, 80))}</small>` : ""}</td><td>${esc(l.brand || "—")}</td><td class="num">${fmtMoney(l.price, 2)}</td><td class="num">${fmtK(l.revenue)}</td><td class="num">${pct(l.share)}</td><td class="num">${fmtN(l.reviews)}</td><td>${l.by === "seller" ? "продавец" : "отгрузка"}</td></tr>`).join("");
    const listTable = az.listings.length ? `<div class="tablewrap" style="max-height:320px;overflow:auto;margin-top:.4rem"><table class="amztable"><thead><tr><th>ASIN</th><th>Бренд</th><th class="num">Цена</th><th class="num">Выручка</th><th class="num">Доля ниши</th><th class="num">Отзывы</th><th>Признак</th></tr></thead><tbody>${listRows}</tbody></table></div>` : "";
    return `<div class="notice ${cls}" style="margin-top:.6rem"><b>Amazon продаёт сам ${esc(az.scopeLabel)} — ${esc(label)}</b>: ${verdictLine}. ${why}
      ${az.count ? `Листингов в отчёте: ${fmtN(az.count)}${isNum(az.revenueShare) ? `, вместе ${pct(az.revenueShare)} выручки` : ""}.` : ""} Пороги и область меняются во вкладке «Пороги» → «Amazon как продавец».</div>${vendorTable}${listTable}`;
  }

  function secCompetitors(A, R) {
    const comp = R.competition;
    if (!comp.source && bandOf(R)) return `<h2>Конкурентная карта${bandChip(R, "band")}</h2><div class="empty">В ценовом диапазоне ${esc(R.priceBand.label)} — ${fmtN(R.priceBand.inCount)} из ${fmtN(R.priceBand.totalCount)} листингов: этого мало, чтобы считать доли брендов и барьер отзывов. Расширьте диапазон в панели (раздел 5) или сбросьте его.</div>`;
    if (!comp.source) return `<h2>Конкуренты</h2><div class="empty">Загрузите Xray (или POE) — доли брендов, барьер отзывов, топ-20 ASIN.</div>`;
    const my = new Set((A.inputs.myAsins || []).map((s) => s.toUpperCase())); const myBrand = (A.inputs.myBrand || "").toLowerCase();
    const xr = A.aggregates?.xray?.asins; const poe = A.aggregates?.poe?.asinMetrics;
    let rows = "";
    if (xr?.length) {
      const ex = new Set((A.inputs.excludedBrands || []).map((b) => b.toLowerCase()));
      const top = xr.filter((a) => !ex.has(a.brand.toLowerCase()) && inBandR(a.price, bandOf(R))).sort((a, b) => (b.asinRevenue ?? 0) - (a.asinRevenue ?? 0)).slice(0, 20);
      rows = `<thead><tr><th>#</th><th>Бренд</th><th>ASIN / товар</th><th class="num">Цена</th><th class="num">Продажи</th><th class="num">Выручка</th><th class="num">Отзывы</th><th class="num">★</th><th>Создан</th></tr></thead><tbody>` +
        top.map((a, i) => `<tr class="${my.has(a.asin) || (myBrand && a.brand.toLowerCase() === myBrand) ? "mine" : ""} ${i === 0 ? "leader" : ""}"><td>${i + 1}</td><td>${esc(a.brand)}</td><td><a href="${esc(a.url)}" target="_blank" rel="noopener">${a.asin}</a><br><small class="muted">${esc(a.title.slice(0, 70))}</small></td><td class="num">${fmtMoney(a.price, 2)}</td><td class="num">${fmtN(a.asinSales)}</td><td class="num">${fmtK(a.asinRevenue)}</td><td class="num">${fmtN(a.reviews)}</td><td class="num">${isNum(a.rating) ? a.rating.toFixed(1) : "—"}</td><td>${esc(a.creationDate || "—")}</td></tr>`).join("") + "</tbody>";
    } else if (poe?.length) {
      rows = `<thead><tr><th>#</th><th>Бренд</th><th>ASIN / товар</th><th class="num">Цена</th><th class="num">Click share</th><th class="num" title="POE считает только отзывы с текстом — в Xray (все оценки) число больше">Отзывы с текстом</th><th class="num">★</th><th title="В POE это может быть дата всей вариации, а не конкретного ASIN">Запуск (вариации)</th></tr></thead><tbody>` +
        poe.filter((a) => inBandR(a.price, bandOf(R))).slice(0, 20).map((a, i) => `<tr class="${my.has(a.asin) || (myBrand && a.brand.toLowerCase() === myBrand) ? "mine" : ""} ${i === 0 ? "leader" : ""}"><td>${i + 1}</td><td>${esc(a.brand)}</td><td><a href="https://www.amazon.com/dp/${a.asin}" target="_blank" rel="noopener">${a.asin}</a><br><small class="muted">${esc(a.title.slice(0, 70))}</small></td><td class="num">${fmtMoney(a.price, 2)}</td><td class="num">${fmtPct(a.clickShareT360 ?? a.clickShareT180, 1)}</td><td class="num">${fmtN(a.reviews)}</td><td class="num">${isNum(a.rating) ? a.rating.toFixed(1) : "—"}</td><td>${esc(a.launchDate || "—")}</td></tr>`).join("") + "</tbody>";
    }
    const rb = comp.reviewBarrier;
    const cont = comp.contaminationCandidates?.length ? `<div class="notice" style="margin-top:.6rem">Возможная cross-category contamination (бренды из Xray, которых нет в POE): ${comp.contaminationCandidates.slice(0, 8).map((c) => `<b>${esc(c.brand)}</b> (${fmtPct(c.share)})`).join(", ")} — проверьте и исключите в панели «Исключить бренды».</div>` : "";
    const pb = bandOf(R), wh = pb?.whole;
    const cmpTile = (k, inBandVal, wholeVal) => `<div class="tile"><div class="k">${k}</div><div class="v">${inBandVal}</div><div class="s">во всей нише: <b>${wholeVal}</b></div></div>`;
    const cmp = wh ? `<h4 style="margin:.8rem 0 0">В диапазоне ${esc(pb.label)} против всей ниши</h4><div class="bandcmp">
        ${cmpTile("Доля лидера", fmtPct(comp.topBrandShare, 1), `${fmtPct(wh.topBrandShare, 1)}${wh.topBrand && wh.topBrand !== comp.topBrand ? " (" + esc(wh.topBrand) + ")" : ""}`)}
        ${cmpTile("Топ-5 брендов", fmtPct(comp.top5Share), fmtPct(wh.top5Share))}
        ${cmpTile("Медиана цены", fmtMoney(R.criterion1.items["1b"].value, 2), fmtMoney(wh.priceMedian, 2))}
        ${cmpTile("Отзывы (ср. / мед.)", `${fmtN(rb.avg)} / ${fmtN(rb.median)}`, `${fmtN(wh.reviewsAvg)} / ${fmtN(wh.reviewsMedian)}`)}
      </div>` : "";
    const az = R.amazon; const azChip = az?.present ? `<span class="chip ${az.blocks ? "fail" : "warn"}" title="${esc(az.blocks ? "Порог «Amazon как продавец»: однозначно No-Go. Область: " + az.scopeLabel : "Порог «Amazon как продавец»: учитывается в общей картине (1e, scorecard). Область: " + az.scopeLabel)}${az.note ? ". " + esc(az.note) : ""}">Amazon продаёт сам${az.scope === "band" ? " в диапазоне" : " в нише"}${az.count ? ` · ${az.count} ASIN` : ""}${isNum(az.revenueShare) ? ` · ${fmtPct(az.revenueShare)} выручки` : ""}${az.blocks ? " · No-Go" : ""}</span>` : "";
    const azBlock = amazonBlock(R);
    const inc = comp.incumbent ? '<span class="chip ok has-tip" data-tip="Галочка «Оценивать как новый вход» снята: ваш бренд убран из метрик концентрации и из планки отзывов — барьер создают чужие. В размере рынка ваша выручка осталась.">вы уже в нише</span>' : "";
    const ownBlock = !comp.own ? "" : `<div class="tiles" style="margin-top:.6rem">
        <div class="tile ok"><div class="k">Мои листинги в нише</div><div class="v">${fmtN(comp.own.listings)}</div><div class="s">${esc(comp.own.brands.join(", ") || "—")}</div></div>
        <div class="tile ok"><div class="k">Моя выручка</div><div class="v">${fmtK(comp.own.revenue)}</div><div class="s">${fmtPct(comp.own.share, 1)} ниши${comp.incumbent ? " · в метрики конкурентов не входит" : " · сейчас считается как у конкурента"}</div></div>
        <div class="tile ok"><div class="k">Мои отзывы</div><div class="v">${fmtN(comp.own.reviewsMax)}</div><div class="s">медиана ${fmtN(comp.own.reviewsMedian)} · это мой актив, а не барьер</div></div>
        <div class="tile ok"><div class="k">Моя цена</div><div class="v">${fmtMoney(comp.own.priceMedian, 2)}</div><div class="s">медиана моих листингов</div></div>
      </div>`;
    return `<h2>Конкурентная карта${bandChip(R, "band")} <span class="chip ${comp.dominant ? "fail" : "ok"}">${comp.dominant ? "доминирующий бренд" : "без доминации"}</span>${azChip}${inc}</h2>${marketStructureBlock(R)}${azBlock}${ownBlock}
      <div class="tiles">
        <div class="tile ${comp.dominant ? "fail" : "ok"}"><div class="k">Лидер${comp.incumbent ? " (без меня)" : ""}</div><div class="v">${esc(comp.topBrand || "—")}</div><div class="s">${fmtPct(comp.topBrandShare, 1)} ${comp.source === "xray" ? "выручки" : "кликов"}</div></div>
        ${(() => { const eff = R.reviewBarrierEffective, tier = eff?.tier ?? rb.tier, cohort = eff?.basis === "cohort";
          const word = tier === "moat" ? (cohort ? "новички входили с большим числом отзывов" : "> 2000 — практически непробиваем")
            : tier === "medium" ? (cohort ? "вход стоил заметного числа отзывов" : "500–2000 — нужен дифференциатор + Vine")
            : tier === "breakable" ? (cohort ? "новички входили с малым числом отзывов" : "< 500 — пробиваемый ров") : "—";
          const basis = cohort ? `у вошедших недавно — медиана ${fmtN(eff.cohortReviewMedian)}` : "когорты новичков нет — опровергнуть вывод нечем";
          return `<div class="tile ${tier === "moat" ? "fail" : tier === "medium" ? "warn" : "ok"}"><div class="k">Отзывов у лидера</div><div class="v">${fmtN(rb.leaderReviews)}</div><div class="s">${esc(word)} · ${esc(basis)}</div></div>`; })()}
        <div class="tile"><div class="k">Игроков с ≥100 отзывов</div><div class="v">${fmtN(comp.playersOver100)}</div><div class="s">брендов с долей > 10 %: ${fmtN(comp.brandsOver10pct)}</div></div>
        <div class="tile"><div class="k">Топ-5 / топ-10 / топ-20</div><div class="v">${fmtPct(comp.top5Share)}</div><div class="s">${fmtPct(comp.top10Share)} / ${fmtPct(comp.top20Share)}</div></div>
        ${isNum(comp.lethargyRevenueShare) ? `<div class="tile"><div class="k">Деньги у летаргичных</div><div class="v">${fmtPct(comp.lethargyRevenueShare)}</div><div class="s">выручки у марок, чьи отзывы обгоняют продажи</div></div>` : ""}
      </div>${cmp}
      <div class="stack" style="margin-top:.8rem"><div class="chartbox tall"><canvas id="ch-brands"></canvas></div>
      <div class="tablewrap" style="max-height:420px;overflow:auto"><table>${rows}</table></div></div>${lethargyTable(comp)}${cont}
      ${my.size || myBrand ? `<p class="muted" style="font-size:.8rem">Строки, подсвеченные жёлтым — ваш бренд или ASIN. ${comp.incumbent ? "Галочка «Оценивать как новый вход» снята: в долях брендов, топ-5 и планке отзывов вашего бренда нет — там только чужие. Размер рынка считается по всей нише, включая вашу выручку." : "Галочка «Оценивать как новый вход» стоит: ваш бренд считается обычным конкурентом — это сценарий «как если бы мы заходили с нуля». Снимите её, если оцениваете расширение внутри своей ниши."}</p>` : ""}`;
  }
  /** Один вывод о структуре рынка (spec 020) и числа под ним. Без отчёта с историей вывода нет. */
  const MS_CLS = { room: "ok", fragmented: "warn", consolidating: "fail", shrinking: "fail", growing_flat: "", steady: "" };
  function marketStructureBlock(R) {
    const m = R.marketStructure; if (!m) return "";
    if (!m.verdict) return `<p class="muted" style="font-size:.8rem;margin-top:.6rem">${esc(m.note || "")}</p>`;
    const pct = (v) => (isNum(v) ? `${v > 0 ? "+" : "\u2212"}${fmtN(Math.abs(v) * 100, 1)} п.п.` : "\u2014");
    return `<div class="notice ${MS_CLS[m.verdict] || "info"}" style="margin-top:.7rem">
      <b>Структура рынка:</b> ${esc(m.text)}
      <div class="muted" style="margin-top:.3rem">${esc(m.demandDirection.label)} ${fmtPct(m.demandDirection.value, 0)} за год ·
      ${esc(m.concentrationDirection.label)}: ${m.concentrationDirection.proxy
        ? `${esc(m.concentrationDirection.proxyOf)} ${fmtN(m.concentrationDirection.now)} против ${fmtN(m.concentrationDirection.yearAgo)} год назад`
        : `доля топ-5 ${fmtPct(m.concentrationDirection.now, 0)} против ${fmtPct(m.concentrationDirection.yearAgo, 0)} год назад (${pct(m.concentrationDirection.value)})`}${
        isNum(m.concentrationLevel) ? ` · уровень концентрации сейчас ${fmtN(Math.round(m.concentrationLevel))}` : ""}</div>${
        m.concentrationDirection.proxy ? `<div class="muted" style="font-size:.8rem">Направление взято по ${esc(m.concentrationDirection.proxyOf)}, а не по доле кликов: ${esc(m.concentrationDirection.reason)}.</div>` : ""}</div>`;
  }

  /** Состояние брендов (spec 019): отзывы — накопленный за годы запас, выручка — текущий месяц.
   *  Расхождение и есть летаргия: марка, которую когда-то покупали все, а теперь нет. Решений не меняет. */
  const LETH_LABEL = { giant: ["спящий гигант", "ok"], tired: ["подустал", ""], efficient: ["эффективен", "warn"], normal: ["в норме", ""] };
  function lethargyTable(comp) {
    const top = (comp.brands || []).filter((b) => b.lethargy !== null && b.lethargy !== undefined).slice(0, 10);
    if (!top.length) {
      return comp.source === "xray" && comp.brands?.length
        ? `<p class="muted" style="font-size:.8rem;margin-top:.6rem">Состояние брендов не посчитано: ни у одного листинга ниши нет отзывов, а без них доли отзывов не существует.</p>`
        : "";
    }
    const rows = top.map((b) => {
      const [name, cls] = LETH_LABEL[b.lethargyLabel] || ["—", ""];
      return `<tr><td>${esc(b.brand)}</td><td class="num">${fmtPct(b.share, 1)}</td><td class="num">${fmtPct(b.reviewsShare, 1)}</td><td class="num">${fmtN(b.lethargy, 2)}</td><td><span class="chip ${cls}">${name}</span></td></tr>`;
    }).join("");
    return `<h4 style="margin:.9rem 0 .3rem">Состояние брендов</h4>
      <div class="tablewrap"><table class="lethtable"><thead><tr><th>Бренд</th><th class="num">Доля выручки</th><th class="num">Доля отзывов</th><th class="num">Летаргия</th><th>Состояние</th></tr></thead><tbody>${rows}</tbody></table></div>
      <p class="muted" style="font-size:.8rem">Зелёным — марки, которые легче подвинуть: отзывов у них много, а текущих денег мало. Жёлтым — те, кто продаёт больше, чем обещает их запас отзывов. На вердикт и на статусы критериев это не влияет: показатель описывает конкурента, а не оценивает нишу.</p>`;
  }

  function drawCompetitors(container, R) {
    const top = R.competition.brands.slice(0, 10); if (!top.length) return;
    const [s1, s2] = series();
    mkChart(container, "ch-brands", { type: "bar", desc: "Что это: доля выручки ниши (по Xray) или доля кликов (по POE) у каждого бренда, в %. Выделенный столбец — доминирующий бренд, если его доля выше порога.", data: { labels: top.map((b) => b.brand), datasets: [{ label: R.competition.source === "xray" ? "Доля выручки" : "Click share", data: top.map((b) => b.share * 100), backgroundColor: top.map((b, i) => (i === 0 && R.competition.dominant ? s2 : s1)), borderRadius: 4, barPercentage: .7 }] },
      options: { indexAxis: "y", plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => fmtN(c.parsed.x, 1) + " %" } } }, scales: { x: { grid, ticks: { callback: (v) => v + " %" } }, y: { grid: { display: false } } } } });
  }

  function clickPriceBlock(R) {
    const cp = R.clickPrice; if (!cp) return "";
    const gap = (v) => (isNum(v) ? `${v > 0 ? "+" : "−"}${fmtPct(Math.abs(v))}` : "—"); const hot = (f) => (cp.flags.includes(f) ? "warn" : "");
    const warn = [];
    if (cp.flags.includes("avg")) warn.push(`обычная средняя ${fmtMoney(cp.simpleAvg, 2)} отличается на ${gap(cp.avgGap)}: её тянут товары, на которые почти не кликают`);
    if (cp.flags.includes("myPrice")) warn.push(`ваша цена ${fmtMoney(cp.myPrice, 2)} ${cp.myPriceGap > 0 ? "выше" : "ниже"} на ${fmtPct(Math.abs(cp.myPriceGap))} — проверьте, что это осознанное позиционирование`);
    if (cp.flags.includes("band")) warn.push(`выбранный ценовой диапазон ${cp.band.label} не включает цену, по которой кликают покупатели`);
    return `<div class="tiles" style="margin-bottom:.7rem">
      <div class="tile"><div class="k">Цена по кликам покупателей</div><div class="v">${fmtMoney(cp.value, 2)}</div><div class="s">взвешена долей кликов, ${fmtN(cp.n)} товаров POE</div></div>
      <div class="tile ${hot("avg")}"><div class="k">Обычная средняя / медиана</div><div class="v">${fmtMoney(cp.simpleAvg, 2)}</div><div class="s">медиана ${fmtMoney(cp.median, 2)} · средняя ${gap(cp.avgGap)} к цене по кликам</div></div>
      ${isNum(cp.reference) ? `<div class="tile ${hot("reference")}"><div class="k">Медиана проверенных (1b)</div><div class="v">${fmtMoney(cp.reference, 2)}</div><div class="s">${gap(cp.referenceGap)} к цене по кликам</div></div>` : ""}
      ${isNum(cp.myPrice) ? `<div class="tile ${hot("myPrice")}"><div class="k">Ваша цена</div><div class="v">${fmtMoney(cp.myPrice, 2)}</div><div class="s">${gap(cp.myPriceGap)} к цене по кликам</div></div>` : ""}
    </div>${warn.length ? `<div class="notice" style="margin-bottom:.7rem">${esc(warn.join("; "))}.</div>` : ""}<p class="muted" style="font-size:.8rem;margin-top:-.3rem">Цены POE — средние за ${R.poeInfo?.format === 2 ? "180" : "360"} дней, а не сегодняшние. Порог расхождения ${fmtPct(cp.gapLimit)}.</p>`;
  }
  /** spec 024: деньги по коридорам цен. Отвечает на вопрос, на который сегменты Entry/Mid/Premium не отвечают:
   *  те нарезаны по третям КОЛИЧЕСТВА товаров и по построению содержат примерно по трети листингов каждый. */
  function distBlock(R) {
    const d = R.priceDistribution; if (!d) return "";
    if (!d.bins.length) return `<h4>Деньги по коридорам цен</h4><p class="muted">Диаграммы нет: ${esc(d.reason || "нет данных")}.</p>`;
    const band = bandOf(R);
    const mark = band ? `<br>Ваш ценовой диапазон отмечен на диаграмме; сама она построена по всем листингам выгрузки.` : "";
    // Самый толстый коридор называется ВСЕГДА — это факт о рынке, а не поломка. Оговорка «дальше не
    // разбирается» появляется только за порогом (замер: 70 % — 3 ниши из 67, на 50–60 % это был бы шум).
    const top = d.top ? `Больше всего денег в коридоре <b>${fmtMoney(d.top.min, 0)}–${fmtMoney(d.top.max, 0)}</b> — ${fmtPct(d.top.share)} выручки ниши (${fmtN(d.top.items)} листингов).` : "";
    const deg = d.degenerate ? ` <b>На этом шаге распределение дальше не разбирается</b>: почти все деньги в одном коридоре.` : "";
    const edges = d.bins.filter((b) => b.edge);
    const sweep = edges.length
      ? `<br>${edges.map((b) => `${b === d.bins[0] ? "«и дешевле»" : "«и дороже»"}: сведено ${fmtN(b.edgeItems)} листингов на ${fmtMoney(b.edgeRevenue)}`).join("; ")} — границы под выбросы не растягиваются.`
      : "";
    return `<h4>Деньги по коридорам цен</h4><div class="chartbox short"><canvas id="ch-dist"></canvas></div>
      <p class="muted" style="font-size:.8rem">${top}${deg} Шаг ${fmtMoney(d.step, 0)}, ${fmtN(d.items)} листингов выгрузки Xray, без сужения по цене.${sweep}${mark}</p>`;
  }

  /** spec 024: четыре числа, без которых верная цена выглядит опиской. Живой случай: средние цены по
   *  каждой характеристике $41–74, а цена конфигурации $29,99 — и ни одного объясняющего числа рядом.
   *  Все четыре БЕЗУСЛОВНЫ: сосредоточенность денег это норма («три аналога держат больше 30 %» —
   *  17 ниш из 18), и условное сообщение здесь не различало бы ничего. */
  function priceWhy(pc) {
    const parts = [];
    parts.push(`${fmtN(pc.analogs)} аналогов, совпадает ${esc(pc.matchWords || "—")} характеристик`);
    parts.push("медиана, <b>взвешенная выручкой</b> — не средняя цена");
    const c = pc.concentration;
    if (c) parts.push(`деньги группы сосредоточены: самый тяжёлый аналог держит ${fmtPct(c.topShare)} выручки и стоит ${fmtMoney(c.topPrice, 2)}` +
      (c.top3Count > 1 ? `, ${fmtN(c.top3Count)} самых тяжёлых — ${fmtPct(c.top3Share)}` : ""));
    return parts.join(" · ");
  }
  /** spec 028: чем является показанное число и почему оно иногда не двигается.
   *  Замер по группе аналогов: взвешенная медиана стоит на ОДНОМ листинге — том, где накопленная
   *  доля выручки переходит половину. Если он один держит больше половины денег группы, состав
   *  аналогов меняется, а цена нет, и человеку надо это сказать, иначе он крутит списки вхолостую.
   *  Ни одно из состояний не срабатывает всегда: на живых данных «один лидер» 7 ниш из 23,
   *  «стоят одинаково» 3, смягчение 2, обычный случай 11 — признак, срабатывающий всегда,
   *  не различал бы ничего (прецедент spec 024). */
  function priceState(pc) {
    if (pc.answerState === "relaxed" && (pc.relaxed || []).length) {
      const names = pc.relaxed.map((r) => r.name).join(", ");
      return `<span class="chip warn has-tip" data-tip="Под все выбранные характеристики аналогов не нашлось. Чтобы ориентир был по похожим товарам, а не по всей нише, из отбора убраны самые редкие характеристики — те, что встречаются у считаных листингов.">ориентир собран со смягчением</span> <span class="muted">не учтены: ${esc(names)}${isNum(pc.relaxedOf) ? ` (из ${fmtN(pc.relaxedOf)} характеристик)` : ""}</span>`;
    }
    if (pc.answerState === "pinned" && pc.pinned) {
      return `<span class="chip has-tip" data-tip="Цена — медиана, взвешенная выручкой: она стоит на том листинге, где накопленная доля денег переходит половину. Когда этот листинг один держит больше половины выручки группы, смена характеристики меняет состав аналогов, но не цену.">цену держит один лидер</span> <span class="muted">он даёт ${fmtPct(pc.pinned.share)} выручки группы и стоит ${fmtMoney(pc.pinned.price, 2)} — смена характеристики меняет состав аналогов, но не цену</span>`;
    }
    if (pc.answerState === "plateau" && isNum(pc.plateauShare)) {
      return `<span class="chip has-tip" data-tip="Цена не двигается по честной причине: аналоги стоят одинаково. Это ответ, а не отказ, и путать его со случаем «аналогов нет» нельзя.">все аналоги стоят одинаково</span> <span class="muted">${fmtPct(pc.plateauShare)} выручки группы приходится на ${fmtMoney(pc.market, 2)} — цена не двигается по честной причине</span>`;
    }
    return "";
  }
  /** spec 028: когда отбор не сошёлся и смягчать нечего — числа нет, и названо, ЧТО не сошлось.
   *  Два случая различаются: данных нет и такого сочетания на рынке нет — это разные новости. */
  function priceNoAnalogs(pc) {
    const why = pc.missReason === "no_data"
      ? "у листингов ниши не заполнены нужные характеристики — сравнивать не по чему"
      : pc.missReason === "no_such_combination"
        ? "таким сочетанием характеристик на рынке никто не торгует"
        : "";
    return `Под выбранное сочетание аналогов нет, и смягчить отбор нечем${why ? `: ${why}` : ""}. Цены здесь не будет: число по всей нише ответило бы не на тот вопрос. Поменяйте одно из значений — и ориентир появится.`;
  }

  function secPricing(A, R, o) {
    const ps = R.priceSegments; if (!ps) return R.clickPrice ? `<h2>Цена ниши</h2>${clickPriceBlock(R)}` : "";
    const pick = (sg) => (o?.static ? "" : ` <button type="button" class="seg-pick noprint" data-band-min="${sg.min}" data-band-max="${sg.max}" title="Считать конкурентов только в этом ценовом сегменте">выбрать</button>`);
    return `<h2>Ценовые сегменты${bandChip(R, "whole")}</h2>${clickPriceBlock(R)}<div class="two"><div class="chartbox short"><canvas id="ch-price"></canvas></div>
      <div class="tablewrap"><table><thead><tr><th>Сегмент</th><th class="num">Диапазон</th><th class="num">Доля товаров</th><th class="num">Доля ${ps.weightLabel === "revenue" ? "выручки" : "кликов"}</th></tr></thead><tbody>
      ${ps.segments.map((s) => `<tr class="${s.selected ? "seg-selected" : ""}"><td>${s.name}${s.selected ? ' <span class="chip band">выбран</span>' : ""}${pick(s)}</td><td class="num">${fmtMoney(s.min, 0)}–${fmtMoney(s.max, 0)}</td><td class="num">${fmtPct(s.itemsShare)}</td><td class="num">${fmtPct(s.weightShare)}</td></tr>`).join("")}</tbody></table>
      ${distBlock(R)}
      <p class="muted" style="font-size:.8rem">Сегмент с большой долей ${ps.weightLabel === "revenue" ? "выручки" : "кликов"} при малой доле товаров — недообслужен; проверяйте концентрацию бренда ВНУТРИ сегмента перед выбором цены${o?.static ? "" : " — кнопка «выбрать» сузит анализ конкурентов до этого сегмента"}.</p></div></div>`;
  }
  /** spec 024: выручка и число листингов по коридорам цен. Две оси намеренно: «много денег в коридоре»
   *  и «много товаров в коридоре» — разные вещи, и расхождение между ними и есть полезный сигнал. */
  function drawDistribution(container, R) {
    const d = R.priceDistribution; if (!d || !d.bins.length) return;
    const [s1, s2] = series();
    const band = bandOf(R);
    // Коридор анализа ОТМЕЧАЕТСЯ там, где он есть на самом деле: границы коридоров под него не подгоняются,
    // а диаграмма остаётся построенной по всей нише — фильтрация убрала бы ровно то, ради чего она делается.
    const inBand = (b) => Boolean(band) && (band.max === null || b.min < band.max) && (band.min === null || b.max > band.min);
    const label = (b, i) => (b.edge ? (i === 0 ? fmtMoney(b.max, 0) + " и дешевле" : fmtMoney(b.min, 0) + " и дороже") : fmtMoney(b.min, 0) + "–" + fmtMoney(b.max, 0));
    mkChart(container, "ch-dist", { type: "bar",
      desc: "Что это: сколько выручки ниши и сколько листингов приходится на каждый коридор цен. Шаг одинаковый, крайние коридоры вбирают хвосты. Если задан ценовой диапазон анализа, его коридоры выделены.",
      data: { labels: d.bins.map(label), datasets: [
        { label: "Выручка, $", data: d.bins.map((b) => b.revenue), backgroundColor: d.bins.map((b) => (inBand(b) ? s2 : s1)), borderRadius: 4, yAxisID: "y" },
        { label: "Листингов", data: d.bins.map((b) => b.items), type: "line", borderColor: s2, backgroundColor: s2, borderWidth: 2, pointRadius: 3, yAxisID: "y1" }] },
      options: { plugins: { tooltip: { callbacks: { label: (c) => (c.datasetIndex === 0
          ? "Выручка: " + fmtMoney(c.parsed.y) + (d.total ? " (" + fmtPct(c.parsed.y / d.total) + ")" : "")
          : "Листингов: " + fmtN(c.parsed.y)) } } },
        scales: { x: { grid: { display: false } },
          y: { grid, ticks: { callback: (v) => fmtMoney(v, 0) } },
          y1: { position: "right", grid: { display: false }, ticks: { precision: 0 } } } } });
  }

  function drawPricing(container, R) {
    drawDistribution(container, R); // spec 024: рядом с сегментами, не вместо них
    const ps = R.priceSegments; if (!ps) return; const [s1, s2] = series();
    mkChart(container, "ch-price", { type: "bar", desc: "Что это: ценовые сегменты ниши — доля товаров и доля выручки (или кликов) в каждом коридоре цен, в %. Доля выручки выше доли товаров — сегмент недообслужен.", data: { labels: ps.segments.map((s) => `${s.name} (${fmtMoney(s.min)}–${fmtMoney(s.max)})`), datasets: [
      { label: "Доля товаров", data: ps.segments.map((s) => s.itemsShare * 100), backgroundColor: s1, borderRadius: 4 },
      { label: ps.weightLabel === "revenue" ? "Доля выручки" : "Доля кликов", data: ps.segments.map((s) => s.weightShare * 100), backgroundColor: s2, borderRadius: 4 }] },
      options: { plugins: { tooltip: { callbacks: { label: (c) => c.dataset.label + ": " + fmtN(c.parsed.y, 1) + " %" } } }, scales: { x: { grid: { display: false } }, y: { grid, ticks: { callback: (v) => v + " %" } } } } });
  }

  function secTrend(A, R) {
    const tr = A.aggregates?.poe?.trends; if (!tr?.length) return "";
    const g = R.criterion1.items["1g"];
    // spec 026: статус решает доля истории в просадках, рядом — глубина и период.
    // Одна величина решает, две объясняют (приём spec 019). Период не выдумывается, когда просадок нет.
    const e = g.extra;
    const t = (k, v, s2) => `<div class="tile"><div class="k">${k}</div><div class="v">${v}</div><div class="s">${s2 || ""}</div></div>`;
    // spec 032: у нового формата Amazon ряд МЕСЯЧНЫЙ — длительность называется в месяцах, точка графика — месяц.
    const monthly = R.poeInfo?.periods?.trendStep === "month";
    if (monthly) {
      const mt = !e ? "" : `<div class="tiles" style="margin-bottom:.7rem">
        ${t("Слабых месяцев из 12", fmtN(e.downMonths), `ниже ${fmtPct(e.lowOf)} обычного спроса${e.dips > 1 ? ` · просадок ${fmtN(e.dips)}` : ""}`)}
        ${t("Средняя глубина просадок", e.dips ? "−" + fmtPct(e.depth) : "—", e.dips ? `обычный уровень ${fmtN(Math.round(e.normal))} запросов в месяц` : "просадок нет")}
        ${t("Период просадки", e.monthsLabel ? esc(e.monthsLabel) : "—", e.dips ? `самая длинная ${fmtN(e.longest)} мес.` : "просадок нет")}
      </div>`;
      return `<h2>Сезонность и тренд (Amazon, ${tr.length} мес., по месяцам)${bandChip(R, "whole")} <span class="chip ${g.status}">${e ? `слабых месяцев ${fmtN(e.downMonths)} из 12` : "нет данных"}</span></h2>
      ${mt}
      <div class="charts2"><div><h4>Поисковый объём, мес.</h4><div class="chartbox short"><canvas id="ch-sv"></canvas></div></div>
      <div><h4>Топ-5 брендов, click share</h4><div class="chartbox short"><canvas id="ch-top5"></canvas></div></div>
      <div><h4>Средняя цена, $</h4><div class="chartbox short"><canvas id="ch-pr"></canvas></div></div></div>
      <p class="muted" style="font-size:.8rem">${esc(g.note || "")}. Новый формат Amazon даёт тренды по месяцам: сезонность судится по двенадцати последним месяцам и грубее недельной.</p>`;
    }
    const seasonTiles = !e ? "" : `<div class="tiles" style="margin-bottom:.7rem">
        ${t("Доля года ниже обычного спроса", fmtPct(e.downShare), `${fmtN(e.downWeeks)} нед. из ${fmtN(e.weeks)}${e.dips > 1 ? ` · просадок ${fmtN(e.dips)}` : ""}`)}
        ${t("Средняя глубина просадок", e.dips ? "−" + fmtPct(e.depth) : "—", e.dips ? `обычный уровень ${fmtN(Math.round(e.normal))} запросов в неделю` : "просадок нет")}
        ${t("Период просадки", e.monthsLabel ? esc(e.monthsLabel) : "—", e.dips ? `самая длинная ${fmtN(e.longest)} нед.` : "просадок нет")}
      </div>`;
    return `<h2>Сезонность и тренд (POE, ${tr.length} недель)${bandChip(R, "whole")} <span class="chip ${g.status}">ниже обычного ${fmtPct(g.value)} года</span></h2>
      ${seasonTiles}
      <div class="charts2"><div><h4>Поисковый объём, нед.</h4><div class="chartbox short"><canvas id="ch-sv"></canvas></div></div>
      <div><h4>Топ-5 брендов, click share</h4><div class="chartbox short"><canvas id="ch-top5"></canvas></div></div>
      <div><h4>Средняя цена, $</h4><div class="chartbox short"><canvas id="ch-pr"></canvas></div></div></div>
      <p class="muted" style="font-size:.8rem">${esc(g.note || "")}. Amazon SV приоритетнее Google Trends.</p>`;
  }
  function drawTrend(container, A) {
    const tr = A.aggregates?.poe?.trends; if (!tr?.length) return; const [s1, s2, s3] = series();
    const step = A.results?.poeInfo?.periods?.trendStep === "month" ? ["по месяцам", "в месяц"] : ["по неделям", "в неделю"]; // spec 032: шаг ряда назван, месячная точка не выдаётся за неделю
    const labels = tr.map((t) => t.date.slice(2));
    const line = (id, data, color, fmt, desc) => mkChart(container, id, { type: "line", desc, data: { labels, datasets: [{ data, borderColor: color, backgroundColor: color, borderWidth: 2, pointRadius: 0, tension: .25 }] },
      options: { plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => fmt(c.parsed.y) } } }, scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 8 } }, y: { grid, ticks: { callback: fmt } } } } });
    line("ch-sv", tr.map((t) => t.sv), s1, (v) => fmtN(v), `Что это: поисковый объём ниши ${step[0]} (Amazon) — запросов ${step[1]}. Просадки показывают сезонность.`);
    line("ch-top5", tr.map((t) => (isNum(t.top5Brand) ? t.top5Brand * 100 : null)), s2, (v) => fmtN(v, 0) + " %", `Что это: доля кликов топ-5 брендов ${step[0]} (Amazon), в %. Рост — ниша концентрируется у лидеров.`);
    line("ch-pr", tr.map((t) => t.price), s3, (v) => fmtMoney(v, 0), `Что это: средняя цена товаров ниши ${step[0]} (Amazon), в $.`);
  }

  function secStructure(A, R) {
    // spec 032: у нового формата Amazon готовых значений нет — они выведены из месячных точек и помечены.
    if (R.poeInfo?.format === 2) {
      const S = R.poeInfo.stats || {};
      const F2 = [["productCount", "Товары"], ["brandCount", "Бренды"], ["sellerCount", "Продавцы"], ["avgReviewCount", "Средн. отзывов"], ["avgRating", "Средн. рейтинг"], ["top5Brands", "Топ-5 брендов, click %"], ["top5Products", "Топ-5 продуктов, click %"], ["top20Products", "Топ-20 продуктов, click %"], ["avgPrice", "Средняя цена, $"]].filter(([k]) => S[k]);
      if (!F2.length) return "";
      const f2 = (k, v) => (!isNum(v) ? "—" : /^top/.test(k) ? fmtPct(v, 0) : k === "avgPrice" ? fmtMoney(v, 2) : fmtN(v, k === "avgRating" ? 2 : 0));
      const d2 = (a, b) => (isNum(a) && isNum(b) && b !== 0 ? `<small class="muted">(${a > b ? "+" : ""}${fmtN(((a - b) / b) * 100)} %)</small>` : "");
      return `<h2>Структура ниши: сейчас / квартал назад / год назад</h2><div class="tablewrap"><table><thead><tr><th>Показатель</th><th class="num">Сейчас</th><th class="num">Квартал назад</th><th class="num">Год назад</th></tr></thead><tbody>
      ${F2.map(([k, n]) => `<tr><td>${n}</td><td class="num"><b>${f2(k, S[k].current)}</b></td><td class="num">${f2(k, S[k].qoq)} ${d2(S[k].current, S[k].qoq)}</td><td class="num">${f2(k, S[k].yoy)} ${d2(S[k].current, S[k].yoy)}</td></tr>`).join("")}</tbody></table></div>
      <p class="muted" style="font-size:.8rem">Выведено из месячных точек Amazon${R.poeInfo.merged ? " объединённого рынка" : ""}: «сейчас» — последний месяц, «квартал назад» и «год назад» — месяцы ровно на 3 и 12 раньше. Числа успешных запусков, доли рекламируемых товаров и наличия на складе новый формат Amazon не сообщает.</p>`;
    }
    const lp = A.aggregates?.poe?.launchPotential; if (!lp) return "";
    const F = [["productCount", "Товары"], ["brandCount", "Бренды"], ["sellingPartnerCount", "Продавцы"], ["newProductsLaunchedT360", "Запусков за 360 дн"], ["successfulLaunchesT360", "Успешных запусков"], ["avgReviewCount", "Средн. отзывов"], ["avgReviewRating", "Средн. рейтинг"], ["sponsoredProductsPercentage", "Спонсорских, %"], ["top5BrandsClickShare", "Топ-5 брендов, click %"], ["top5ProductsClickShare", "Топ-5 продуктов, click %"], ["top20ProductsClickShare", "Топ-20 продуктов, click %"], ["avgProductPrice", "Средняя цена, $"], ["avgOOSRate", "OOS rate, %"], ["primeProductsPercentage", "Prime, %"]];
    const pct = (k) => /Percentage|ClickShare|OOSRate/.test(k);
    const f = (k, v) => (!isNum(v) ? "—" : pct(k) ? fmtPct(v, 0) : k === "avgProductPrice" ? fmtMoney(v, 2) : fmtN(v, k === "avgReviewRating" ? 2 : 0));
    const d = (a, b) => (isNum(a) && isNum(b) && b !== 0 ? `<small class="muted">(${a > b ? "+" : ""}${fmtN(((a - b) / b) * 100)} %)</small>` : "");
    return `<h2>Структура ниши: сейчас / квартал назад / год назад</h2><div class="tablewrap"><table><thead><tr><th>Показатель</th><th class="num">Сейчас</th><th class="num">Квартал назад</th><th class="num">Год назад</th></tr></thead><tbody>
      ${F.filter(([k]) => lp[k]).map(([k, n]) => `<tr><td>${n}</td><td class="num"><b>${f(k, lp[k].current)}</b></td><td class="num">${f(k, lp[k].qoq)} ${d(lp[k].current, lp[k].qoq)}</td><td class="num">${f(k, lp[k].yoy)} ${d(lp[k].current, lp[k].yoy)}</td></tr>`).join("")}</tbody></table></div>`;
  }

  /** spec 029: выбор товаров для сбора настоящих отзывов. Рисуется ТОЛЬКО в приложении:
   *  в публичную ссылку и автономный HTML эти кнопки не едут — это управление платной операцией,
   *  а не часть отчёта. Блок приходит готовым из app.js (o.reviewsPick), потому что состав карточек
   *  считает чистое ядро, а не разметка. */
  function reviewsPickBlock(o) {
    const P = o.reviewsPick; if (!P || o.static) return "";
    const money = (v) => "$" + Number(v || 0).toFixed(2);
    const why = { "покупают, но ругаются": "ok", "продаёт, а отзывов мало": "warn" };
    /** Причина рекомендации стоит В ТОМ ЖЕ столбце, что и ASIN, а не последним столбцом:
     *  последний столбец на узком экране уезжает за край, и подсветка оказывается невидимой —
     *  ровно это хозяин и увидел 2026-12-03. Класс строки — `rec`, он ОБЪЯВЛЕН в app.css;
     *  прежний `hl` в css не существовал, а тест этого не ловил, потому что jsdom css не применяет. */
    const row = (c) => {
      const rec = P.recommended[c.key];
      const covered = c.chosen && c.chosenMembers.length > 1;
      return `<tr class="${rec ? "rec" : ""}">
        <td><label class="row" style="gap:.4rem;align-items:center"><input type="checkbox" data-review-card="${esc(c.key)}" ${c.chosen ? "checked" : ""}>
          <span>${esc(c.representative)}</span></label>
          ${rec ? `<div style="margin:.25rem 0 .1rem">${rec.map((w) => `<span class="chip ${why[w] || ""}">${esc(w)}</span>`).join(" ")}</div>` : ""}
          ${c.size > 1 ? `<small class="muted has-tip" data-tip="Вариации одного товара отдают ОДНИ И ТЕ ЖЕ отзывы. Платим за товар один раз: в запрос уходит одна вариация, остальные получают её отзывы бесплатно.">вариация · всего вариаций ${fmtN(c.size)}${covered ? ` · выбрано ${fmtN(c.chosenMembers.length)}, платим за одну` : ""}</small>` : ""}</td>
        <td class="num">${c.rating === null ? "—" : fmtN(c.rating, 1)}</td>
        <td class="num">${fmtN(c.reviews)}</td>
        <td class="num">${fmtMoney(c.revenue, 0)}</td>
        <td class="num">${c.chosen ? fmtN(P.payable[c.key] || 0) : "—"}</td></tr>`;
    };
    const e = P.estimate;
    const over = P.quotaLeft !== null && e.usd > P.quotaLeft;
    // Общий переключатель: отметить все рекомендованные разом. Отмечен ровно тогда, когда выбраны
    // ВСЕ из них, — снял одну вручную, и он гаснет. Нечего рекомендовать — выключен, а не врёт галочкой.
    const recs = P.cards.filter((c) => P.recommended[c.key]);
    const allRec = recs.length > 0 && recs.every((c) => c.chosen);
    return `<div class="pricebox noprint" style="margin-top:.8rem"><h3>Собрать настоящие отзывы</h3>
      <p class="muted" style="font-size:.85rem">Сбор платный. ${fmtN(P.asins)} ASIN ниши — это ${fmtN(P.cards.length)} товаров: вариации одного товара отдают одни и те же отзывы, и платим мы за товар один раз. Рекомендованные подсвечены, и рядом сказано, почему.</p>
      <div class="row" style="gap:.6rem;flex-wrap:wrap;margin:.4rem 0">${[1, 2, 3, 4, 5].map((s) => `<label class="row" style="gap:.25rem"><input type="checkbox" data-review-star="${s}" ${P.ratings.includes(s) ? "checked" : ""}>${s}★</label>`).join("")}
        <label class="row" style="gap:.25rem"><span class="has-tip" data-tip="Сколько отзывов берём с одной вариации. В платный запрос уходит по одной вариации на товар, и она возвращает отзывы всех его вариаций сразу.">предел отзывов на вариацию</span> <input type="number" min="1" max="1000" step="1" value="${P.cap}" data-review-cap style="width:5rem"></label>
        <label class="row" style="gap:.25rem"><input type="checkbox" data-review-rec-all ${allRec ? "checked" : ""} ${recs.length ? "" : "disabled"}><span class="has-tip" data-tip="Отмечает разом все подсвеченные товары. Снятие убирает только их — то, что вы выбрали руками, остаётся. Сумма пересчитывается сразу и ни разу не обращается к платному сервису.">выделить рекомендованные (${fmtN(recs.length)})</span></label></div>
      <div class="tablewrap" id="reviews-scroll" style="max-height:22rem;overflow:auto"><table><thead><tr><th>Товар</th><th class="num">Оценка</th><th class="num">Отзывов</th><th class="num">Выручка</th><th class="num">Оплатим</th></tr></thead>
        <tbody>${P.cards.map(row).join("")}</tbody></table></div>
      <div class="cards" style="margin-top:.5rem"><div class="card"><h4>Верхняя граница расхода</h4><div class="big">${money(e.usd)}</div>
        <div class="muted">${esc(e.note)} Отзывов к оплате: ${fmtN(e.reviews)} по ${fmtN(e.cards)} товарам.</div></div>
        <div class="card has-tip" data-tip="Сколько ещё можно потратить у источника в этом месяце. Читается со счёта аккаунта и не стоит ни цента. Сумма сбора сравнивается именно с этим числом."><h4>Осталось в этом месяце</h4>
        <div class="big ${P.quotaLeft !== null && P.quotaLeft < e.usd ? "bad" : ""}">${P.quotaLeft === null ? "неизвестно" : money(P.quotaLeft)}</div>
        <div class="muted">${P.quota ? `потрачено ${money(P.quota.usedUsd)} из ${money(P.quota.capUsd)}` : "источник не сказал остаток — сбор это не запрещает, но следить за расходом придётся самому"}</div></div></div>
      ${over ? `<div class="notice" style="margin-top:.4rem"><span class="chip fail">не влезает в остаток месяца</span> осталось ${money(P.quotaLeft)} — снимите часть галочек или уменьшите предел</div>` : ""}
      <div class="row" style="margin-top:.5rem"><button data-action="reviews-collect" ${P.busy || !e.runnable || over ? "disabled" : ""}>${P.busy ? "Идёт сбор…" : `Собрать за ${money(e.usd)}`}</button>
        <span class="muted" style="font-size:.8rem">${P.busy ? "Кнопка заблокирована, пока сбор идёт: второе нажатие — это второй платёж." : "Деньги списываются только после подтверждения."}</span></div>
      ${P.busy ? `<div class="notice" id="reviews-status" style="margin-top:.4rem"><span class="chip pending">идёт</span> ${esc(P.busy.text || "сбор отзывов…")}</div>` : ""}</div>`;
  }

  /** ЧТО СОБРАНО — ТОЛЬКО ОБОБЩЁННО. Без этого блока вся платная операция бессмысленна:
   *  деньги списаны, а показать нечего — ровно это хозяин и увидел 2026-12-03.
   *  Сами тексты сюда НЕ едут: сервер отдаёт счётную картину, и это требование хозяина,
   *  а не удобство. Смысловое обобщение (о чём именно говорят) — второй выпуск, и пока
   *  его нет, блок обязан говорить это прямо, а не делать вид, что вопрос закрыт.
   *  В снимок (публичная ссылка, выгруженный HTML) блок не попадает вовсе. */
  function reviewsDigestBlock(o) {
    const D = o.reviewsData; if (!D || o.static) return "";
    const rows = D.digest || [];
    const fetches = (D.summary && D.summary.fetches) || [];
    if (!rows.length && !fetches.length) return "";
    const last = fetches[0];
    const when = last && (last.finished_at || last.started_at);
    const spent = last && last.actual_usd !== null && last.actual_usd !== undefined
      ? ` \u00b7 списано $${Number(last.actual_usd).toFixed(2)}` : "";
    const head = `<h3 style="margin-top:1rem">Собранные отзывы</h3>`;
    if (!rows.length) {
      const why = last && last.fail_reason ? `: ${esc(last.fail_reason)}` : "";
      return `${head}<div class="notice">Прогон ${last && last.status === "failed" ? "не удался" : "прошёл"}, но ни одного отзыва не сохранилось${why}.${when ? ` Последний сбор ${esc(String(when).slice(0, 10))}${spent}.` : ""}</div>`;
    }
    const total = rows.reduce((a, r) => a + r.n, 0);
    const text = rows.reduce((a, r) => a + r.with_text, 0);
    const ver = rows.reduce((a, r) => a + r.verified, 0);
    const avg = rows.reduce((a, r) => a + r.avg_rating * r.n, 0) / total;
    const low = rows.reduce((a, r) => a + r.r1 + r.r2, 0);
    const stars = (r) => [[5, r.r5], [4, r.r4], [3, r.r3], [2, r.r2], [1, r.r1]]
      .filter(([, n]) => n > 0).map(([s, n]) => `${s}\u2605 ${fmtN(n)}`).join(" \u00b7 ");
    const li = (r) => `<tr><td><a href="https://www.amazon.com/dp/${esc(r.asin)}" target="_blank" rel="noopener">${esc(r.asin)}</a>
        <br><small class="muted">с текстом ${fmtN(r.with_text)} \u00b7 подтверждённых покупок ${fmtN(r.verified)}</small></td>
      <td class="num">${fmtN(r.n)}</td>
      <td class="num">${r.avg_rating === null ? "—" : fmtN(r.avg_rating, 2)}</td>
      <td><small>${stars(r) || "—"}</small></td>
      <td><small class="muted">${r.first_at ? esc(r.first_at) + " \u2014 " + esc(r.last_at) : "—"}</small></td></tr>`;
    return `${head}
      <div class="cards"><div class="card"><h4>Собрано отзывов</h4><div class="big">${fmtN(total)}</div>
        <div class="muted">по ${fmtN(rows.length)} товарам${when ? ` \u00b7 последний сбор ${esc(String(when).slice(0, 10))}` : ""}${spent}</div></div>
        <div class="card has-tip" data-tip="Средняя по собранным отзывам, а не по всем оценкам товара: платим мы только за отзывы с текстом, и считаем по тому, что получили."><h4>Средняя оценка собранного</h4><div class="big">${fmtN(avg, 2)}</div>
        <div class="muted">недовольных (1\u2605 и 2\u2605) ${fmtN(low)} \u00b7 ${fmtN(total ? low / total * 100 : 0, 1)} %</div></div>
        <div class="card"><h4>С текстом</h4><div class="big">${fmtN(text)}</div>
        <div class="muted">подтверждённых покупок ${fmtN(ver)}</div></div></div>
      <div class="tablewrap" style="max-height:24rem;overflow:auto;margin-top:.6rem"><table><thead><tr><th>Товар</th><th class="num">Собрано</th><th class="num">Средняя</th><th>Оценки</th><th>Период</th></tr></thead>
        <tbody>${rows.map(li).join("")}</tbody></table></div>
      <p class="muted" style="font-size:.8rem">Показана счётная картина. Сами тексты отзывов лежат на сервере и в отчёт не едут — ни в публичную ссылку, ни в скачанный HTML. Разбор того, о чём именно пишут покупатели, в этот выпуск не входит: пока о содержании говорят только темы POE выше.</p>`;
  }


  /** Набор оценок словом (SC-003/FR-016): обобщение, посчитанное по 1–2★, НЕ картина по товару. */
  function ratingsScope(rs) {
    const a = [...new Set((rs || []).map(Number))].sort((x, y) => x - y);
    if (!a.length || a.length === 5) return "по всем оценкам";
    if (a.every((x) => x <= 2)) return "только по недовольным (" + a.join(", ") + "\u2605)";
    if (a.every((x) => x >= 4)) return "только по довольным (" + a.join(", ") + "\u2605)";
    return "по оценкам " + a.join(", ") + "\u2605";
  }

  const rvLabel = (raw) => (typeof RVLABELS !== "undefined" ? RVLABELS.label(raw) : String(raw || ""));
  const rvKnown = (raw) => (typeof RVLABELS !== "undefined" ? RVLABELS.known(raw) : true);

  /** Одна строка признака: название, упоминания, хвалят, ругают, доля недовольных. */
  /** Опознаватель строки признака. Таблиц на экране несколько (свод по нише и по каждому
   *  товару), и без приставки два раскрытия делили бы один и тот же ящик. */
  const rvSlug = (prefix, raw) => "rva-" + prefix + "-" + String(raw || "").replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase();

  function aspectRow(a, extra = "", prefix = "", share = null) {
    const bad = a.mentions ? a.negative / a.mentions : 0;
    const cls = bad >= 0.6 ? "fail" : bad >= 0.35 ? "warn" : "ok";
    const name = rvLabel(a.name_raw);
    // НЕЗНАКОМОЕ НАЗВАНИЕ ПОКАЗЫВАЕТСЯ ОДИН РАЗ И ПОМЕЧАЕТСЯ, А НЕ ДУБЛИРУЕТСЯ.
    // Прежняя редакция ставила оригинал в скобки именно тогда, когда перевода НЕТ, — а без
    // перевода `rvLabel` возвращает тот же оригинал, и на живых данных вышло «Leakage (Leakage)»
    // восемь раз подряд. Увидеть это можно было только нарисовав настоящими данными.
    const orig = rvKnown(a.name_raw) ? "" : ` <small class="muted">· без перевода</small>`;
    // НАЗВАНИЕ ПРИЗНАКА — КНОПКА К ОТЗЫВАМ ОБ ЭТОМ (правка владельца 2026-12-03). Текстов в
    // разметке по-прежнему нет: ящик пуст, пока человек не нажал, и наполняется из НАШЕЙ базы.
    const id = rvSlug(prefix || "x", a.name_raw);
    return `<tr><td><button type="button" class="linklike rv-aspect" data-rv="${id}" data-name="${esc(a.name_raw)}" title="показать собранные отзывы, где об этом пишут">${esc(name)}</button>${orig}${extra}</td>
      <td class="num">${fmtN(a.mentions)}</td>
      <td class="num">${fmtN(a.positive)}</td>
      <td class="num">${fmtN(a.negative)}</td>
      <td class="num"><b>${share === null ? "—" : fmtN(share * 100, 0) + " %"}</b></td>
      <td class="num"><span class="chip ${cls}">${fmtN(bad * 100, 0)} %</span></td></tr>
      <tr class="rv-aspect-row" id="${id}" hidden><td colspan="5"></td></tr>`;
  }

  // ДВЕ ДОЛИ С РАЗНЫМИ ЗНАМЕНАТЕЛЯМИ, И ЗАГОЛОВКИ ОБЯЗАНЫ ЭТО СКАЗАТЬ. «Доля всех жалоб»
  // сравнивает строки между собой (по ней и порядок), «ругают, % упоминаний» сравнивает строку
  // саму с собой. Прежде стояла только вторая, и три жалобы с её 43 % оказывались выше сорока
  // одной с её 26 % — ровно это владелец и увидел 2026-12-03.
  const ASPECT_HEAD = `<thead><tr><th>Признак</th><th class="num">Упоминаний</th><th class="num">Хвалят</th><th class="num">Ругают</th><th class="num">Доля всех жалоб</th><th class="num">Ругают, % упоминаний</th></tr></thead>`;

  /**
   * ОБОБЩЕНИЕ СОБРАННОГО (spec 030). Отвечает на вопрос, ради которого всё затевалось:
   * ЧТО сломано, у КАКОГО товара и КАК ЧАСТО.
   *
   * Признаки приходят ВМЕСТЕ С ОТЗЫВАМИ и уже оплачены; до этого выпуска они один раз пролетали
   * мимо экрана и исчезали навсегда. Считает их источник по ВСЕМУ товару, а не по тем отзывам,
   * за которые мы заплатили, — и это обязано быть написано, иначе число читается как наше.
   *
   * ТЕКСТОВ ОТЗЫВОВ ЗДЕСЬ НЕТ (SC-011): раздел числовой, тексты раскрываются только по явному
   * нажатию и только под утверждением, которое они подпирают. В снимок блок не едет вовсе.
   */
  function reviewsSummaryBlock(o) {
    const D = o.reviewsData; if (!D || o.static) return "";
    const rows = D.summaries || [];
    if (!rows.length) return "";
    const niche = D.niche || [];
    const ins = D.insights || [];

    const note = `<p class="muted" style="font-size:.8rem">Признаки считает источник по ВСЕМУ товару, а не только по оплаченным отзывам:
      у товара может быть собрано тридцать отзывов, а признаки посчитаны по сотням. Поэтому они и отвечают на вопрос «что сломано» —
      ни средняя оценка, ни темы POE этого не показывают.</p>`;

    const nicheTable = niche.length
      ? `<h4 style="margin-top:.8rem">По всей нише</h4>
         <div class="tablewrap"><table>${ASPECT_HEAD}<tbody>${niche.map((a) => aspectRow(
            { name_raw: a.nameRaw, mentions: a.mentions, positive: a.positive, negative: a.negative },
            a.cards === 1 ? ` <small class="muted">\u00b7 у одного товара</small>` : ` <small class="muted">\u00b7 товаров ${fmtN(a.cards)}</small>`,
            "niche", a.complaintShare ?? null,
          )).join("")}</tbody></table></div>`
      : `<div class="notice">Признаков по нише нет: источник не прислал ни одного разбора по признакам.</div>`;

    /**
     * РАЗБОР МОДЕЛЬЮ — ОДИН НА ВЕСЬ СБОР (правка владельца 2026-12-03: «потрібно узагальнення
     * по всім ревью одночасно, не потрібно на кожний товар»).
     *
     * Прежняя редакция ставила свою кнопку под каждым товаром: на нише из пяти товаров это пять
     * нажатий, пять расходов модели и пять списков, которые человек складывает в голове сам.
     * Вопрос же задаётся о НИШЕ — «что здесь ломается», — и отвечать на него по продавцам
     * по очереди значит не отвечать вовсе.
     *
     * ТАБЛИЦЫ ПРИЗНАКОВ ОСТАЮТСЯ КАК БЫЛИ: они считаны источником и к модели отношения не имеют.
     */
    const digestBlock = () => {
      const key = D.nicheKey || "";
      const mine = key ? ins.filter((x) => String(x.familyKey) === String(key)) : [];
      const collected = (D.digest || []).reduce((n, x) => n + (Number(x.n) || 0), 0);
      // УСТАРЕВАНИЕ СЧИТАЕТСЯ, А НЕ ХРАНИТСЯ (D11): отдельное поле «устарел» завело бы второе
      // место правды, и первый же пропущенный путь дал бы разбор, который выглядит свежим.
      const stale = mine.length && collected && Number(mine[0].reviewsUsed) !== collected;
      const btn = `<button type="button" class="btn small" data-action="reviews-digest">${mine.length ? "Разобрать заново" : "Разобрать все собранные отзывы"}</button>`;
      if (!mine.length) {
        return `<div class="rv-ins"><p class="muted" style="font-size:.85rem">Признак называет тему («Размер — ругают 39»), но не говорит, ЧТО именно не так. Разбор текстов отвечает на это словами, годными для технического задания — один вывод по всем ${fmtN(collected)} собранным отзывам сразу, а не по каждому товару отдельно.</p>${btn}</div>`;
      }
      const myScope = ratingsScope(mine[0].ratings);
      const sum = mine.filter((x) => x.kind === "summary");
      const rest = mine.filter((x) => x.kind !== "summary");
      const li = (x, i) => {
        const id = "rvt-ins-" + i;
        const ids = (x.reviewIds || []).join(",");
        // ТЕКСТОВ ЗДЕСЬ НЕТ ВООБЩЕ — ни скрытых, ни свёрнутых (ворота SC-011). Скрытый текст
        // лежит в разметке, находится поиском по странице и попадает в сохранённую копию:
        // «спрятано» и «отсутствует» — разные вещи, а правило требует второго.
        // Нажатие подтягивает тексты ИЗ НАШЕЙ БАЗЫ: платный источник при показе не трогается
        // никогда (FR-027b) — эти отзывы уже оплачены и лежат у нас.
        return `<li>${x.kind === "praise" ? "\u2795" : "\u2796"} ${esc(x.text)}
          <small class="muted">\u00b7 отзывов за выводом: ${fmtN(x.support)}</small>
          ${ids ? `<button type="button" class="linklike rv-open" data-rv="${id}" data-ids="${esc(ids)}">показать отзывы</button>
          <div class="rv-texts" id="${id}" hidden></div>` : ""}</li>`;
      };
      // СВЯЗНЫЙ ВЫВОД ИДЁТ ПЕРВЫМ, но каждая его фраза ТОЖЕ названа числом отзывов под ней:
      // гладкий абзац убедителен сам по себе, и именно поэтому он обязан быть проверяемым.
      const head = sum.length
        ? `<p class="rv-say-ru">${sum.map((x, i) => `${esc(x.text)} <button type="button" class="linklike rv-open" data-rv="rvt-sum-${i}" data-ids="${esc((x.reviewIds || []).join(","))}">${fmtN(x.support)} отз.</button><span class="rv-texts" id="rvt-sum-${i}" hidden></span>`).join(" ")}</p>`
        : `<p class="muted" style="font-size:.85rem">Связного вывода модель не дала — ни одна фраза не опиралась на существующие отзывы. Перечень ниже посчитан по тем же отзывам и остаётся в силе.</p>`;
      return `<div class="rv-ins"><h4>Общий вывод по собранным отзывам — ${esc(myScope)}, отзывов в разборе ${fmtN(mine[0].reviewsUsed)}</h4>
        ${stale ? `<div class="notice">Собранных отзывов стало ${fmtN(collected)}, а разбор посчитан по ${fmtN(mine[0].reviewsUsed)}. Прежний разбор оставлен на месте — он не стёрт, просто посчитан по другому составу.</div>` : ""}
        ${head}
        ${rest.length ? `<ul>${rest.map(li).join("")}</ul>` : ""}${btn}</div>`;
    };

    /**
     * РАЗДЕЛА «ПО ТОВАРАМ» БОЛЬШЕ НЕТ — решение владельца 2026-12-03, третья правка подряд в ту
     * же сторону: раздел отвечает на вопрос о НИШЕ, а не о каждом продавце по очереди.
     *
     * ЧТО УШЛО С ЭКРАНА ВМЕСТЕ С НИМ, НАЗВАНО ЗДЕСЬ, А НЕ ЗАБЫТО: отдельная таблица признаков
     * по каждому товару (свод по нише их складывает и показывает, у скольких товаров признак
     * встречен), число оценок и средняя по товару, разбивка по звёздам и сводка мнений источника
     * по-английски. Ни одно из этих чисел не участвует в расчётах и ни одно не уходит в ТЗ —
     * терялась бы только возможность посмотреть на товар поштучно.
     *
     * ДВА ФАКТА ИЗ НЕГО ОСТАЮТСЯ СТРОКОЙ, И ЭТО НЕ ВЕЖЛИВОСТЬ. Дата получения обобщения: товар
     * меняется, и число без даты через полгода врёт молча. Число товаров, по которым источник
     * признаков НЕ прислал: без него пустое место читается как «проблем нет», тогда как это
     * «данных нет» — ровно та подмена, против которой написана вся спецификация.
     */
    const dates = rows.map((r) => (r.fetched_at ? String(r.fetched_at).slice(0, 10) : "")).filter(Boolean).sort();
    const silent = rows.filter((r) => !(r.aspects || []).length).length;
    // ЗНАМЕНАТЕЛЬ НАЗВАН ЧИСЛОМ. Доля без него — это процент, который не от чего отсчитать:
    // «57 %» ничего не стоит, пока не сказано, что всего жалоб 72.
    const complaints = niche.reduce((a, x) => a + (x.negative || 0), 0);
    const foot = [
      `обобщение по ${fmtN(rows.length)} товарам`,
      complaints ? `жалоб всего ${fmtN(complaints)} — от них и считается доля` : "",
      dates.length ? (dates[0] === dates[dates.length - 1]
        ? `получено ${esc(dates[0])}` : `получено ${esc(dates[0])}…${esc(dates[dates.length - 1])}`) : "",
      silent ? `у ${fmtN(silent)} из них источник не прислал разбора по признакам` : "",
    ].filter(Boolean).join(" · ");

    return `<h3 style="margin-top:1rem">Что хвалят и что ругают</h3>
      <div class="rv-summary">${note}${digestBlock()}${nicheTable}
        <p class="muted" style="font-size:.8rem">${foot} · товар меняется, и число без даты через полгода врёт молча.</p>
        <p class="muted" style="font-size:.8rem">Тексты отзывов лежат на сервере и в отчёт не едут. Показать их можно только нажатием — и ровно те, на которых держится вывод или признак.</p>
      </div>`;
  }

  function secReviews(A, R, o = {}) {
    // ПОРЯДОК: СНАЧАЛА СБОР, ПОТОМ ЕГО РЕЗУЛЬТАТЫ (правка владельца 2026-12-03).
    // Раздел читается сверху вниз как действие и его последствие: выбрал товары и заплатил -
    // ниже видно, что получилось. Прежний порядок начинался с итогов сбора, которого человек
    // ещё не делал, и управление платной операцией оказывалось под ними.
    const pick = reviewsPickBlock(o) + reviewsDigestBlock(o) + reviewsSummaryBlock(o);
    const p = A.aggregates?.poe?.pdr; if (!p || (!p.negative.length && !p.positive.length)) return pick;
    const li = (t) => `<tr><td>${esc(t.topic)}</td><td class="num">${fmtN(t.pct, 1)} %</td><td class="muted"><small>${t.verbatims.map(esc).join(" · ")}</small></td></tr>`;
    return `<h2>Тональность отзывов (POE) <span class="chip fail">негатив</span><span class="chip ok">позитив</span></h2>
      <div class="chartbox tall"><canvas id="ch-rev"></canvas></div>
      <div class="two" style="margin-top:.8rem"><div class="tablewrap"><h4>Негатив — готовые ТЗ-требования</h4><table><tbody>${p.negative.map(li).join("")}</tbody></table></div>
      <div class="tablewrap"><h4>Позитив — что не сломать</h4><table><tbody>${p.positive.map(li).join("")}</tbody></table></div></div>
      ${p.returns?.length ? `<p class="muted" style="font-size:.8rem">Причины возвратов: ${p.returns.slice(0, 6).map((r) => `${esc(r.topic)} ${fmtN(r.pct, 1)} %`).join(" · ")}</p>` : ""}${pick}`;
  }
  function drawReviews(container, A) {
    const p = A.aggregates?.poe?.pdr; if (!p) return;
    const neg = p.negative.slice(0, 8), pos = p.positive.slice(0, 8);
    const labels = [...new Set([...neg.map((t) => t.topic), ...pos.map((t) => t.topic)])];
    const nm = Object.fromEntries(neg.map((t) => [t.topic, t.pct])), pm = Object.fromEntries(pos.map((t) => [t.topic, t.pct]));
    mkChart(container, "ch-rev", { type: "bar", desc: "Что это: темы отзывов ниши по POE — доля упоминаний темы среди негативных (влево) и позитивных (вправо) отзывов, в %.", data: { labels, datasets: [
      { label: "Негатив, % упоминаний", data: labels.map((l) => -(nm[l] || 0)), backgroundColor: cssVar("--neg"), borderRadius: 4, stack: "s" },
      { label: "Позитив, % упоминаний", data: labels.map((l) => pm[l] || 0), backgroundColor: cssVar("--pos"), borderRadius: 4, stack: "s" }] },
      options: { indexAxis: "y", plugins: { tooltip: { callbacks: { label: (c) => c.dataset.label + ": " + fmtN(Math.abs(c.parsed.x), 1) + " %" } } }, scales: { x: { grid, stacked: true, ticks: { callback: (v) => Math.abs(v) + " %" } }, y: { stacked: true, grid: { display: false }, ticks: { autoSkip: false } } } } });
  }


  // ---------- вход в нишу: трафик, новички, отзывы (spec 005) ----------
  const REACH_LABEL = { ok: "достижимо", warn: "на пределе", fail: "выше достигнутого", na: "нет данных" };
  const months = (v) => (!isNum(v) ? "—" : v === 0 ? "сразу" : v < 1 ? "меньше месяца" : fmtN(v, 1) + " мес");
  /** Почему продажи новичков пустые: «нет файла» и «файл не про эту нишу» — разные беды, а раньше обе назывались одинаково. */
  function noSalesWhy(R) {
    const ov = R.sourceOverlap;
    if (ov && ov.level === "none") return `ни один товар POE не найден в Xray (0 из ${fmtN(ov.poeTotal)}) — файлы от разных ниш`;
    if (ov && ov.level === "low") return `в Xray нашлось только ${fmtN(ov.hit)} из ${fmtN(ov.poeTotal)} товаров POE`;
    return "нужен Xray с продажами";
  }
  function secEntry(A, R) {
    const E = R.entry; if (!E || !E.available) return "";
    const per = E.salesPerClickPct, co = E.cohort, rc = E.reach, rv = E.reviews;
    const tile = (k, v, s2, cls = "") => `<div class="tile ${cls}"><div class="k">${k}</div><div class="v">${v}</div><div class="s">${s2 || ""}</div></div>`;
    const traffic = per.ok ? `<div class="tiles">
        ${tile("Продаж на 1 % кликов ниши", fmtN(per.median) + " шт/мес", `середина ниши ${fmtN(per.p25)}–${fmtN(per.p75)} · по ${fmtN(per.n)} товарам из обоих отчётов`)}
        ${rc.ok ? tile("Нужная доля кликов", fmtPct(rc.requiredShare, 1), `под цель ${fmtN(rc.targetMonthly)} шт/мес · разброс ${fmtPct(rc.requiredLow, 1)}–${fmtPct(rc.requiredHigh, 1)}`, rc.status) : tile("Нужная доля кликов", "—", esc(rc.reason || ""))}
        ${rc.ok ? tile("Товаров с такой долей", `${fmtN(rc.productsWithShare)} из ${fmtN(rc.productsTotal)}`, `лидер ${fmtPct(rc.leaderShare, 1)}${isNum(rc.bestNewcomerShare) ? " · лучший новичок " + fmtPct(rc.bestNewcomerShare, 1) : ""}`) : ""}
        ${rc.ok ? tile("Оценка", REACH_LABEL[rc.status], esc(rc.note) + (isNum(rc.okUpToPerDay) ? ` · «достижимо» до ${fmtN(rc.okUpToPerDay, 1)} шт/день${isNum(rc.warnUpToPerDay) ? `, «на пределе» до ${fmtN(rc.warnUpToPerDay, 1)}` : ""}` : ""), rc.status) : ""}
      </div>${(per.fallbackLong ?? per.fallbackT360) ? `<p class="muted" style="font-size:.8rem">У ${fmtN(per.fallbackLong ?? per.fallbackT360)} товар(ов) нет доли кликов за 90 дней — взята ${per.fallbackPeriod === "T180" ? "за 180 дней" : "годовая"}.</p>` : ""}`
      : `<div class="empty">Продажи на 1 % кликов не посчитаны: ${esc(per.reason || "нет данных")}.</div>`;
    const ex = co.excluded || {}; const exParts = [[ex.tooOld, "старше " + co.maxAgeMonths + " мес"], [ex.lowShare, "доля ниже равномерной"], [ex.tooYoung, "моложе " + co.minAgeMonths + " мес"], [ex.inherited, "унаследованные отзывы"], [ex.noDate, "нет даты"]].filter(([n]) => n).map(([n, l]) => `${fmtN(n)} — ${l}`);
    const revLabel = co.reviewsSource === "poe" ? "отзывов с текстом (POE)" : "всех оценок (Xray)";
    const cohort = co.population ? `<h3 style="margin-top:1rem">Новые участники <span class="chip ${co.ok ? "ok" : "na"}">${fmtN(co.size)} из ${fmtN(co.population)} товаров</span></h3>
      <p class="muted" style="font-size:.85rem">Кто вошёл в нишу за последние два года и уже заметен покупателям: возраст от ${co.minAgeMonths} до ${co.maxAgeMonths} месяцев и доля ${co.basis === "revenue" ? "выручки" : "кликов"} не ниже равномерной (${fmtPct(co.uniformShare, 1)}). Отсеяно: ${exParts.join("; ") || "никого"}.${co.ageFilterSkipped ? " Все листинги отчёта моложе ${co.minAgeMonths} месяцев — нижняя граница возраста не применялась." : ""}${co.ageFromPoe ? ` У ${fmtN(co.ageFromPoe)} товар(ов) возраст взят из POE — это может быть дата всей вариации.` : ""}${co.inheritedChecked ? "" : " Проверка на унаследованные отзывы не выполнена — нужны продажи из Xray."}</p>
      ${co.ok ? `<div class="tiles">
        ${tile("Продажи новичков", isNum(co.salesMedian) ? fmtN(co.salesMedian) + " шт/мес" : "—", isNum(co.salesMedian) ? `медиана; разброс ${fmtN(co.salesP25)}–${fmtN(co.salesP75)} · стартовый уровень для сценария` : noSalesWhy(R))}
        ${tile("Отзывы новичков", fmtN(co.reviewsMedian), "медиана, " + revLabel)}
        ${tile("Доля кликов новичков", fmtPct(co.shareMedian, 1), `медиана · у лучшего ${fmtPct(co.bestShare, 1)}`)}
      </div>
      <div class="tablewrap" style="margin-top:.6rem;max-height:320px;overflow:auto"><table><thead><tr><th>Бренд</th><th>ASIN</th><th class="num">Возраст</th><th class="num">Доля</th><th class="num">Продажи/мес</th><th class="num">Отзывы</th></tr></thead><tbody>
        ${co.members.map((m) => `<tr><td>${esc(m.brand)}</td><td><a href="https://www.amazon.com/dp/${esc(m.asin)}" target="_blank" rel="noopener">${esc(m.asin)}</a></td><td class="num">${fmtN(m.ageMonths, 1)} мес${m.ageSource === "poe" ? ' <small class="muted" title="дата из POE — возможно, дата вариации">POE</small>' : ""}</td><td class="num">${fmtPct(m.share, 1)}</td><td class="num">${fmtN(m.sales)}</td><td class="num">${fmtN(m.reviews)}</td></tr>`).join("")}</tbody></table></div>`
      : `<div class="empty">${esc(co.reason || "")}</div>`}` : "";
    const reviews = rv.ok ? `<h3 style="margin-top:1rem">Срок до планки отзывов</h3><div class="tiles">
        ${tile("Планка", fmtN(rv.threshold), rv.thresholdFrom === "cohort" ? "медиана новичков, " + (rv.source === "poe" ? "отзывов с текстом" : "всех оценок") : "медиана ниши — когорты новичков нет")}
        ${tile("У лидера", fmtN(rv.leaderReviews), "догонять нужно не его, а тех, кто недавно вошёл и продаёт")}
        ${rv.vineOnly ? tile("Срок", "сразу", `планка закрывается программой Vine (${fmtN(rv.vineReviews)} отзывов)`, "ok") : `${tile("При целевых продажах", months(rv.atTarget?.months), isNum(rv.atTarget?.salesMonthly) ? fmtN(rv.atTarget.salesMonthly) + " шт/мес" : "цель не задана")}
        ${tile("При продажах новичков", months(rv.atCohort?.months), isNum(rv.atCohort?.salesMonthly) ? fmtN(rv.atCohort.salesMonthly) + " шт/мес — реалистичнее на старте" : "нет продаж новичков (нужен Xray)")}`}
      </div><p class="muted" style="font-size:.8rem">(планка − ${fmtN(rv.vineReviews)} отзывов Vine) ÷ ${fmtPct(rv.reviewRate, 1)} покупателей с отзывом ÷ продажи в месяц.${{ cohort: " Доля покупателей с отзывом посчитана по новичкам этой ниши, а не взята из умолчания.", input: " Долю покупателей с отзывом вы задали вручную.", default: " Доля покупателей с отзывом — допущение: когорты новичков не хватило, чтобы посчитать её по нише. Меняется в панели «Экономика»." }[rv.reviewRateSource] ?? ""}</p>` : "";
    const notes = (R.dataNotes || []).length ? `<details style="margin-top:.8rem"><summary class="muted">Особенности данных POE (${R.dataNotes.length})</summary><ul style="font-size:.85rem">${R.dataNotes.map((n) => `<li>${esc(n.text)}${n.items ? " " + n.items.map((g) => `<span class="chip" title="Xray ${esc(g.xray)} · POE ${esc(g.poe)}">${esc(g.asin)} · ${fmtN(g.days)} дн</span>`).join(" ") : ""}</li>`).join("")}</ul></details>` : "";
    return `<h2>Вход в нишу: трафик, новички, отзывы${bandChip(R, "whole")} ${rc.ok ? `<span class="chip ${rc.status}">${REACH_LABEL[rc.status]}</span><span class="chip" title="Пороги оценки достижимости пока не откалиброваны на реальных нишах — на вердикт она не влияет">порог предварительный</span>` : ""}</h2>
      <p class="muted" style="font-size:.85rem">Хватит ли внимания покупателей под вашу цель продаж и как живут те, кто зашёл сюда недавно. Считается по всем товарам отчётов, без ценового диапазона: клики покупателей по цене не делятся.</p>
      ${traffic}${cohort}${reviews}${notes}`;
  }

  // ---------- деньги по месяцам (spec 005) ----------
  /** Откуда стартовые продажи сценария — на виду, а не в примечаниях: «почему 50 штук в первый месяц?». */
  function startNote(c, R) {
    const step = c.rampMonths > 0 ? Math.round(c.targetMonthly / c.rampMonths) : c.targetMonthly; const reason = R.entry?.cohort?.reason ? ` (${esc(R.entry.cohort.reason)})` : "";
    if (c.startSource === "zero") return `<div class="notice info" style="margin-top:.6rem"><b>Продажи стартуют с нуля</b> и растут по ${fmtN(step)} шт/мес до цели ${fmtN(c.targetMonthly)} шт/мес за ${fmtN(c.rampMonths)} мес: в нише нет новичков, на чей уровень можно опереться${reason}. Знаете стартовый уровень — впишите «Стартовые продажи, шт/мес» в панели «Экономика и бюджет».</div>`;
    if (c.startSource === "cohort") return `<div class="notice info" style="margin-top:.6rem"><b>Продажи стартуют с ${fmtN(c.startSales)} шт/мес</b> — медиана продаж новичков ниши — и растут до цели ${fmtN(c.targetMonthly)} шт/мес за ${fmtN(c.rampMonths)} мес. Другой старт — поле «Стартовые продажи, шт/мес» в панели.</div>`;
    return `<div class="notice info" style="margin-top:.6rem"><b>Стартовые продажи заданы вручную: ${fmtN(c.startSales)} шт/мес</b>, разгон до ${fmtN(c.targetMonthly)} шт/мес за ${fmtN(c.rampMonths)} мес.</div>`;
  }
  /** Три сценария продаж и точка дозаказа (spec 020). Самый дорогой сценарий — обычно УСПЕХ:
   *  продажи идут, дозаказы чаще и крупнее, касса кончается, когда всё получается. */
  const SCEN = { slow: "Медленный старт", base: "Ожидаемый", fast: "Быстрый рост" };
  function scenariosBlock(c) {
    if (!c.scenarios?.length) return "";
    const rows = c.scenarios.map((x) => `<tr class="${x.key === c.hungriest ? "leader" : ""}">
        <td>${SCEN[x.key] || x.key}${x.key === c.hungriest ? ' <span class="chip warn">нужно больше всего денег</span>' : ""}</td>
        <td class="num">${fmtN(x.rampMonths)} мес</td>
        <td class="num"><b>${fmtMoney(x.peak)}</b></td>
        <td class="num">${x.peakMonth ?? 0}</td>
        <td class="num">${x.paybackMonth !== null ? "месяц " + x.paybackMonth : "не наступает"}</td>
        <td class="num">${fmtN(x.unitsPurchased)}</td></tr>`).join("");
    const gap = c.budgetGap
      ? `<div class="notice fail">Бюджета не хватает на сценарий «${SCEN[c.budgetGap.scenario] || c.budgetGap.scenario}»: нужно ${fmtMoney(c.budgetGap.need)}, есть ${fmtMoney(c.budgetGap.budget)} — не хватает <b>${fmtMoney(c.budgetGap.amount)}</b>. Денег чаще всего не хватает не когда продажи провалились, а когда они пошли: дозаказы становятся чаще и крупнее.</div>`
      : "";
    const ro = c.reorder?.note
      ? `<div class="muted">${esc(c.reorder.note)}</div>`
      : `<div class="muted">Дозаказывать, когда запаса остаётся на <b>${fmtN(c.reorder.days)} дн.</b> — это примерно <b>${fmtN(c.reorder.units)} шт</b>. Считается от всей цепочки (${fmtN(c.reorder.leadDays)} дн.) плюс страховой запас ${fmtN(c.reorder.safetyDays)} дн., а не от остатка на складе.</div>`;
    const same = c.scenariosDiffer ? "" : `<div class="muted">Все три сценария дают одинаковые деньги: пик задаёт первая партия, а её размер от скорости разгона не зависит. Выбор скорости здесь ничего не меняет — смотрите на размер первой партии и срок поставки.</div>`;
    const loss = c.lossRate > 0
      ? `<div class="muted">Возвраты ${fmtPct(c.lossRate, 1)} списываются, поэтому отгрузить и закупить надо больше, чем продать: всего отгружено ${fmtN(Math.round(c.unitsShipped))} шт.</div>`
      : "";
    return `<h4 style="margin:.9rem 0 .3rem">Три сценария продаж</h4>
      <div class="tablewrap"><table><thead><tr><th>Сценарий</th><th class="num">Разгон</th><th class="num">Пик вложений</th><th class="num">Месяц пика</th><th class="num">Возврат денег</th><th class="num">Закупить</th></tr></thead><tbody>${rows}</tbody></table></div>
      ${same}${gap}${ro}${loss}`;
  }

  function secCashflow(A, R) {
    const c = R.cashflow; if (!c) return "";
    if (c.pending) return `<h2>Деньги по месяцам <span class="chip pending">ожидает данных</span></h2><div class="notice info">${esc(c.reason || "")}.</div>`;
    const bud = R.budget?.budget; const fit = isNum(bud) ? (bud >= c.peak ? "ok" : bud >= c.peak * 0.85 ? "warn" : "fail") : "";
    const rows = c.rows.map((r) => `<tr class="${r.stockout ? "leader" : ""}"><td>${r.month}${r.sellingMonth ? ` <small class="muted">продажи ${r.sellingMonth}</small>` : ""}</td><td class="num">${r.ordered ? fmtN(r.ordered) : ""}${r.arrived ? ` <small class="muted">пришло ${fmtN(r.arrived)}</small>` : ""}</td><td class="num">${r.orderCost + r.startup ? fmtMoney(-(r.orderCost + r.startup)) : ""}</td><td class="num">${r.demand ? fmtN(r.sold) + (r.stockout ? ' <span class="chip fail">нет в наличии</span>' : "") : ""}</td><td class="num">${r.payout ? fmtMoney(r.payout) : ""}</td><td class="num">${r.ads ? fmtMoney(-r.ads) : ""}</td><td class="num">${fmtMoney(r.net)}</td><td class="num" style="color:${r.cum >= 0 ? "var(--ok)" : "var(--fail)"}"><b>${fmtMoney(r.cum)}</b></td><td class="num">${fmtN(r.stockEnd)}</td><td class="num">${r.sellingMonth ? fmtN(r.reviews) : ""}</td></tr>`).join("");
    return `<h2>Деньги по месяцам <span class="chip ${c.paybackMonth !== null ? "ok" : "fail"}">${c.paybackMonth !== null ? "возврат в месяце " + c.paybackMonth : "за " + (c.rows.length - 1) + " мес не возвращаются"}</span></h2>
      <div class="cards">
        <div class="card ${fit}"><h4>Пик вложений</h4><div class="big">${fmtMoney(c.peak)}</div><div class="muted">месяц ${c.peakMonth ?? 0}${isNum(bud) ? ` · бюджет ${fmtMoney(bud)}` : " · укажите бюджет в панели"}</div></div>
        <div class="card"><h4>Партий / штук</h4><div class="big">${fmtN(c.batches)} / ${fmtN(c.unitsPurchased)}</div><div class="muted">первая ${fmtN(c.firstBatchUnits)} шт × ${fmtMoney(c.landed, 2)} · срок поставки ${fmtN(c.leadDays)} дн ≈ ${fmtN(c.leadMonths)} мес</div></div>
        <div class="card ${c.paybackMonth !== null ? "ok" : "fail"}"><h4>Деньги вернулись</h4><div class="big">${c.paybackMonth !== null ? "месяц " + c.paybackMonth : "нет"}</div><div class="muted">${c.paybackMonth !== null ? "после него итог больше не уходит в минус" : "на горизонте сценария итог остаётся в минусе"}</div></div>
        <div class="card"><h4>Итог на конец</h4><div class="big">${fmtMoney(c.endCum)}</div><div class="muted">плюс товар на складе: ${fmtN(c.stockUnitsEnd)} шт на ${fmtMoney(c.stockValueEnd)} по себестоимости${c.stockoutMonths ? ` · месяцев без товара: ${c.stockoutMonths}` : ""}</div></div>
      </div>
      ${startNote(c, R)}
      <div class="stack" style="margin-top:.8rem"><div class="chartbox"><canvas id="ch-cash"></canvas></div>
      <div class="tablewrap" style="max-height:420px;overflow:auto"><table class="cashtable"><thead><tr><th>Месяц</th><th class="num">Заказ, шт</th><th class="num">Оплата партии</th><th class="num">Продано</th><th class="num">Поступления</th><th class="num">Реклама</th><th class="num">За месяц</th><th class="num">Итог</th><th class="num">Склад</th><th class="num">Отзывы</th></tr></thead><tbody>${rows}</tbody></table></div></div>${scenariosBlock(c)}
      <p class="muted" style="font-size:.8rem">Поступления — выручка минус комиссия Amazon и FBA. Себестоимость списывается один раз, при оплате партии, и с продаж повторно не вычитается. Допущения сценария: ${esc(c.assumptions.join("; "))}. Горизонт, разгон, первая партия и стартовые расходы задаются в панели «Экономика и бюджет». Критерий 2 считает свои 90 дней на целевом уровне продаж; здесь продажи идут по разгону — обе цифры показаны рядом в строках 2g–2i.</p>`;
  }
  function drawCashflow(container, R) {
    const c = R.cashflow; if (!c || c.pending) return; const [s1, s2] = series();
    mkChart(container, "ch-cash", { type: "bar", desc: "Что это: деньги по месяцам сценария запуска — оплата партий, выплаты Amazon, реклама и накопленный итог, в $. Самая низкая точка итога — пик вложений.", data: { labels: c.rows.map((r) => "мес " + r.month), datasets: [
      { type: "line", label: "Итог нарастающим", data: c.rows.map((r) => r.cum), borderColor: s2, backgroundColor: s2, borderWidth: 2, pointRadius: 2, tension: .2 },
      { type: "bar", label: "За месяц", data: c.rows.map((r) => r.net), backgroundColor: s1, borderRadius: 4, barPercentage: .7 }] },
      options: { plugins: { tooltip: { callbacks: { label: tooltipMoney(0) } } }, scales: { x: { grid: { display: false } }, y: { grid, ticks: { callback: (v) => fmtMoney(v) } } } } });
  }

  // ---------- пограничные значения (spec 005) ----------
  function secBorderline(A, R) {
    const b = R.borderline; if (!b) return "";
    if (!b.items.length) return `<h2>Пограничные значения <span class="chip ok">нет</span></h2><p class="muted">Ни один показатель не подошёл к своему порогу ближе чем на ${fmtPct(b.limit)} — оценки устойчивы к погрешности данных.</p>`;
    return `<h2>Пограничные значения <span class="chip warn">${b.items.length}</span></h2>
      <p class="muted" style="font-size:.85rem">Показатели в пределах ${fmtPct(b.limit)} от порога. Порог режет резко, а данные — оценки с погрешностью: эти решения стоит перепроверить по второму источнику, прежде чем на них опираться.</p>
      <div class="tablewrap"><table><tbody>${b.items.map((i) => `<tr><td>${st(i.side === "pass" ? "ok" : "warn")}</td><td><b>${esc(i.label)}</b></td><td>${esc(i.text)}</td></tr>`).join("")}</tbody></table></div>`;
  }

  // ---------- регуляторные триггеры (spec 005) ----------
  function regulatoryBlock(R) {
    const g = R.regulatory; if (!g) return "";
    const head = `<h3 style="margin-top:1rem">Регуляторные триггеры <span class="chip ${g.triggers.length ? "warn" : "na"}">${g.triggers.length ? g.triggers.length + " — проверить" : "не найдено"}</span><span class="chip warn" title="Подсказка по словам, не юридический вывод">допущение</span></h3>`;
    if (!g.triggers.length) return `${head}<p class="muted" style="font-size:.85rem">По словам ниши, заголовкам (${fmtN(g.checked.titles)}) и запросам (${fmtN(g.checked.terms)}) триггеров не найдено. Это не значит, что рисков нет: проверьте требования категории Amazon вручную.</p>`;
    const rows = g.triggers.map((t) => `<tr><td><b>${esc(t.agency)}</b><br><span class="chip ${t.kind === "claim" ? "pending" : "warn"}" title="${t.kind === "claim" ? "Требование следует из обещания в листинге — от обещания можно отказаться" : "Требование следует из самого типа товара"}">${t.kind === "claim" ? "обещание" : "тип товара"}</span></td><td><b>${esc(t.title)}</b><br><span class="muted" style="font-size:.85rem">${esc(t.meaning)}</span></td><td><small>${t.words.map((w) => `<span class="chip">${esc(w)}</span>`).join(" ")}<br><span class="muted">${[t.where.head ? "в названии ниши / главном ключе" : "", t.where.titles ? `в ${fmtN(t.where.titles)} заголовках (${fmtPct(t.where.titleShare)})` : "", t.where.terms ? `в ${fmtN(t.where.terms)} запросах` : ""].filter(Boolean).join(" · ")}</span></small></td></tr>`).join("");
    return `${head}<div class="tablewrap"><table><thead><tr><th>Ведомство</th><th>Что это значит для входа</th><th>Где сработало</th></tr></thead><tbody>${rows}</tbody></table></div><p class="muted" style="font-size:.8rem">${esc(g.note)}</p>`;
  }

  function secChallenger(A, R) {
    const ch = R.challenger;
    const KIND = { confirmed: ["ok", "данные"], assumed: ["warn", "допущение"], decided: ["pending", "решение"], unknown: ["na", "нет данных"] };
    const rows = Object.entries(ch.items).map(([k, it]) => { const kd = KIND[it.kind] || KIND.unknown; return `<tr><td><b>${k}</b>${it.mandatory ? ' <span class="chip fail" title="обязателен зелёным">обяз.</span>' : ""}</td><td>${esc(it.title)}</td><td>${st(it.status)}</td><td><span class="chip ${kd[0]}" title="Основание статуса: данные — прямые данные по нише; допущение — прокси/AI-скан; решение — ваш план, не факт">${kd[1]}</span></td><td class="muted">${esc(it.note || "")}</td></tr>`; }).join("");
    return `<h2>Критерии 1–8 против доминирующего игрока <span class="chip ${ch.active ? (ch.pass ? "ok" : ch.pending ? "pending" : "fail") : "na"}">${ch.active ? `${ch.greenCount} из 8 зелёных по данным · обязательные 6/8 ${ch.mandatoryOk ? "OK" : "не OK"}` : "справочно"}</span></h2>
      <p class="muted">${esc(ch.note)}. Правило: входить при ≥ 6 из 8 зелёных, критерии 6 и 8 обязательны. В счёт «N из 8» идут только зелёные статусы, подтверждённые данными (колонка «Основание»: не допущение и не решение).</p>
      ${!ch.gate4Discussed ? '<div class="notice">Gate 4 не обсуждён: патентный поиск не отмечен (панель «Риски», поле «Патенты / FTO»).</div>' : ""}
      <div class="tablewrap"><table><thead><tr><th>#</th><th>Критерий</th><th>Статус</th><th>Основание</th><th>Комментарий</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  const RISK = { high: ["fail", "высокий"], med: ["warn", "средний"], low: ["ok", "низкий"], none: ["na", "нет"] };
  /** Релевантность патента: модель иногда отдаёт проценты (95) вместо доли (0.95) — старые сканы показывали «9 500 %». */
  const relShare = (v) => { const n = Number(v); if (!isNum(n) || n < 0) return null; return Math.min(1, n > 1 ? n / 100 : n); };
  function secPatents(A, R, o) {
    const P = A.patents;
    const btn = o.static ? "" : `<div class="row noprint" style="margin:.5rem 0"><button data-action="patents" style="flex:0 0 auto">${P ? "🔄 Повторить патентный скан" : "🔎 Патентный скан (AI + Google Patents)"}</button>${P ? '<button data-action="patents-docx" style="flex:0 0 auto" title="Подробный патентный ландшафт одним файлом: держатели, плотность по узлам, все claims с обходами, белые пятна, запросы">↓ Ландшафт в DOCX</button>' : ""}${o.admin && o.selectedPatentModel ? `<span class="chip" title="Модель для патентного скана">${esc(o.selectedPatentModel)}</span> <a href="#" data-action="settings" class="muted" style="font-size:.8rem">изменить</a>` : ""}<span class="muted" id="patents-status"></span></div>`;
    if (!P) return `<h2>Патенты / FTO (критерий 8, Gate 4) <span class="chip na">не проверено</span></h2>${btn}<p class="muted">AI формирует запросы к Google Patents по типу товара и вашей ключевой фиче, читает независимые claims найденных патентов и оценивает пересечение с ТЗ. Результат — предварительный скрининг (🟡 допущение), не юридическое заключение. Укажите фичу для проверки в панели «Риски и compliance» → «Ключевая фича для патентного скана».</p>`;
    const cls = P.status === "conflict" ? "fail" : P.status === "unsure" ? "warn" : "ok";
    const label = { conflict: "есть красные флаги", unsure: "требует проверки", clear: "явных пересечений нет" }[P.status] || P.status;
    const rows = (P.items || []).map((x) => `<tr class="${x.risk === "high" ? "leader" : ""}"><td><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.number)}</a>${x.pending ? ' <span class="chip warn" title="заявка, ещё не выдана">заявка</span>' : ""}${x.expired ? ' <span class="chip na">истёк</span>' : ""}<br><small class="muted">${esc(x.title || "")}${x.assignee ? " · " + esc(x.assignee) : ""}</small></td><td>${st(RISK[x.risk]?.[0] || "na")} <small>${esc(RISK[x.risk]?.[1] || x.risk)}</small><br><small class="muted">релев. ${fmtPct(relShare(x.relevance))}</small></td><td>${esc(x.claimed)}</td><td>${esc(x.overlap)}</td><td>${esc(x.designAround)}</td><td class="num"><small>${esc(x.priorityDate || "—")}<br>до ${esc(x.expiryEstimate || "—")}</small></td></tr>`).join("");
    return `<h2>Патенты / FTO (критерий 8, Gate 4) <span class="chip ${cls}">AI-скан: ${label}</span>${o.patentsRunning ? '<span class="chip pending">обновляется…</span>' : ""}</h2>${btn}${o.patentsRunning ? '<div class="notice info" style="margin:.4rem 0">Идёт новый патентный скан — ниже предыдущий результат.</div>' : ""}
      <div class="verdict ${cls === "fail" ? "no_go" : cls === "warn" ? "go_conditional" : "go"}"><div><b>${esc(P.summary)}</b></div>
        <div class="muted" style="margin-top:.3rem">Проверялась фича: ${esc(P.feature || "тип товара")} · кандидатов найдено ${fmtN(P.candidatesTotal)}, оценено ${(P.items || []).length} · ${aiBy(o, P.model)} · ${fmtDate(P.createdAt)}</div></div>
      <div class="tablewrap" style="margin-top:.7rem"><table><thead><tr><th>Патент</th><th>Риск</th><th>Что защищает независимый claim</th><th>Пересечение с нашим ТЗ</th><th>Design-around</th><th class="num">Приоритет / срок</th></tr></thead><tbody>${rows || '<tr><td colspan="6" class="empty">кандидатов не найдено</td></tr>'}</tbody></table></div>
      ${(P.whiteSpaces || []).length ? `<div style="margin-top:.7rem"><h4>Белые пятна — где свободно</h4><ul class="tight">${P.whiteSpaces.map((w) => `<li><b>${esc(w.area)}</b> — ${esc(w.why)}. <span class="muted">${esc(w.howToUse)}</span></li>`).join("")}</ul></div>` : ""}
      ${(P.hotAreas || []).length ? `<div style="margin-top:.5rem"><h4>Плотность патентов по узлам</h4><div class="chips">${P.hotAreas.map((a) => `<span class="chip ${a.density === "high" ? "fail" : a.density === "med" ? "warn" : "ok"} has-tip" data-tip="${esc(a.note)}">${esc(a.area)}: ${a.density === "high" ? "минное поле" : a.density === "med" ? "средне" : "почти свободно"}</span>`).join("")}</div></div>` : ""}
      ${(P.holders || []).length ? `<div style="margin-top:.5rem"><h4>Кто владеет патентами</h4><ul class="tight">${P.holders.map((h) => `<li><b>${esc(h.name)}</b> — ${esc(h.focus)}${(h.patents || []).length ? ` <span class="muted">(${esc(h.patents.join(", "))})</span>` : ""}</li>`).join("")}</ul></div>` : ""}
      <div class="two" style="margin-top:.7rem"><div><h4>Запросы (проверить вручную в Google Patents)</h4><div class="chips">${(P.queries || []).map((q) => `<a class="chip" href="${esc(q.url)}" target="_blank" rel="noopener" title="${esc(q.purpose)}">${esc(q.q)}</a>`).join("")}</div>${P.concepts?.length ? `<p class="muted" style="font-size:.85rem">Патентуемые признаки ТЗ: ${P.concepts.map(esc).join("; ")}</p>` : ""}</div>
      <div class="textcol"><h4>Следующие шаги</h4><ol>${(P.nextSteps || []).map((s) => `<li>${esc(s)}</li>`).join("")}</ol><p class="muted" style="font-size:.85rem"><b>Design patents:</b> ${esc(P.designPatentNote || "")}${P.designHits?.length ? ` Найдено по названию: ${P.designHits.slice(0, 5).map((d) => `<a href="${esc(d.url)}" target="_blank" rel="noopener">${esc(d.number)}</a>`).join(", ")}.` : ""}</p></div></div>
      <div class="notice" style="margin-top:.6rem">${esc(P.disclaimer)} ${R.patentsToChecklist ? "Статус скана уже подставлен в чеклист «Патенты / FTO» — поменяйте вручную, если не согласны." : "Подтвердить статус: панель «Риски и compliance» → «Патенты / FTO»."}</div>`;
  }

  function secScorecard(A, R) {
    const sc = R.scorecard;
    const rows = Object.entries(sc.axes).map(([k, a]) => `<tr><td>${axisName(k)} <small class="muted">${Math.round(sc.weights[k] * 100)} %</small></td><td class="num"><b>${isNum(a.score) ? a.score.toFixed(1) : "—"}</b></td><td class="muted">${esc(a.note)}</td></tr>`).join("");
    return `<h2>Scorecard (5 осей) <span class="chip ${sc.band === "no_go" ? "fail" : sc.band === "rework" ? "warn" : sc.band ? "ok" : "na"}">${isNum(sc.total) ? Math.round(sc.total) + " %" : "—"}</span></h2>
      <div class="two"><div class="chartbox"><canvas id="ch-radar"></canvas></div>
      <div class="tablewrap"><table><thead><tr><th>Ось</th><th class="num">0–10</th><th>Комментарий</th></tr></thead><tbody>${rows}</tbody></table>
      <p class="muted" style="font-size:.8rem">80–100 Go priority · 60–79 Go (проверить слабую ось) · 40–59 Доработка · < 40 No-Go. ${sc.complete ? "" : "Экономика не заполнена — итог нормирован по заполненным осям."}</p></div></div>`;
  }
  function drawScorecard(container, R) {
    const sc = R.scorecard; const keys = Object.keys(sc.axes); const s1 = series()[0];
    mkChart(container, "ch-radar", { type: "radar", desc: "Что это: scorecard — балл 0–10 по пяти осям (рынок, конкуренция, экономика, бренд, операционный риск). Чем шире фигура, тем сильнее ниша.", data: { labels: keys.map(axisName), datasets: [{ label: "Балл", data: keys.map((k) => sc.axes[k].score ?? 0), borderColor: s1, backgroundColor: s1 + "33", borderWidth: 2, pointRadius: 4, pointBackgroundColor: s1 }] },
      options: { plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => "Балл: " + fmtN(c.parsed.r, 1) + " из 10" } } }, scales: { r: { min: 0, max: 10, ticks: { stepSize: 2, backdropColor: "transparent" }, grid, angleLines: grid, pointLabels: { color: cssVar("--text-2") } } } } });
  }

  function secReconciliation(A, R) {
    const rec = R.reconciliation; if (!rec?.length) return "";
    return `<h2>Сверка источников</h2><div class="tablewrap"><table><thead><tr><th>Метрика</th><th class="num">A</th><th class="num">B</th><th class="num">Расхождение</th><th>Вывод</th></tr></thead><tbody>
      ${rec.map((x) => `<tr><td>${esc(x.metric)}</td><td class="num">${esc(x.a.src)}: <b>${fmtAny(x.a.value, x.metric)}</b></td><td class="num">${esc(x.b.src)}: <b>${fmtAny(x.b.value, x.metric)}</b></td><td class="num">${fmtPct(x.deltaPct)}</td><td>${st(x.level === "noise" ? "ok" : x.level === "borderline" ? "warn" : "fail")} <small class="muted">${x.level === "noise" ? "шум — можно усреднять" : x.level === "borderline" ? "берём консервативную цифру" : "не усреднять — разные метрики/прокси/contamination"}</small></td></tr>`).join("")}</tbody></table></div>`;
  }
  const fmtAny = (v, m) => (/\$/.test(m) ? (m.includes("/мес") ? fmtK(v) : fmtMoney(v, 2)) : /доля/i.test(m) ? fmtPct(v, 1) : fmtN(v));

  function secAi(A, R, o) {
    const ai = A.ai;
    const sel = o.admin && o.selectedModel ? `<span class="chip" title="Модель для AI-вердикта">${esc(o.selectedModel)}</span> <a href="#" data-action="settings" class="muted" style="font-size:.8rem">изменить в Настройках</a>` : "";
    const btns = o.static ? "" : `<div class="row noprint" style="margin:.5rem 0"><button class="primary" data-action="ai" style="flex:0 0 auto">${ai ? "🔄 Повторить AI-анализ" : "✨ Запустить AI-анализ"}</button>${sel}<span class="muted" id="ai-status"></span></div><div id="ai-progress" class="ai-progress hidden"></div>`;
    if (!ai) return `<h2>AI-вердикт и рекомендации</h2>${btns}<div class="empty">AI получает только агрегаты дашборда (не файлы) и, если отзывы собраны, их обобщение с числами — и возвращает вердикт, обоснование по гейтам, гипотезы дифференциации и шаги. Вердикт не может быть мягче правил.</div>`;
    const gates = (ai.gates || []).map((g) => `<tr><td><b>${esc(GATE_NAMES[g.gate] || g.gate)}</b></td><td>${st(g.status === "pass" ? "ok" : g.status === "fail" ? "fail" : g.status === "rework" ? "warn" : "na")}</td><td>${esc(g.reasoning)}</td></tr>`).join("");
    const diff = (ai.differentiation || []).map((d) => `<div class="card"><h4>${esc(d.hypothesis)}</h4><div class="muted" style="font-size:.85rem">Основание: ${esc(d.evidence)}</div><div style="margin-top:.3rem"><b>ТЗ:</b> ${esc(d.specRequirement)}</div></div>`).join("");
    const recs = (ai.recommendations || []).map((r) => `<div class="rec ${esc(r.priority)}"><h4>${{ high: "🔴", med: "🟠", low: "🟢" }[r.priority] || ""} ${esc(r.title)}</h4><div>${esc(r.text)}</div></div>`).join("");
    const refreshing = o.aiRunning ? '<div class="notice info" style="margin:.4rem 0">Идёт новый AI-анализ — ниже предыдущий результат; он будет заменён после завершения.</div>' : "";
    return `<h2>AI-вердикт и рекомендации ${aiChip(o, ai.model, "Модель, выдавшая вердикт")}${ai.adjustedByRules ? '<span class="chip warn">скорректирован правилами</span>' : ""}${ai.compacted ? '<span class="chip warn has-tip" data-tip="Бесплатный уровень модели отказал запросу целиком, поэтому AI получил сокращённые данные: меньше примеров листингов, запросов и цитат из отзывов. Расчёты, пороги и статусы гейтов не менялись.">данные сокращены</span>' : ""}${o.aiRunning ? '<span class="chip pending">обновляется…</span>' : ""}</h2>${btns}${refreshing}<div style="${o.aiRunning ? "opacity:.45;pointer-events:none" : ""}">
      <div class="verdict ${esc(ai.verdict)}"><div class="big">${esc(VLABEL[ai.verdict])}</div>${ai.adjustedByRules ? `<div class="muted">${esc(ai.adjustmentNote)}</div>` : ""}<p>${esc(ai.summary)}</p><p><b>Решающий гейт:</b> ${esc(ai.decisiveGate)}</p><p><b>Критерий 1:</b> ${esc(ai.criterion1Summary)}</p></div>
      <div class="two" style="margin-top:.8rem"><div class="tablewrap"><h4>Гейты</h4><table><tbody>${gates}</tbody></table></div>
      <div class="textcol"><h4>Следующие шаги</h4><ol>${(ai.nextSteps || []).map((s) => `<li>${esc(s)}</li>`).join("")}</ol>${ai.pricingPackComment ? `<h4>Цена / комплектация</h4><p>${esc(ai.pricingPackComment)}</p>` : ""}${ai.risks?.length ? `<h4>Риски</h4><ul>${ai.risks.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>` : ""}</div></div>
      ${diff ? `<h4 style="margin-top:.8rem">Гипотезы дифференциации</h4><div class="cards">${diff}</div>` : ""}
      ${recs ? `<h4 style="margin-top:.8rem">Рекомендации</h4>${recs}` : ""}
      <p class="muted" style="font-size:.75rem">${fmtDate(ai.createdAt)} · ${o.admin ? `${esc(ai.provider || "")} ${esc(ai.model || "")} · токены: вход ${fmtN(ai.usage?.input)} (кэш ${fmtN(ai.usage?.cacheRead)}), выход ${fmtN(ai.usage?.output)}${isNum(ai.usage?.cost) ? " · стоимость $" + ai.usage.cost.toFixed(4) : ""}` : "текст подготовил " + AI_MARK} · ${isNum(ai.durationMs) ? Math.round(ai.durationMs / 1000) + " с" : ""}${ai.staleSince ? " · ⚠ входные данные менялись после анализа" : ""}</p></div>`;
  }
  const GATE_NAMES = { gate0: "Gate 0 — данные", gate1: "Gate 1 — экономика", gate2: "Gate 2 — реклама", gate3: "Gate 3 — конкуренция", gate4: "Gate 4 — патенты", criterion1: "Критерий 1", traffic: "Трафик", budget: "Бюджет", scorecard: "Scorecard" };

  function secChecklist(A, R) {
    const c = A.inputs.checklist || {};
    const yes = (b) => (b ? '<span class="status fail">да</span>' : '<span class="status ok">нет</span>');
    return `<h2>Чеклист рисков и compliance</h2><div class="tablewrap"><table><tbody>
      <tr><td>Закрытая категория</td><td>${yes(c.gatedCategory)}</td><td>Опасные товары</td><td>${yes(c.dangerousGoods)}</td></tr>
      <tr><td>Сертификаты</td><td>${esc(c.certificates || "—")}</td><td>Amazon продаёт сам</td><td>${yes(R.competition.amazonSells)} <small class="muted">${R.competition.amazonSellsSource === "user" ? "вручную" : R.competition.amazonSellsSource === "xray" ? "по Xray (Seller / Fulfillment)" : "авто"}${R.amazon ? ` · ${esc(R.amazon.scopeLabel)} · ${AMZ_OUTCOME(R.amazon)}` : ""}</small></td></tr>
      <tr><td>Патенты / FTO</td><td>${esc({ none: "не проверял", clear: "не найдено", design_around: "design-around", unsure: "нужен юрист", conflict: "конфликт" }[c.patentSearch] || "—")}</td><td>Торговая марка</td><td>${esc({ none: "не проверял", free: "свободна", conflict: "занята" }[c.trademarkSearch] || "—")}</td></tr>
      <tr><td>Склейка отзывов</td><td>${yes(c.reviewMergingSuspected)}</td><td>Купоны/дилы</td><td>${(c.couponsDealsSaturation ?? "unknown") !== "unknown" ? esc({ low: "мало", mid: "умеренно", high: "массово" }[c.couponsDealsSaturation] || c.couponsDealsSaturation) : R.config?.promo?.saturation ? `${esc({ low: "мало", mid: "умеренно", high: "массово" }[R.config.promo.saturation])} <small class="muted">авто по промо листингов</small>` : "—"}</td></tr>
      <tr><td>Тест дизайна</td><td>${isNum(c.designTestScore) ? c.designTestScore + " % " + (c.designTestScore >= 30 ? "✓" : "✗ (< 30 %)") : "—"}</td><td>Жизненный цикл</td><td>${isNum(c.lifecycleMonths) ? c.lifecycleMonths + " мес " + (c.lifecycleMonths >= 25 ? "✓" : "✗ (< 25)") : "—"}</td></tr>
      <tr><td>Листингов в выдаче</td><td>${isNum(c.listingsInSearch) ? fmtN(c.listingsInSearch) + (c.listingsInSearch > 3000 ? " — высокая конкуренция" : "") : "—"}</td><td></td><td></td></tr></tbody></table></div>${regulatoryBlock(R)}`;
  }

  /** План измерений после запуска (spec 020). Пороги посчитаны из экономики ЭТОЙ ниши.
   *  Рисуется общим рендером, а не отдельным файлом: план обязан уезжать в автономный HTML
   *  и по публичной ссылке — в отличие от раздела «Статистика», который туда намеренно не попадает. */
  function secLaunchPlan(A, R) {
    const p = R.launchPlan; if (!p) return "";
    const unit = (t) => (t.unit === "доля" ? fmtPct(t.value, 1) : t.unit === "дней" ? `${fmtN(t.value)} дн.` : `${fmtN(t.value)} ${t.unit}`);
    const rows = p.thresholds.map((t) => `<tr><td><b>${esc(t.label)}</b></td><td class="num"><b>${unit(t)}</b></td><td><small class="muted">${esc(t.from)}</small></td><td>${esc(t.action)}</td></tr>`).join("");
    const miss = p.missing.length ? `<div class="notice info">${p.missing.map(esc).join("; ")}.</div>` : "";
    const diag = p.diagnosis.map((d) => `<tr><td><b>${esc(d.signal)}</b></td><td>${esc(d.cause)}</td><td><small class="muted">${esc(d.check)}</small></td></tr>`).join("");
    const list = (arr) => arr.map((x) => `<li>${esc(x)}</li>`).join("");
    return `<h2>План измерений после запуска${p.pending ? ' <span class="chip pending">часть порогов не посчитана</span>' : ""}</h2>
      <p class="muted">Пороги ниже посчитаны из экономики этой ниши, а не взяты из примера. Сами показатели после запуска смотрите в своём аккаунте продавца — приложение их не собирает.</p>
      ${miss}
      <div class="tablewrap"><table><thead><tr><th>Порог вмешательства</th><th class="num">Значение</th><th>Откуда</th><th>Что делать</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="cards" style="margin-top:.7rem">
        <div class="card"><h4>Каждый день</h4><ul class="tight">${list(p.daily)}</ul><div class="muted">это останавливает продажи сразу</div></div>
        <div class="card"><h4>Раз в неделю</h4><ul class="tight">${list(p.weekly)}</ul><div class="muted">здесь важно направление, а не отдельный день</div></div>
      </div>
      <h4 style="margin:.9rem 0 .3rem">Что проверять, когда цифры разошлись</h4>
      <div class="tablewrap"><table><thead><tr><th>Сигнал</th><th>Вероятная причина</th><th>Что проверить</th></tr></thead><tbody>${diag}</tbody></table></div>`;
  }

  function secConclusion(A, R) {
    const v = R.verdict;
    return `<h2>Выводы по правилам</h2><div class="verdict ${esc(v.ceiling)}"><div class="big">Потолок: ${esc(VLABEL[v.ceiling])}</div><div>Решающий: <b>${esc(v.decisiveGate || "—")}</b></div>
      <ul>${v.reasons.length ? v.reasons.map((r) => `<li>${esc(r)}</li>`).join("") : "<li>Все гейты пройдены.</li>"}</ul></div>`;
  }


  // ---------- подсказки при наведении (spec 006) ----------
  // Пояснения — общие определения без цифр анализа: безопасны для публичной ссылки и автономного HTML.
  // Ключ — текст названия в интерфейсе (без чипов и без хвоста в скобках); "секция|название" — уточнение для одной секции.
  // ---------- этап 2: конфигурация продукта и ТЗ производителю (spec 010) ----------
  const CFG_TYPE = { choice: "выбор", number: "число", text: "текст" };
  const CFG_SRC = { title: "тайтл", bullets: "буллеты", specs: "характеристики", aplus: "A+", manual: "вручную" };
  const TZ_SECTIONS = ["конструкция", "материалы", "комплектация", "размеры и вес", "функции", "упаковка", "качество и контроль", "сертификация и маркировка", "отличия от конкурентов", "цена и позиционирование"];
  const PRIO_LABEL = { must: "обязательно", should: "желательно" };
  const PIE_MAX = 8;
  const revenueOf = (a) => (isNum(a?.asinRevenue) ? a.asinRevenue : isNum(a?.price) && isNum(a?.asinSales) ? a.price * a.asinSales : 0);
  /** Секторы диаграммы: до 8 значений + «прочее» + «нет данных» — сумма всегда 100 %. */
  /** Тренд поиска: в Helium 10 это рост к прошлому году, у «взлетевших» фраз бывают тысячи процентов — такие читаются как «×96», а не «+9 500 %». */
  function fmtTrend(v) {
    if (!isNum(v)) return "—";
    if (Math.abs(v) >= 500) return "×" + fmtN(Math.round((100 + v) / 100));
    return (v > 0 ? "+" : "") + fmtN(v) + " %";
  }
  function pieRows(f) {
    const vals = f.values.slice(0, PIE_MAX).map((v) => ({ ...v, pick: [v.label] })); const rest = f.values.slice(PIE_MAX);
    if (rest.length) vals.push({ label: `прочее (${rest.length})`, share: rest.reduce((s, v) => s + v.share, 0), revenue: rest.reduce((s, v) => s + v.revenue, 0), count: rest.reduce((s, v) => s + v.count, 0), avgPrice: null, other: true, pick: rest.map((v) => v.label) });
    if (f.noData.count) vals.push({ label: "нет данных", share: f.noData.share, revenue: f.noData.revenue, count: f.noData.count, avgPrice: null, noData: true, pick: [] }); // «нет данных» — отдельная группа, её условие помечается флагом nd, а не меткой: метка могла бы совпасть со значением поля
    return vals;
  }

  // ---------- перекрёстный срез диаграмм этапа 2 ----------
  // Клик по сектору оставляет листинги с этим значением, и ОСТАЛЬНЫЕ диаграммы считаются только по ним.
  // Диаграмма поля, по которому идёт срез, остаётся полной: иначе в ней был бы один сектор и выбрать другое значение стало бы нечем.
  // Срез живёт только в интерфейсе (container.__opts.configFilter): ни ТЗ, ни цена конфигурации, ни этап 3 его не видят.
  const cfgPicks = (o) => (Array.isArray(o?.configFilter) ? o.configFilter : []);
  const meanOf = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
  const medianOf = (a) => { const v = [...a].sort((x, y) => x - y); if (!v.length) return null; const m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
  /** ASIN-ы одного условия среза (метки внутри поля объединяются: сектор «прочее» — это несколько значений). */
  function pickAsins(SS, p) {
    const f = SS.fields.find((x) => x.id === p.id); if (!f) return null;
    const out = new Set();
    if (p.nd) for (const a of f.noData.asins || []) out.add(a);
    for (const lb of p.labels) for (const a of f.values.find((v) => v.label === lb)?.asins || []) out.add(a);
    return out;
  }
  /** Пересечение условий, кроме поля exceptId. null — условий нет. */
  function cfgKeep(SS, picks, exceptId = null) {
    let keep = null;
    for (const p of picks) { if (p.id === exceptId) continue; const s = pickAsins(SS, p); if (!s) continue; keep = keep === null ? s : new Set([...keep].filter((a) => s.has(a))); }
    return keep;
  }
  /** Поле, пересчитанное по оставшимся листингам: доли, премия и покрытие считаются внутри среза, группы значений — те же. */
  function sliceField(f, keep, byAsin, n, totalRevenue) {
    const take = (g) => (g.asins || []).filter((a) => keep.has(a));
    const byCount = totalRevenue <= 0; const share = (rev, cnt) => (n === 0 ? 0 : byCount ? cnt / n : rev / totalRevenue);
    const prices = [];
    const values = f.values.map((v) => {
      const as = take(v); const revenue = as.reduce((s, a) => s + revenueOf(byAsin.get(a)), 0);
      const pr = as.map((a) => byAsin.get(a)?.price).filter(isNum); prices.push(...pr);
      return { ...v, asins: as, count: as.length, revenue, share: share(revenue, as.length), listingShare: n ? as.length / n : 0, avgPrice: meanOf(pr) };
    }).filter((v) => v.count > 0).sort((x, y) => y.revenue - x.revenue || y.count - x.count || String(x.label).localeCompare(String(y.label), "ru"));
    const med = medianOf(prices);
    for (const v of values) v.premium = v.count >= 2 && v.share > v.listingShare && isNum(v.avgPrice) && isNum(med) && v.avgPrice > med;
    const nd = take(f.noData); const ndRev = nd.reduce((s, a) => s + revenueOf(byAsin.get(a)), 0);
    const d = values[0] || null;
    return { ...f, values, noData: { ...f.noData, asins: nd, count: nd.length, revenue: ndRev, share: share(ndRev, nd.length) },
      dominant: d ? { value: d.value, label: d.label, share: d.share, listingShare: d.listingShare, avgPrice: d.avgPrice } : null,
      coverage: n ? 1 - nd.length / n : 0, priceMedian: med };
  }
  /** keeps[i] — множество ASIN для i-го поля (null — поле не режется), total — множество для подвала и счётчика. */
  function cfgSlice(SS, keeps, byAsin, total) {
    const rev = (set) => [...set].reduce((s, a) => s + revenueOf(byAsin.get(a)), 0);
    const n = total.size; const tr = rev(total);
    return { ...SS, asins: n, withRevenue: [...total].filter((a) => revenueOf(byAsin.get(a)) > 0).length, totalRevenue: tr, weightLabel: tr > 0 ? "revenue" : "count",
      fields: SS.fields.map((f, i) => (keeps[i] ? sliceField(f, keeps[i], byAsin, keeps[i].size, rev(keeps[i])) : f)) };
  }
  /** Что показывать при текущем срезе: dom — доминанта и таблица (все условия), pie — диаграммы (без условия своего поля). */
  function cfgViews(A, R, o) {
    const st = R.config; const view = o.configView === "band" && st.band ? "band" : "whole"; const SS0 = st[view];
    const picks = cfgPicks(o).filter((p) => SS0.fields.some((f) => f.id === p.id));
    const byAsin = new Map((A.aggregates?.xray?.asins || []).map((a) => [a.asin, a]));
    const keep = picks.length ? cfgKeep(SS0, picks) : null;
    const dom = keep ? cfgSlice(SS0, SS0.fields.map(() => keep), byAsin, keep) : SS0;
    const pie = keep ? cfgSlice(SS0, SS0.fields.map((f) => cfgKeep(SS0, picks, f.id)), byAsin, keep) : SS0;
    return { view, SS0, picks, byAsin, keep, dom, pie };
  }
  /** Выбран ли этот сектор: метки сектора в точности совпали с условием по его полю. */
  const cfgIsPicked = (picks, f, row) => { const p = picks.find((x) => x.id === f.id); return Boolean(p && Boolean(p.nd) === Boolean(row.noData) && p.labels.length === row.pick.length && row.pick.every((l) => p.labels.includes(l))); };
  // Строка среза рисуется дважды — над доминантой и над самими диаграммами: клик по сектору происходит внизу страницы,
  // и единственная кнопка «Сбросить» наверху оставалась бы за краем экрана.
  function cfgBar(V, SS0, { hint = false } = {}) {
    if (!V.picks.length) return hint ? `<p class="muted" style="font-size:.8rem;margin:.4rem 0 0">Клик по сектору диаграммы (или по строке под ней) оставит только листинги с этим значением — остальные диаграммы и доминанта пересчитаются по ним.</p>` : "";
    const chips = V.picks.map((p, i) => `<button type="button" class="chip band" data-cfg-drop="${i}" title="Убрать это условие">${esc(p.name)}: ${esc(p.title)} ✕</button>`).join("");
    const n = V.keep ? V.keep.size : 0;
    return `<div class="cfgfilter noprint"><span class="muted">Срез:</span>${chips}<button type="button" class="chip" data-cfg-reset>Сбросить</button>
      <span class="muted">${fmtN(n)} из ${fmtN(SS0.asins)} листингов${n ? " · диаграмма поля, по которому идёт срез, остаётся полной — чтобы выбрать другое значение" : ""}</span></div>${n || !hint ? "" : '<div class="notice" style="margin:.4rem 0">Ни одного листинга с таким сочетанием значений — уберите одно из условий.</div>'}`;
  }
  function secConfig(A, R, o) {
    if (!A.aggregates?.xray?.asins?.length) return "";
    const C = A.config || {}; const sc = R.configScope || { count: 0, total: 0, excluded: 0, capped: false }; const st = R.config;
    const loaded = Object.values(A.aggregates.listings || {}).filter((l) => l && !l.error).length; const running = o.configRunning;
    const btns = o.static ? "" : `<div class="row noprint" style="margin:.5rem 0;flex-wrap:wrap">
      <button data-action="config-schema" ${running ? "disabled" : ""}>${C.schema ? "🔄 Предложить схему заново" : "1 · Предложить схему полей"}</button>
      <button data-action="config-edit" ${!C.schema || running ? "disabled" : ""}>✎ Править схему${C.schema ? ` (${C.schema.fields.length})` : ""}</button>
      <button data-action="config-extract" ${!C.schema || running ? "disabled" : ""}>${C.table ? "🔄 Извлечь заново" : "2 · Извлечь характеристики"} · ${fmtN(sc.count)} ASIN</button>
      ${C.table && emptyCells(A, C) ? `<button data-action="config-fill" ${running ? "disabled" : ""} title="Пустые клетки, значение которых прямо написано в тайтле, буллетах или характеристиках, заполнятся автоматически. Без AI и без загрузки страниц; значения ИИ и ваши правки не трогаются">✨ Дозаполнить из текста · ${fmtN(emptyCells(A, C))} пустых</button>` : ""}
      ${C.table && promoMissing(A, C) ? `<button data-action="config-promo" ${running ? "disabled" : ""} title="Страницы этих листингов загружены до появления разбора промо: они будут загружены заново (платная загрузка), таблица и ручные правки не меняются, AI не вызывается">🏷 Обновить промо · ${fmtN(promoMissing(A, C))} стр.</button>` : ""}
      ${o.admin && o.selectedModel ? `<span class="chip" title="Модель AI для схемы полей и извлечения — та же, что для AI-вердикта">${esc(o.selectedModel)}</span>` : ""}<span class="muted" id="config-status">${running ? esc(running.text || "выполняется…") : ""}</span></div>
      ${o.pageLoad === false ? `<div class="notice" style="margin:.4rem 0">Загрузка страниц листингов не настроена на сервере — ${o.admin ? "задайте ключ сервиса загрузки страниц в переменных окружения" : "сообщите администратору"}.</div>` : ""}`;
    const head = `<h2>Конфигурация продукта — этап 2 <span class="chip" title="Уникальные ASIN из Xray без исключённых брендов, по убыванию выручки">${fmtN(sc.count)} ASIN${sc.excluded ? ` · без ${fmtN(sc.excluded)} искл.` : ""}${sc.capped ? ` · предел ${fmtN(sc.count)} из ${fmtN(sc.total)}` : ""}</span><span class="chip ${loaded ? "ok" : "na"}" title="Страниц листингов в кэше анализа — повторно не загружаются 30 дней">страниц: ${fmtN(loaded)}</span>${C.table ? `<span class="chip ok" title="Листингов в таблице характеристик">извлечено: ${fmtN(Object.keys(C.table.rows).length)}</span>` : ""}${o.admin && C.table?.cost ? `<span class="chip" title="Кредиты сервиса загрузки страниц, потраченные на этот анализ">кредитов: ${fmtN(C.table.cost)}</span>` : ""}${running ? '<span class="chip pending">выполняется…</span>' : ""}</h2>`;
    if (!C.schema) return head + btns + `<p class="muted">Шаг 1: приложение загрузит страницы ${fmtN(Math.min(sc.count, A.thresholds?.config?.topForSchema ?? 40))} самых продаваемых листингов и предложит схему характеристик ниши (тип подключения, материал, комплектация…). Шаг 2: по утверждённой схеме AI заполнит таблицу по всем ${fmtN(sc.count)} листингам — значения только из списка схемы, чего нет в тексте — «нет данных». Дальше — диаграммы «характеристика → доля выручки», доминирующая конфигурация и ТЗ производителю.</p>`;
    const fieldsHtml = `<details ${C.table ? "" : "open"}><summary>Схема полей (${C.schema.fields.length})${C.schema.editedAt ? " · правилась вручную" : ""}</summary><div class="chips" style="margin:.4rem 0">${C.schema.fields.map((f) => `<span class="chip" title="${esc(f.hint || "где искать в листинге")}">${esc(f.name)} <small class="muted">${CFG_TYPE[f.type] || f.type}${f.unit ? ", " + esc(f.unit) : ""}${f.type === "choice" ? ": " + esc(f.options.join(" | ")) : ""}</small></span>`).join("")}</div></details>`;
    if (!C.table || !st) return head + btns + fieldsHtml + `<p class="muted">Схема готова — проверьте поля («Править схему»: переименовать, объединить значения, добавить или убрать поле) и запустите извлечение.</p>`;
    const rowsAll = Object.values(C.table.rows || {}); const missing = C.schema.fields.filter((f) => !rowsAll.some((r) => r.values && f.id in r.values));
    const stale = missing.length ? `<div class="notice" style="margin:.5rem 0"><b>Схема изменилась после извлечения:</b> по ${missing.length === C.schema.fields.length ? "всем полям" : `полям ${missing.map((f) => "«" + esc(f.name) + "»").join(", ")}`} данных ещё нет. ${o.static ? "Таблицу нужно извлечь заново." : "Нажмите «Извлечь заново» — страницы уже в кэше, заново они не загружаются и платить не придётся, ручные правки клеток сохранятся."}</div>` : "";
    const V = cfgViews(A, R, o); const view = V.view; const SS = V.dom;
    const toggle = st.band ? `<div class="row" style="gap:1rem;margin:.4rem 0;flex-wrap:wrap"><label class="row" style="gap:.3rem"><input type="radio" name="cfg-view" value="whole" data-config-view ${view === "whole" ? "checked" : ""}> вся ниша (${fmtN(st.whole.asins)} листингов)</label><label class="row" style="gap:.3rem"><input type="radio" name="cfg-view" value="band" data-config-view ${view === "band" ? "checked" : ""}> мой ценовой диапазон ${esc(R.priceBand?.label || "")} (${fmtN(st.band.asins)})</label></div>` : "";
    const dom = `<div class="tablewrap" style="margin-top:.6rem"><h3>Доминирующая конфигурация${view === "band" ? ` <span class="chip warn">диапазон ${esc(R.priceBand?.label || "")}</span>` : ""}</h3><table><thead><tr><th>Поле</th><th>Значение</th><th class="num">Доля выручки</th><th class="num">Доля листингов</th><th class="num">Средняя цена</th><th>Премия</th><th class="num">Покрытие</th></tr></thead><tbody>${SS.fields.map((f) => (f.dominant ? `<tr><td>${esc(f.name)}</td><td><b>${esc(f.dominant.label)}</b>${f.values.length > 1 ? `<br><small class="muted">затем: ${f.values.slice(1, 3).map((v) => esc(v.label) + " " + fmtPct(v.share)).join(", ")}</small>` : ""}</td><td class="num">${fmtPct(f.dominant.share, 1)}</td><td class="num">${fmtPct(f.dominant.listingShare, 1)}</td><td class="num">${fmtMoney(f.dominant.avgPrice, 2)}</td><td>${f.values.filter((v) => v.premium).map((v) => `<span class="chip prem" title="Доля выручки выше доли листингов при средней цене выше медианы поля — за это значение покупатель платит больше">★ ${esc(v.label)}</span>`).join(" ") || "—"}</td><td class="num">${fmtPct(f.coverage)}</td></tr>` : `<tr><td>${esc(f.name)}</td><td colspan="6" class="muted">нет данных ни по одному листингу</td></tr>`)).join("")}</tbody></table>
      <p class="muted" style="font-size:.8rem">Вес — ${SS.weightLabel === "revenue" ? "выручка ASIN по Xray" : "число листингов (выручки в Xray нет)"} · листингов ${fmtN(SS.asins)}${SS.weightLabel === "revenue" ? `, с выручкой ${fmtN(SS.withRevenue)}, всего ${fmtK(SS.totalRevenue)}/мес` : ""}. «Нет данных» — отдельный сектор, сумма долей по полю всегда 100 %.</p></div>`;
    const pies = `<div class="piegrid">${V.pie.fields.map((f, fi) => `<div class="pie"><h4>${esc(f.name)}${f.unit ? ` <small class="muted">${esc(f.unit)}</small>` : ""} <span class="chip ${f.coverage >= 0.7 ? "ok" : f.coverage >= 0.4 ? "warn" : "na"}" title="Покрытие: доля листингов, где значение найдено">${fmtPct(f.coverage)}</span>${f.bucketed ? '<span class="chip na" title="Значений слишком много — показаны интервалы">интервалы</span>' : ""}</h4><div class="chartbox short"><canvas id="ch-cfg-${esc(f.id)}"></canvas></div><table class="pietab"><tbody>${pieRows(f).map((v, ri) => `<tr class="${v.noData ? "muted" : ""}${cfgIsPicked(V.picks, f, v) ? " picked" : ""}" data-cfg-pick="${fi}|${ri}" title="${cfgIsPicked(V.picks, f, v) ? "Убрать срез по этому значению" : "Оставить только листинги с этим значением"}"><td>${v.premium ? "★ " : ""}${esc(v.label)}</td><td class="num">${fmtPct(v.share, 1)}</td><td class="num">${V.pie.weightLabel === "revenue" ? fmtK(v.revenue) : "—"}</td><td class="num">${fmtN(v.count)} лист.</td><td class="num">${fmtMoney(v.avgPrice)}</td></tr>`).join("")}</tbody></table></div>`).join("")}</div>`;
    return head + btns + stale + toggle + fieldsHtml + cfgBar(V, V.SS0) + dom + priceBlock(A, R, o) + promoBlock(st.promo, o) + cfgBar(V, V.SS0, { hint: true }) + pies + cfgTable(A, C, o, V.keep);
  }
  /** Пустые клетки таблицы, которые можно попробовать добрать из текста листинга (числа и списки). */
  const emptyCells = (A, C) => {
    const L = A.aggregates?.listings || {}; const fields = (C?.schema?.fields || []).filter((f) => f.type === "number" || f.type === "choice");
    let n = 0;
    for (const [asin, r] of Object.entries(C?.table?.rows || {})) { if (!L[asin] || L[asin].error) continue;
      for (const f of fields) { const c = r.values?.[f.id]; if ((!c || c.value === null || c.value === undefined) && c?.source !== "manual") n++; } }
    return n;
  };
  /** Листинги таблицы, чьи страницы сохранены без данных о промо (загружены до spec 014). */
  const PROMO_VERSION = 2; // см. server/promo-parse.js: v2 починил Subscribe & Save
  const promoMissing = (A, C) => { const L = A.aggregates?.listings || {}; return Object.keys(C?.table?.rows || {}).filter((a) => L[a] && !L[a].error && (!L[a].promo || (L[a].promo.v ?? 1) < PROMO_VERSION)).length; };
  /** Из чего складывается промо в нише: купонная война или мягкие акции. */
  function promoMix(P) {
    const hot = P.hotRevShare || 0, act = P.activeRevShare ?? hot, soft = (P.promotions?.revShare || 0) + (P.discount?.revShare || 0);
    if (!act) return '<p class="muted" style="font-size:.8rem">Активных скидок на страницах не нашлось: цена в нише держится тегом.</p>';
    if (!hot && soft) return '<p class="muted" style="font-size:.8rem">Купонов и дилов в нише нет — скидки идут акциями «купи N» и ценой ниже List Price: это мягче купонной войны, но ваш тег всё равно сравнивают с такой ценой.</p>';
    return `<p class="muted" style="font-size:.8rem">Купоны и дилы — ${fmtPct(hot)} выручки, остальное дают акции «купи N» и цена ниже List Price.</p>`;
  }
  /** Промо по нише (spec 014). */
  function promoBlock(P, o = {}) {
    if (!P) return "";
    if (!P.known) return `<p class="muted" style="font-size:.8rem;margin-top:.6rem">Промо (купоны, дилы, скидки от List Price, Subscribe & Save) появятся после повторной загрузки страниц: в кэше они либо отсутствуют, либо разобраны старой версией${o.static ? "" : " — кнопка «Обновить промо» выше (страницы будут загружены заново, это платно)"}.</p>`;
    const c = (x, label, extra = "") => `<div class="card"><h4>${label}</h4><div class="big">${fmtPct(x.revShare)}</div><div class="muted">выручки · ${fmtN(x.count)} из ${fmtN(P.known)} листингов${extra}</div></div>`;
    const sat = { high: ["fail", "массово"], mid: ["warn", "умеренно"], low: ["ok", "мало"] }[P.saturation] || ["na", "—"];
    return `<div style="margin-top:.8rem"><h3>Промо в нише <span class="chip ${sat[0]}" title="Доля выручки, которая продаётся хоть с какой-то активной скидкой: купон, дил, акция «купи N» или цена ниже List Price. Subscribe & Save не считается — это подписка, а не борьба ценой. ≥ 50 % — массово, ≥ 20 % — умеренно">${sat[1]} · ${fmtPct(P.activeRevShare ?? P.hotRevShare)} выручки со скидкой</span>${P.appliedToChecklist ? '<span class="chip" title="Подставлено в чеклист «Купоны/дилы», пока там не выбрано вручную">→ чеклист</span>' : ""}</h3>
      <div class="cards">${c(P.coupon, "Купон", isNum(P.coupon.avgValuePct) ? ` · в среднем ${fmtN(P.coupon.avgValuePct)} %` : "")}${c(P.deal, "Дил")}${c(P.promotions, "Акции «купи N»")}${c(P.discount, "Скидка от List Price", isNum(P.discount.avgPct) ? ` · в среднем −${fmtN(P.discount.avgPct)} %` : "")}${c(P.sns, "Subscribe & Save")}</div>
      ${promoMix(P)}
      <p class="muted" style="font-size:.8rem">Снимок на ${fmtDate(P.snapshotAt)}: купоны и дилы временные, страница смотрелась без входа в аккаунт. Доли — по выручке ASIN из Xray.</p></div>`;
  }
  /** Цена вашей конфигурации (spec 013). */
  function priceBlock(A, R, o) {
    const pc = R.priceConfig; if (!pc) return "";
    const sel = pc.fields.map((f) => `<label class="pf"><span>${esc(f.name)}${f.unit ? ` <small class="muted">${esc(f.unit)}</small>` : ""}</span><select data-price-field="${esc(f.id)}" ${o.static ? "disabled" : ""}><option value="" ${f.value === null ? "selected" : ""}>— не важно —</option>${f.values.map((v) => `<option value="${esc(String(v.value))}" ${f.value !== null && String(v.value) === String(f.value) ? "selected" : ""}>${esc(v.label)}${v.premium ? " ★" : ""}${f.dominant !== null && String(v.value) === String(f.dominant) ? " · доминанта" : ""} · ${fmtPct(v.share)}</option>`).join("")}</select></label>`).join("");
    const tierTxt = pc.answerState === "none" ? "аналогов под это сочетание нет" : pc.tier === null ? "" : pc.tier === 1 ? "совпали все выбранные поля" : `совпало ≥ ${Math.round(pc.tier * 100)} % полей`;
    const cards = pc.market === null ? `<div class="notice" style="margin-top:.5rem">${esc(pc.answerState === "none" ? priceNoAnalogs(pc) : (pc.warn || "выберите значения полей — и появится цена"))}</div>` : `<div class="cards" style="margin-top:.5rem">
      <div class="card"><h4>Рыночная цена</h4><div class="big">${fmtMoney(pc.market, 2)}</div><div class="muted">${priceWhy(pc)}</div></div>
      <div class="card"><h4>Вход / потолок</h4><div class="big">${fmtMoney(pc.entry, 2)} – ${fmtMoney(pc.ceiling, 2)}</div><div class="muted">P25 — для нового листинга без отзывов · P75 — верх</div></div>
      <div class="card"><h4>С учётом купонов</h4><div class="big">${fmtMoney(pc.marketEff, 2)}</div><div class="muted">${isNum(pc.marketEff) && isNum(pc.market) && pc.marketEff < pc.market - 0.005 ? "аналоги дают купоны — реальная цена ниже тега" : "купонов у аналогов нет (или промо ещё не загружены)"}</div></div>
      ${pc.economicsHidden ? `<div class="card"><h4>Ориентир себестоимости</h4><div class="big">—</div><div class="muted">${HIDDEN_NOTE}</div></div>` : `<div class="card"><h4>Ориентир себестоимости</h4><div class="big">${pc.cogsCeiling > 0 ? "≤ " + fmtMoney(pc.cogsCeiling, 2) : "не сходится"}</div><div class="muted">${pc.cogsCeilingAfterAds
        ? `при марже ${fmtPct(pc.marginMin)} <b>после рекламы</b>: цена − комиссия Amazon − FBA − доставка до склада − реклама${isNum(pc.adCostPerUnit) ? ` ${fmtMoney(pc.adCostPerUnit, 2)}/шт` : ""} − маржа`
        : `ограничивает Gate 1 (маржа ${fmtPct(pc.marginMin)} без рекламы${pc.cogsCeilingCheap ? `, сегмент дешевле ${fmtMoney(pc.cheapPrice)}` : ""}): ${isNum(pc.adCostPerUnit) ? "реклама забирает меньше, чем этот порог" : "реклама не вычтена"}`}${isNum(pc.adCostPerUnit) ? `<br><small>реклама = цена клика ${fmtMoney(pc.cogsCeilingParts.cpc, 2)} ÷ конверсия ${fmtPct(pc.cogsCeilingParts.cvr)} × доля с рекламы ${fmtPct(pc.cogsCeilingParts.ppcShare)}</small>` : ""}${(pc.cogsCeilingMissing || []).length ? `<br><span class="chip warn" title="Эти расходы в расчёте не вычтены, потому что не заданы в панели «Экономика и бюджет» — настоящий потолок ниже">не задано: ${esc(pc.cogsCeilingMissing.join(", "))} — потолок завышен</span>` : ""}${pc.cogsCeiling <= 0 ? `<br><span class="chip fail" title="Даже при нулевой себестоимости маржа не набирается — нужна другая цена, другая реклама или другой товар. Речь о цене аналогов такой же конфигурации; по вашей цене из панели «Экономика» ответ может быть другим — он под полем COGS">при цене аналогов ${fmtMoney(pc.market, 2)} маржа ${fmtPct(pc.marginMin)} недостижима даже при бесплатном товаре: не хватает ${fmtMoney(Math.abs(pc.cogsCeiling), 2)}</span>` : ""}</div></div>`}</div>
      ${priceState(pc) ? `<div class="notice" style="margin-top:.4rem">${priceState(pc)}</div>` : ""}
      ${pc.warn && pc.answerState !== "relaxed" ? `<div class="notice" style="margin-top:.4rem">${esc(pc.warn)}</div>` : ""}`;
    const contrib = pc.contributions.length ? `<div class="tablewrap" style="margin-top:.6rem"><table><thead><tr><th>Поле</th><th>Ваше значение</th><th>Доминанта</th><th class="num">Средняя цена значения</th><th class="num">Δ цены к доминанте</th></tr></thead><tbody>${pc.contributions.map((c) => `<tr><td>${esc(c.name)}</td><td>${c.value === null || c.value === undefined ? '<span class="muted">— не важно —</span>' : `${c.premium ? "★ " : ""}${esc(c.value)}${c.isDominant ? ' <span class="chip">доминанта</span>' : ""}`}</td><td>${esc(c.dominant ?? "—")}</td><td class="num">${fmtMoney(c.avgPrice, 2)}</td><td class="num">${c.isDominant ? "—" : isNum(c.delta) ? (c.delta >= 0 ? "+" : "−") + fmtMoney(Math.abs(c.delta), 2) : "—"}</td></tr>`).join("")}</tbody></table></div>` : "";
    const band = R.priceBand; const outside = band?.active && isNum(pc.market) && ((band.min !== null && pc.market < band.min) || (band.max !== null && pc.market > band.max));
    const apply = o.static || !isNum(pc.market) ? "" : `<div class="row noprint" style="margin-top:.5rem;flex-wrap:wrap"><button data-action="price-apply" data-price="${pc.market}">Подставить ${fmtMoney(pc.market, 2)} в экономику</button>${outside ? `<span class="chip warn">вне вашего ценового диапазона ${esc(band.label)}</span>` : ""}${pc.answerState === "relaxed" ? '<span class="chip warn">ориентир собран со смягчением отбора</span>' : ""}<span class="muted" style="font-size:.8rem">Ориентир, не формула: бренд и отзывы влияют на цену не меньше конфигурации.</span></div>`;
    return `<div class="pricebox" style="margin-top:.8rem"><h3>Цена вашей конфигурации</h3><div class="pfgrid">${sel}</div>${cards}${contrib}${apply}</div>`;
  }
  /** Акция со страницы — коротко для узкого столбца; полный текст остаётся подсказкой. */
  const shortPromo = (t) => {
    const s = String(t); let m = /Save (\d{1,2})% on (\d+) select item/i.exec(s) || /(\d{1,2})% off when you buy (\d+)/i.exec(s);
    if (m) return `−${m[1]} % от ${m[2]} шт`;
    m = /Buy (\d+),? (?:save|get) (.{1,20})/i.exec(s); if (m) return `купи ${m[1]} · ${m[2].trim()}`;
    m = /Get (\d+) for the price of (\d+)/i.exec(s); if (m) return `${m[1]} по цене ${m[2]}`;
    m = /Extra (\d{1,2})% off/i.exec(s); if (m) return `ещё −${m[1]} %`;
    return s.length > 24 ? s.slice(0, 23) + "…" : s;
  };
  const promoChips = (p) => (p === undefined || p === null ? '<span class="muted" title="нет данных о промо: страница загружена до появления этой функции — нажмите «Обновить промо»">—</span>' : [isNum(p.discountPct) && p.discountPct > 0 ? `<span class="chip warn" title="скидка от List Price ${fmtMoney(p.listPrice, 2)}">−${p.discountPct} %</span>` : "", p.coupon ? `<span class="chip fail" title="${esc(p.coupon.text)}">купон ${p.coupon.unit === "%" ? p.coupon.value + " %" : "$" + p.coupon.value}</span>` : "", p.deal ? `<span class="chip fail">${esc(p.deal)}</span>` : "", p.sns ? `<span class="chip" title="Subscribe & Save: подписка с автодоставкой${isNum(p.sns.min) ? "" : " (процент скидки на странице не указан)"}">S&S${isNum(p.sns.min) ? ` ${p.sns.min}${isNum(p.sns.max) && p.sns.max !== p.sns.min ? "–" + p.sns.max : ""} %` : ""}</span>` : "", ...(p.promotions || []).map((t) => `<span class="chip" title="${esc(t)}">${esc(shortPromo(t))}</span>`)].filter(Boolean).join(" ") || '<span class="muted">нет</span>');
  function cfgTable(A, C, o, keep = null) {
    const byAsin = new Map((A.aggregates.xray?.asins || []).map((a) => [a.asin, a])); const fields = C.schema.fields;
    const all = Object.entries(C.table.rows).sort((x, y) => revenueOf(byAsin.get(y[0])) - revenueOf(byAsin.get(x[0])));
    const rows = keep ? all.filter(([asin]) => keep.has(asin)) : all; // срез по диаграммам виден и в таблице: кто эти листинги
    const cell = (asin, f, c) => { const v = c?.value; const none = v === null || v === undefined; const txt = none ? "нет данных" : f.type === "number" ? fmtN(v, 2) + (f.unit ? " " + f.unit : "") : String(v);
      const title = [c?.source ? "источник: " + (CFG_SRC[c.source] || c.source) + (c?.auto ? " (добрано из текста листинга без AI)" : "") : "", c?.unlisted ? "значение вне списка схемы — добавьте его в список поля («Править схему») или объедините с существующим" : ""].filter(Boolean).join(" · ");
      return `<td class="${none ? "muted" : ""}${c?.unlisted ? " unlisted" : ""}${o.static ? "" : " editable"}"${o.static ? "" : ` data-cell="${esc(asin)}|${esc(f.id)}"`}${title ? ` title="${esc(title)}"` : ""}>${esc(txt)}${c?.unlisted ? " *" : ""}${c?.auto ? " ·" : ""}${c?.source === "manual" ? " ✎" : ""}</td>`; };
    const failed = C.table.failed || [];
    return `<details class="cfgtable" ${o.configTableOpen ? "open" : ""}><summary>Таблица характеристик: ${fmtN(rows.length)}${keep ? ` из ${fmtN(all.length)}` : ""} листингов × ${fields.length} полей${failed.length ? ` · не загружено ${failed.length}` : ""}${o.static ? "" : " — клетку можно править"}</summary>
      <div class="tablewrap" style="max-height:60vh;overflow:auto"><table><thead><tr><th>ASIN</th><th>Бренд</th><th class="num">Цена</th><th class="num">Выручка</th><th>Промо</th>${fields.map((f) => `<th title="${esc(f.hint || CFG_TYPE[f.type] || "")}">${esc(f.name)}</th>`).join("")}</tr></thead><tbody>${rows.map(([asin, r]) => { const a = byAsin.get(asin) || {}; return `<tr class="${r.status === "failed" ? "muted" : ""}"><td><a href="https://www.amazon.com/dp/${esc(asin)}" target="_blank" rel="noopener">${esc(asin)}</a>${r.status === "failed" ? '<br><small class="muted">страница не загрузилась</small>' : ""}</td><td>${esc(a.brand || "")}</td><td class="num">${fmtMoney(a.price, 2)}</td><td class="num">${fmtK(revenueOf(a))}</td><td class="promo">${promoChips(A.aggregates.listings?.[asin]?.promo)}</td>${fields.map((f) => cell(asin, f, r.values?.[f.id])).join("")}</tr>`; }).join("")}</tbody></table></div>
      ${C.table.stoodIn?.length ? `<p class="muted" style="font-size:.8rem">ИИ ответил не на все пачки — часть листингов заполнила ${esc(C.table.stoodIn.join(", "))}.</p>` : ""}${C.table.aiErrors?.length ? `<div class="notice" style="margin-top:.4rem">AI не заполнил ${fmtN(C.table.aiErrors.reduce((n, e) => n + (e.asins?.length || 0), 0))} листинг(ов) из ${fmtN(Object.keys(C.table.rows).length)} — у них в таблице «нет данных». Причина: ${esc([...new Set(C.table.aiErrors.map((e) => e.message))].slice(0, 2).join("; "))}. Страницы уже загружены, повторное извлечение их заново не загружает и денег не стоит.</div>` : ""}
      <p class="muted" style="font-size:.8rem">Извлечено ${fmtDate(C.table.extractedAt)} · ${aiBy(o, C.table.model)}${o.static ? "" : " · клик по клетке — исправить значение вручную (пометка ✎; повторное извлечение ручные значения не трогает)"}. Пометка · — клетку добрали прямо из текста листинга, без AI. Пометка * — значение найдено в листинге, но его нет в списке поля: оно учтено в диаграммах своей группой${o.static ? "" : "; добавьте его в список или объедините («Править схему»)"}.</p></details>`;
  }
  function drawConfig(container, R, A) {
    const st = R.config; if (!st) return; const o = container.__opts || {}; const pal = series();
    const V = cfgViews(A, R, o);
    const apply = (picks) => { container.__opts = { ...(container.__opts || {}), configFilter: picks }; fill(container, "config", A, R, container.__opts); };
    /** Клик по сектору или строке: то же условие — убрать, другое по тому же полю — заменить. */
    const toggle = (fi, ri) => {
      const f = V.pie.fields[fi]; if (!f) return; const row = pieRows(f)[ri]; if (!row) return;
      const picks = V.picks; const i = picks.findIndex((p) => p.id === f.id);
      const next = { id: f.id, name: f.name, title: row.label, labels: row.pick, nd: Boolean(row.noData) };
      apply(i < 0 ? [...picks, next] : cfgIsPicked(picks, f, row) ? picks.filter((_, k) => k !== i) : picks.map((p, k) => (k === i ? next : p)));
    };
    V.pie.fields.forEach((f, fi) => {
      const rows = pieRows(f); if (!rows.length) return;
      const picked = rows.map((v) => cfgIsPicked(V.picks, f, v));
      mkChart(container, "ch-cfg-" + f.id, { type: "doughnut", desc: `Что это: доля выручки ниши по значениям поля «${f.name}» — вес каждого листинга равен его выручке по Xray. Сектор «нет данных» — листинги, где значение в тексте не найдено; сумма секторов 100 %. Клик по сектору оставит только листинги с этим значением.`, data: { labels: rows.map((v) => v.label), datasets: [{ data: rows.map((v) => Math.round(v.share * 1000) / 10), backgroundColor: rows.map((v, i) => (v.noData ? cssVar("--na-bg") : v.other ? cssVar("--muted") : pal[i % pal.length])), offset: picked.map((p) => (p ? 12 : 0)), borderWidth: 2, borderColor: cssVar("--surface") || "#fff" }] },
        options: { cutout: "55%", onClick: (_e, els) => { if (els && els.length) toggle(fi, els[0].index); }, plugins: { legend: { display: false }, tooltip: { callbacks: { title: () => "", label: (c) => { const v = rows[c.dataIndex]; return `${v.premium ? "★ " : ""}${c.label} · ${fmtN(c.parsed, 1)} %${V.pie.weightLabel === "revenue" && !v.noData && !v.other ? " · " + fmtK(v.revenue) : ""} · ${fmtN(v.count)} лист.${isNum(v.avgPrice) ? " · " + fmtMoney(v.avgPrice) : ""}`; } } } } } });
    });
    // переключатель «вся ниша / диапазон» и раскрытие таблицы работают и в автономном HTML: состояние живёт на контейнере, секция перерисовывается
    // при смене области срез сбрасывается: интервалы числовых полей считаются внутри области, и метка «112–122» там своя
    container.querySelectorAll("[data-config-view]").forEach((r) => r.addEventListener("change", () => { container.__opts = { ...o, configView: r.value, configFilter: [] }; fill(container, "config", A, R, container.__opts); }));
    container.querySelectorAll("#sec-config [data-cfg-pick]").forEach((tr) => tr.addEventListener("click", () => { const [fi, ri] = tr.dataset.cfgPick.split("|").map(Number); toggle(fi, ri); }));
    container.querySelectorAll("#sec-config [data-cfg-drop]").forEach((b) => b.addEventListener("click", () => apply(V.picks.filter((_, k) => k !== Number(b.dataset.cfgDrop)))));
    container.querySelectorAll("#sec-config [data-cfg-reset]").forEach((b) => b.addEventListener("click", () => apply([])));
    const det = container.querySelector("#sec-config details.cfgtable"); if (det) det.addEventListener("toggle", () => { container.__opts = { ...(container.__opts || {}), configTableOpen: det.open }; });
  }
  function secTz(A, R, o) {
    const C = A.config; if (!C?.table) return "";
    const T = C.tz; const running = o.tzRunning; if (!T && o.static) return ""; // в публичной ссылке и HTML без ТЗ секции нет
    const btns = o.static ? "" : `<div class="row noprint" style="margin:.5rem 0;flex-wrap:wrap"><button data-action="config-tz" ${running || o.configRunning ? "disabled" : ""}>${T ? "🔄 Составить ТЗ заново" : "3 · Составить ТЗ производителю"}</button><button data-action="tz-docx" ${!T ? "disabled" : ""}>⬇ Скачать DOCX</button>${T ? '<button data-action="tz-add">＋ Строка</button>' : ""}${o.admin && o.selectedModel ? `<span class="chip" title="Модель AI для текста ТЗ">${esc(o.selectedModel)}</span>` : ""}<span class="muted" id="tz-status">${running ? esc(running.text || "") : ""}</span></div>`;
    const unv = T ? T.rows.filter((r) => r.unverified).length : 0;
    const head = `<h2>ТЗ производителю <span class="chip ${T ? "ok" : "na"}">${T ? `${fmtN(T.rows.length)} требований` : "не составлено"}</span>${unv ? `<span class="chip warn" title="Число в строке не найдено среди фактов расчёта — проверьте вручную">проверьте числа: ${unv}</span>` : ""}${running ? '<span class="chip pending">составляется…</span>' : ""}</h2>`;
    if (!T) return head + btns + `<p class="muted">AI соберёт таблицу «параметр / требование / обоснование / приоритет»: база — доминирующая конфигурация ниши; где отличаться — негативные темы отзывов и гипотезы дифференциации; что проверить — регуляторные триггеры и патентный скан; ориентир партии и цен. Все числа — из расчётов; строки с числами не из расчётов получают пометку. Текст можно править прямо в таблице, затем «Скачать DOCX». В публичную ссылку ТЗ не попадает.</p>`;
    const ed = o.static ? "" : ' contenteditable="true"';
    const rows = T.rows.map((r, i) => `<tr><td>${o.static ? esc(r.section) : `<select data-tz="${i}|section">${TZ_SECTIONS.map((s) => `<option ${s === r.section ? "selected" : ""}>${esc(s)}</option>`).join("")}</select>`}</td><td${ed} data-tz="${i}|param">${esc(r.param)}</td><td${ed} data-tz="${i}|requirement">${esc(r.requirement)}</td><td${ed} data-tz="${i}|rationale">${esc(r.rationale)}${r.unverified ? ' <span class="chip warn" contenteditable="false" title="Число не найдено среди фактов расчёта — проверьте вручную; правка строки снимает пометку">проверьте число</span>' : ""}</td><td>${o.static ? esc(PRIO_LABEL[r.priority] || r.priority) : `<select data-tz="${i}|priority"><option value="must" ${r.priority === "must" ? "selected" : ""}>обязательно</option><option value="should" ${r.priority !== "must" ? "selected" : ""}>желательно</option></select>`}</td><td${ed} data-tz="${i}|source"><small class="muted">${esc(r.source)}</small></td>${o.static ? "" : `<td><button data-action="tz-del" data-i="${i}" title="Удалить строку">×</button></td>`}</tr>`).join("");
    const warns = [];
    if (T.strayPrices?.length) warns.push(`<b>Цена нашего товара названа мимо расчёта: ${T.strayPrices.map((n) => "$" + fmtN(n)).join(", ")}</b>. Целевая цена берётся из «Цены вашей конфигурации»; сегменты ниши описывают весь рынок, а не наш товар.`);
    if (T.internalRows) warns.push(`<b>${fmtN(T.internalRows)} ${T.internalRows === 1 ? "строка говорит" : "строк говорят"} о самих фактах, а не о товаре</b> («патентный скан не передан», «null»): производителю это бесполезно, а факт обычно передан — перезапустите шаг 3 или перепишите строку.`);
    if (T.summaryUnverified?.length) warns.push(`В итоговой фразе есть числа, которых нет среди фактов расчёта: <b>${T.summaryUnverified.map((n) => fmtN(n)).join(", ")}</b>.`);
    const sumWarn = warns.length ? `<div class="notice" style="margin:.3rem 0">${warns.join(" ")} Проверьте вручную.</div>` : "";
    return head + btns + sumWarn + `<p${ed} data-tz-summary>${esc(T.summary)}</p>
      <div class="tablewrap"><table class="tztable"><thead><tr><th>Раздел</th><th>Параметр</th><th>Требование</th><th>Обоснование</th><th>Приоритет</th><th>Источник</th>${o.static ? "" : "<th></th>"}</tr></thead><tbody>${rows}</tbody></table></div>
      ${T.openQuestions?.length || !o.static ? `<h4>Открытые вопросы к производителю</h4><ul>${(T.openQuestions || []).map((q, i) => `<li${ed} data-tz-q="${i}">${esc(q)}</li>`).join("")}</ul>${o.static ? "" : '<button data-action="tz-addq" class="noprint" style="font-size:.8rem">＋ Вопрос</button>'}` : ""}
      <p class="muted" style="font-size:.8rem">Составлено ${fmtDate(T.generatedAt)} · ${aiBy(o, T.model)}${T.editedAt ? ` · правки ${fmtDate(T.editedAt)}` : ""}. Числа — из расчётов приложения; регуляторные и патентные пункты — подсказки, не юридическое заключение.</p>`;
  }

  const TIPS = {
    // этап 3 — SEO-листинг (spec 017)
    "Целевые ключи": "Запросы, по которым продаётся ниша: объём из Cerebro, доли кликов из POE, воронка из SQP. Чужие бренды и ASIN-фразы отсеяны — их в свой листинг не берут.",
    "Ключей в работе": "Сколько запросов взято в работу из всех найденных: берутся самые весомые, сначала те, по которым в SQP есть покупки.",
    "Продаж ниши по ключам": "Сколько штук ниша продаёт в месяц по целевым ключам — оценка Helium 10 (Keyword Sales), а не факт Amazon. Для нового листинга это единственный доступный признак «по этому запросу покупают»: SQP выдаётся только по своим ASIN.",
    "Покупают у нас": "По этим запросам покупки есть в вашем SQP. Отчёт выдаётся только по своим ASIN, поэтому карточка появляется, лишь когда вы уже торгуете в этой нише.",
    "Продажи/мес": "Оценка Helium 10: сколько штук ниша продаёт по этому запросу за месяц. Оценка, а не факт Amazon.",
    "Конверсия ниши": "Доля поисков по запросу, которые закончились покупкой — по всей нише, из POE. Высокая конверсия при скромном объёме часто выгоднее большого, но «смотрящего» запроса.",
    "Обязательных": "Ключи, которые стоят в тайтлах у большинства конкурентов. Без них товар просто не найдут — это не место для оригинальности.",
    "Белых пятен": "Объём выше медианы, но в тайтлах нет ни у кого. Место, которое можно занять дёшево, пока его не заняли другие.",
    "keywords|В тайтле": "У скольких конкурентов все значимые слова этого ключа стоят в тайтле. Порядок слов не важен: Amazon индексирует слова, а не фразу целиком.",
    "keywords|В буллетах": "То же самое по буллетам конкурентов — туда уходят ключи, которые не влезли в тайтл.",
    "keywords|В характеристиках": "То же по полям характеристик: там ключи индексируются, но покупатель их почти не читает.",
    // этап 2 — конфигурация продукта (spec 010)
    "Конфигурация продукта — этап 2": "Какие характеристики товара собирают выручку ниши: приложение загружает страницы листингов, AI заполняет таблицу по схеме полей, доли считаются по выручке ASIN из Xray.",
    "Доминирующая конфигурация": "По каждому полю — значение с наибольшей выручкой ниши. Это «база» товара: так выглядит то, что покупают чаще всего.",
    "config|Поле": "Характеристика из схемы полей ниши (тип подключения, материал, комплектация…). Схему предлагает AI, правит менеджер.",
    "config|Значение": "Значение поля с наибольшей выручкой; ниже — следующие по выручке. «Нет данных» в доминанту не входит.",
    "config|Доля выручки": "Часть выручки ниши (ASIN Revenue из Xray), которая приходится на листинги с этим значением.",
    "config|Доля листингов": "Часть листингов ниши с этим значением. Если доля выручки заметно выше доли листингов — значение продаётся лучше среднего.",
    "config|Средняя цена": "Средняя цена листингов с этим значением. Сравнивайте с медианой поля: дороже при большей доле выручки — премия.",
    "config|Премия": "★ — значение, у которого доля выручки выше доли листингов, а средняя цена выше медианы поля: за него покупатель готов платить больше.",
    "config|Покрытие": "Доля листингов, где значение поля найдено в тексте (тайтл, буллеты, характеристики). Ниже 70 % — смотрите таблицу и правьте вручную.",
    "config|ASIN": "Листинг из Xray. Ссылка открывает страницу Amazon. Строки отсортированы по выручке.",
    "ТЗ производителю": "Техническое задание, собранное AI из фактов этапов 1–2: доминирующая конфигурация, отзывы, регуляторика, патенты, цены. Числа — только из расчётов; текст можно править и скачать DOCX.",
    "Предлагаемая товарная линейка": "Не один товар, а набор: главный плюс варианты по той характеристике, по которой варианты делают в этой нише. 88,6 % выручки ниши (медиана) принадлежит карточкам из нескольких вариаций — а весь остальной этап 2 описывает один товар.",
    "productLine|Характеристика": "Поле схемы, значения которого различаются МЕЖДУ вариациями одной карточки. Это и есть ось линейки. Поле, одинаковое внутри карточки, — свойство товара, а не ось.",
    "productLine|Меняется в карточках": "В скольких карточках с несколькими вариациями у этого поля встречаются разные значения. Поле, меняющееся в нуле карточек, делит рынок, а не линейку: марки делают либо одно, либо другое.",
    "productLine|Доля": "Та же величина в процентах. Ось берётся, только если она меняется не меньше чем в 20 % карточек — порог выбран замером на 67 живых нишах.",
    "productLine|Весомых значений": "Сколько значений этого поля держат не меньше 10 % выручки поля. Ось годится только при двух и больше: иначе предлагать вариант не из чего.",
    "productLine|Всего значений": "Сколько разных значений встретилось. Сотни значений при высокой частоте смены — признак свободного текста (аромат, уникальные фичи), а не оси линейки.",
    "productLine|Роль": "Главный товар — ваш выбор в «Цене вашей конфигурации» (по умолчанию доминирующая конфигурация). Варианты отличаются от него ровно по одной характеристике.",
    "productLine|Значение": "Значение оси у этого товара. Взято из таблицы характеристик этапа 2, а не из ключевых слов: слово из ключей вариант породить не может.",
    "productLine|Доля выручки поля": "Какая доля выручки по этой характеристике приходится на это значение. Считается только по листингам, где поле заполнено, — иначе пустые клетки искажали бы картину.",
    "productLine|Листингов": "Сколько листингов ниши имеют это значение. «Много денег» и «много товаров» — разные вещи, и расхождение между ними само по себе сигнал.",
    "productLine|Цена аналогов": "Медиана цен листингов с таким же сочетанием характеристик, взвешенная выручкой — тот же расчёт, что в «Цене вашей конфигурации». Рядом — на скольких аналогах посчитано и сколько характеристик совпало.",
    "productLine|Спрос в ключах": "Суммарный объём поиска фраз со словом этого значения. У размерных и числовых значений не ищется: «12» или «20x20x1» со словом запроса не сопоставить. «Не найдено» — это не нулевой спрос.",
    "tz|Раздел": "Группа требований: конструкция, материалы, комплектация, размеры и вес, функции, упаковка, качество, сертификация, отличия от конкурентов.",
    "tz|Параметр": "Что задаём производителю: узел, материал, функция, элемент комплектации.",
    "tz|Требование": "Измеримая формулировка для производителя. Правится прямо в таблице.",
    "tz|Обоснование": "Почему требование именно такое, с числом из расчётов. Пометка «проверьте число» — число не найдено среди фактов приложения.",
    "tz|Приоритет": "Обязательно — без этого товар не соответствует доминирующей конфигурации или требованиям рынка; желательно — отличие или улучшение.",
    "tz|Источник": "Откуда факт: поле схемы, отзывы POE, регуляторный триггер, патентный скан, цены.",
    "Цена вашей конфигурации": "Сколько стоят листинги ниши с такой же конфигурацией, как ваша: медиана их цен (вес — выручка), вход P25 и потолок P75, цена с учётом купонов и ориентир себестоимости. Значения полей меняются в списках выше.",
    // spec 030 — обобщение собранных отзывов. Ключ со «reviews|» — уточнение для секции:
    // слово «Признак» встречается и в других таблицах, а объясняется здесь совсем другое.
    "Что хвалят и что ругают": "Обобщение по собранным отзывам. Источник присылает его вместе с отзывами — отдельно за него не платят. Отвечает на вопрос, которого не видно ни по средней оценке, ни по темам POE: что именно у товара ломается.",
    "По всей нише": "Признаки сложены поперёк товаров: видно, что ругают у всех, а что — у одного. Числа складываются, а не усредняются по товарам, иначе маленький товар весил бы столько же, сколько большой.",
    "reviews|Признак": "Короткое название темы, по которой покупатели высказываются: размер, материал, стойкость к царапинам. Считает источник ПО ВСЕМУ товару, а не только по оплаченным отзывам, — поэтому упоминаний бывает в разы больше, чем собрано.",
    "reviews|Упоминаний": "Сколько раз эту тему вообще задели. «Хвалят» плюс «ругают» всегда даёт ровно это число — равенство держит база, и запись с расхождением в неё не ляжет.",
    "Доля всех жалоб": "Какая часть ВСЕХ жалоб ниши пришлась на эту тему. Знаменатель один на всю таблицу, поэтому строки сравнимы между собой — по этому числу таблица и отсортирована.",
    "Ругают, % упоминаний": "Какая часть упоминаний ЭТОЙ темы — недовольные. Знаменатель свой у каждой строки, сравнивать строки по нему нельзя: три жалобы из семи дают 43 %, а сорок одна из ста пятидесяти девяти — 26 %.",
    "Промо в нише": "Какая часть выручки ниши продаётся со скидкой — купон, дил, акция «купи N» или цена ниже List Price (Subscribe & Save показан отдельно и в оценку не входит). По страницам листингов на дату загрузки. Массово — идёт борьба ценой.",
    "config|Промо": "Промо на странице листинга: −N % — скидка от List Price, купон, дил, S&S — Subscribe & Save, акции «купи N». Снимок на дату загрузки страницы.",
    "config|Ваше значение": "Значение поля, выбранное для вашего товара в списках выше (по умолчанию — доминанта ниши).",
    "config|Доминанта": "Значение поля с наибольшей выручкой ниши.",
    "config|Средняя цена значения": "Средняя цена листингов ниши с этим значением поля.",
    "config|Δ цены к доминанте": "Насколько средняя цена выбранного значения отличается от средней цены доминирующего: за что покупатели платят больше или меньше.",
    "Открытые вопросы к производителю": "Что уточнить до заказа партии: то, для чего в данных не хватило фактов.",
    // секции
    "Обзор": "Главные цифры ниши одним взглядом. Цвет плитки — статус показателя по порогам методики.",
    "Критерий 1 — Рыночный контекст": "Восемь рыночных показателей ниши (1a–1h). Нужно минимум 6 чётких «OK»; пограничные значения в счёт не идут.",
    "Деньги по коридорам цен": "Сколько выручки ниши и сколько листингов в каждом коридоре цен. Шаг круглый, границы по 2-му и 98-му процентилю, хвосты сведены в крайние коридоры и помечены — иначе один дорогой листинг растянул бы шкалу. По ВСЕЙ нише из Xray; ценовой диапазон анализа не фильтрует её, а отмечается на ней.",
    "Живая экономика": "Ползунки для быстрых «а что, если»: меняете цену, себестоимость, CPC, конверсию или цель продаж — все расчёты обновляются сразу, без AI.",
    "Экономика — Gate 1 / Gate 2": "Два обязательных теста юнит-экономики: Gate 1 — прибыль без рекламы, Gate 2 — выживает ли прибыль после расходов на рекламу.",
    "Экономика": "Юнит-экономика товара. Считается только из чисел менеджера: без цены и себестоимости от поставщика раздел пуст.",
    "Бюджет первой закупки и стоп-вопросы": "Сколько денег нужно на запуск и четыре вопроса, любой ответ «нет» на которые останавливает анализ.",
    "Деньги по месяцам": "Помесячный сценарий запуска: оплата партий, разгон продаж, реклама и остаток денег. Показывает, сколько денег максимум будет вложено и когда они вернутся.",
    "Трафик по ключам": "Поисковый спрос: по каким запросам покупатели находят товар, насколько трафик сосредоточен в одном-двух ключах и сколько стоит клик.",
    "Вход в нишу: трафик, новички, отзывы": "Реально ли новому листингу сюда зайти: какая доля кликов покупателей нужна под вашу цель продаж и как живут те, кто вошёл недавно.",
    "Конкурентная карта": "Кто делит выручку ниши: доли брендов, лидер, барьер отзывов и 20 самых продаваемых товаров.",
    "Конкуренты": "Кто делит выручку ниши. Загрузите Xray или POE.",
    "Ценовые сегменты": "Ниша, разбитая на три равные по числу товаров ценовые группы. Сегмент, где доля выручки заметно больше доли товаров, — недообслужен.",
    "Цена ниши": "По какой цене в нише реально покупают.",
    "Доля года ниже обычного спроса": "Сколько времени ниша провела в просадках: недель ниже 70 % обычного уровня, подряд не меньше двух. Считается от имеющейся истории, а не от 52 недель.",
    "Средняя глубина просадок": "Насколько в среднем спрос в просадках ниже обычного уровня ниши. Считается только по неделям внутри просадок.",
    "Период просадки": "Месяцы самой длинной просадки. Закупать партию имеет смысл до неё, а не во время.",
    "Сезонность и тренд": "Недельная динамика поиска, концентрации брендов и цены за последний год по данным Amazon (POE).",
    "Структура ниши: сейчас / квартал назад / год назад": "Как меняется ниша: число товаров и брендов, запуски, отзывы, доля рекламы. Рост числа продавцов при падении спроса — плохой знак.",
    "Тональность отзывов": "О чём покупатели пишут в отзывах по всей нише. Негативные темы — готовые требования к вашему товару.",
    "Патенты / FTO": "Предварительная проверка: не защищена ли патентом ваша ключевая фича. FTO (freedom to operate) — право продавать, не нарушая чужих патентов. Это скрининг, не заключение юриста.",
    "Критерии 1–8 против доминирующего игрока": "Дополнительная проверка, когда у одного бренда больше четверти ниши: можно ли его потеснить. Нужно 6 из 8 зелёных, критерии 6 и 8 обязательны.",
    "Scorecard": "Сводная оценка ниши в процентах по пяти осям с весами: рынок, конкуренция, экономика, соответствие бренду, операционный риск. От 60 % — Go.",
    "Сверка источников": "Один и тот же показатель из разных отчётов. Расхождение до 10 % — шум, 10–30 % — берём осторожную цифру, больше 30 % — источники меряют разное, усреднять нельзя.",
    "Пограничные значения": "Показатели, которые отстоят от своего порога не больше чем на 15 %. Данные — оценки с погрешностью, поэтому такие решения стоит перепроверить.",
    "Чеклист рисков и compliance": "Юридические и операционные риски, которые менеджер отмечает сам, плюс автоматические регуляторные триггеры по словам ниши.",
    "Выводы по правилам": "Максимальный вердикт, который допускают формальные правила методики, и причины ограничений. AI не может поставить вердикт мягче.",
    "AI-вердикт и рекомендации": "AI получает только итоговые цифры дашборда (не файлы) и объясняет картину словами: вердикт, гейты, гипотезы отличия, следующие шаги.",
    // заголовки внутри секций
    "Критерий 2 — детальная экономика": "Одиннадцать показателей экономики на горизонте 90 дней. Нужно 8 «OK», при этом прибыль на юнит, ROI и маржа с рекламой обязательны.",
    "Четыре стоп-вопроса": "Быстрый отсев: бюджет, ROI ≥ 150 %, выручка первой страницы ≥ $500 тыс. в месяц, возможность отличиться. Любое «нет» — дальше можно не анализировать.",
    "Новые участники": "Листинги возрастом от 2 до 24 месяцев, которые уже заметны покупателям. Их продажи и отзывы — реалистичный ориентир для вашего старта.",
    "Срок до планки отзывов": "Сколько месяцев уйдёт, чтобы набрать столько отзывов, сколько у недавних новичков: (планка − отзывы Vine) ÷ доля покупателей с отзывом ÷ продажи в месяц.",
    "Регуляторные триггеры": "Слова в названии ниши, заголовках и запросах, за которыми стоят требования ведомств США. Подсказка, что проверить до заказа партии, — не юридический вывод.",
    "Gate 1 — без рекламы": "Прибыль с одной штуки до рекламы: цена − себестоимость − доставка − комиссия Amazon − FBA. Проходит при марже выше 30 % и прибыли выше $15 (для товаров дешевле $25 — марже выше 40 %).",
    "ROI без рекламы": "Прибыль с единицы ДО рекламы, делённая на полную себестоимость (товар + доставка). Норма — от 150 %; выше 200 % — повод перепроверить данные. Не путать с 2j — ROI после рекламы за 90 дней, он всегда ниже.",
    "Gate 2 — стресс-тест рекламы": "Остаётся ли прибыль после рекламы. Реклама на одну продажу = CPC ÷ конверсия × доля продаж через рекламу. Тест пройден, если прибыль положительна при конверсии 12 % и ниже.",
    "Маржа без / с рекламой": "Две разные цифры: маржа из калькулятора Amazon и маржа после реальных расходов на рекламу. Решения принимают по второй.",
    "Net after ads по CVR": "Прибыль с одной штуки после рекламы при разной конверсии. Точка — ваша текущая конверсия; красный пунктир — безубыточная конверсия, левее неё реклама съедает всю прибыль; серый пунктир — ноль.",
    "Партия": "Сколько штук и денег нужно на одну партию: продажи в день × срок поставки (производство + доставка + приёмка Amazon).",
    "Нужно всего": "Две партии плюс резерв на рекламу — правило методики, чтобы не остаться без товара после запуска.",
    "Пик вложений": "Максимальная сумма, которая одновременно будет вложена в товар и рекламу до того, как продажи начнут её возвращать. С ней сравнивается ваш бюджет.",
    "Бюджет": "Ваши деньги на запуск. Дефицит до 15 % от потребности считается допустимым («почти»).",
    "Наценка": "Цена продажи, делённая на полную себестоимость. Ориентир: дешёвому товару нужна наценка около 5×, дорогому хватает 3,3×.",
    "Партий / штук": "Сколько партий сценарий закупил за горизонт и сколько штук всего. Партии дозаказываются заранее, чтобы товар не закончился.",
    "Деньги вернулись": "Первый месяц, после которого накопленный итог больше не уходит в минус — даже в месяцы оплаты следующих партий.",
    "Итог на конец": "Накопленный денежный результат в последний месяц сценария. Товар, оставшийся на складе, в него не входит и показан отдельно по себестоимости.",
    "Поисковый объём, нед.": "Сколько раз в неделю покупатели искали запросы ниши. По времени ниже обычного уровня считается сезонность (1g).",
    "Топ-5 брендов, click share": "Какая доля кликов достаётся пяти крупнейшим брендам. Рост линии — ниша концентрируется.",
    "Средняя цена, $": "Средняя цена продаж в нише по неделям. Устойчивое падение — признак ценовой войны.",
    "Негатив — готовые ТЗ-требования": "Темы жалоб и доля отзывов, где они встречаются. Частая системная жалоба — готовое требование к вашему товару.",
    "Позитив — что не сломать": "За что покупатели хвалят товары ниши. Эти свойства при доработке нельзя ухудшить.",
    "Гейты": "Статусы гейтов считает приложение по правилам; AI только объясняет их словами.",
    "Следующие шаги": "Один–три конкретных действия, которые закроют главные пробелы в данных или рисках.",
    "Гипотезы дифференциации": "Идеи отличия товара, выведенные из жалоб покупателей, с измеримым требованием для технического задания.",
    "Рекомендации": "Советы AI по приоритету: красные — сделать до решения о запуске.",
    "Цена / комплектация": "Соображения AI о цене и размере упаковки с опорой на проверенных конкурентов.",
    "Риски": "Что может сломать запуск: от экономики до требований ведомств.",
    "Запросы": "Поисковые запросы, которыми AI искал патенты. Их можно открыть и проверить вручную.",
    "Потолок по правилам": "Самый мягкий вердикт, который допускают правила методики при текущих данных. После AI-анализа здесь появится вердикт AI — он не может быть мягче.",
    "Вердикт AI": "Вердикт модели. Если он оказался мягче правил, приложение понижает его до допустимого и помечает это.",
    // плитки обзора
    "Выручка ниши": "Сумма месячной выручки всех товаров отчёта Xray (1a). Порог — $500 тыс. в месяц. По одному POE это грубая оценка, которая сильно занижает.",
    "Средняя цена": "Медиана цены «проверенных» конкурентов — с сотней отзывов и больше (1b). От $30 — хорошо, $25–30 — погранично.",
    "Adj. SV": "Скорректированный поисковый объём: запросы главного ключа плюс 40 % от суммы остальных ключей кластера (1c). Порог — 3 000 в месяц.",
    "competitors|Отзывы": "Сколько отзывов у товара; в сравнении с нишей — среднее и медиана по товарам.",
    "entry|Отзывы": "Сколько отзывов у листинга: все оценки по Xray, а без него — отзывы с текстом по POE.",
    "Отзывы": "Среднее и медиана числа отзывов у товаров ниши (1d). Статус считается по МЕДИАНЕ: вопрос в том, сколько отзывов у того, с кем придётся конкурировать, а среднее задирают несколько гигантов. Меньше 300 — барьер низкий.",
    "Top brand": "Доля крупнейшего бренда (1e). От 25 % бренд считается доминирующим, и включаются критерии 3–8.",
    "Концентрация": "Насколько деньги ниши собраны у немногих марок (1f): сумма квадратов долей выручки брендов, шкала 0…10 000. Меньше 1500 — за лидером есть место, 2500 и больше — рынок держат немногие.",
    "Три сценария продаж": "Одна и та же цель, но три скорости выхода на неё. Какой дороже — зависит от ниши: быстрый рост требует более частых дозаказов, а медленный дольше держит деньги в товаре. Приложение считает все три и называет самый требовательный, а если пик задаёт первая партия — говорит, что выбор скорости ничего не меняет.",
    "План измерений после запуска": "Что отслеживать, как часто и при каких значениях вмешиваться. Пороги посчитаны из экономики ИМЕННО ЭТОЙ ниши, поэтому у другой ниши они будут другими. Сами показатели после запуска смотрите в своём аккаунте продавца.",
    "Деньги у летаргичных": "Какая доля выручки ниши приходится на марки, чьи отзывы обгоняют продажи. Ответ на вопрос «сколько здесь плохо охраняемых денег». На вердикт не влияет.",
    "Состояние брендов": "Отзывы копятся годами, а выручка мерится за месяц. Расхождение показывает марку, которую когда-то покупали все, а теперь нет — её оффер проще всего перебить.",
    "Доля отзывов": "Сколько из всех отзывов ниши собрал этот бренд. Это запас за всю жизнь листингов, а не за месяц — поэтому он и может обгонять текущую долю выручки.",
    "Летаргия": "Доля отзывов, делённая на долю выручки. Ровно 1,00 — одно соответствует другому. Больше 2 у крупной марки — спящий гигант. У мелкой марки большое значение ничего не значит: чаще всего это мёртвый листинг.",
    "Топ-5 брендов": "Доля пяти крупнейших брендов вместе (1f). Меньше 45 % — рынок раздроблен, больше 65 % — поделён.",
    "SV ниши T360": "Сколько раз за последние 360 дней покупатели искали запросы этой ниши (данные Amazon POE).",
    "SV ниши за год": "Сколько раз за год покупатели искали запросы этой ниши: сумма двенадцати последних месячных точек Amazon. Умножать число за 30 дней на 12 нельзя — вышел бы выдуманный год.",
    "Слабых месяцев из 12": "Сколько из двенадцати последних месяцев спрос был ниже 70 % обычного. Не больше одного — ниша ровная, три и больше — сезонная. По месяцам судить грубее, чем по неделям.",
    "Товары / бренды": "Сколько товаров и брендов Amazon относит к нише.",
    "Спонсорских": "Доля товаров ниши, которые рекламируются. Выше 80 % — рекламная война, клики дорогие.",
    "Конверсия поиска": "Какая доля поисков заканчивается покупкой. Ниже 1 % — покупатели не находят то, что ищут: спрос не удовлетворён.",
    "Возвраты": "Доля возвратов по нише за 360 дней. Высокая доля съедает маржу и указывает на проблему качества.",
    "Критерий 1": "Сколько из восьми рыночных показателей зелёные. Порог — 6 из 8.",
    // трафик
    "SV core": "Сколько раз в месяц ищут главный ключ.",
    "Доля топ-2 ключей": "Какая часть всего поискового объёма приходится на два самых крупных запроса. Больше 80 % — весь трафик держится на двух ключах, это риск.",
    "Релевантных ключей": "Сколько запросов с заметным объёмом подходят вашему товару. Нужно не меньше 30.",
    "Продаж по кластеру": "Сколько штук в месяц продаётся по ключам кластера (Keyword Sales из Cerebro). Продают ключи, а не объём поиска.",
    "Групп ключей": "Сколько смысловых групп запросов ведут к товару. Нужно не меньше трёх — тогда трафик не зависит от одной формулировки.",
    "Топ-20 продуктов": "Какая доля кликов достаётся двадцати самым кликаемым товарам. Выше 70 % — новичку мало что остаётся.",
    "Запрос": "Поисковая фраза покупателя.",
    "SV/мес": "Сколько раз в месяц ищут эту фразу.",
    "Тренд": "Рост поискового объёма фразы к прошлому году (колонка Search Volume Trend в Helium 10). Рост больше чем в шесть раз показан множителем: «×96» значит, что год назад объём был почти нулевой и вырос примерно в 96 раз.",
    "Bid": "Рекомендованная ставка за клик в рекламе Amazon по этой фразе. Ставка главного ключа подставляется как CPC по умолчанию.",
    "Конкур. товаров": "Сколько товаров Amazon показывает по этой фразе.",
    "Click share": "Доля кликов покупателей, которая достаётся товару или запросу внутри ниши.",
    "ABA click %": "Доля кликов трёх самых кликаемых товаров по фразе (Amazon Brand Analytics). Чем выше, тем труднее пробиться.",
    // конкуренты
    "Лидер": "Бренд с наибольшей долей выручки (или кликов, если загружен только POE).",
    "Отзывов у лидера": "Сколько отзывов накопил самый крупный бренд. Вывод о преодолимости барьера делается НЕ по этому числу, а по тому, с чем входили в нишу недавние новички: лидер с 26 тысячами отзывов ничего не говорит новому листингу, если вошедшие обходились шестьюдесятью. Когорты новичков нет — остаётся оценка по лидеру, и это сказано.",
    "Игроков с ≥100 отзывов": "Сколько брендов уже закрепились в нише.",
    "Топ-5 / топ-10 / топ-20": "Доля выручки у пяти, десяти и двадцати крупнейших брендов.",
    "Доля лидера": "Доля крупнейшего бренда внутри выбранного ценового диапазона и во всей нише.",
    "Медиана цены": "Цена «посередине»: половина товаров дешевле, половина дороже.",
    "Бренд": "Бренд из отчёта. Свой бренд подсвечивается, если указан в панели.",
    "ASIN / товар": "Идентификатор товара на Amazon — ссылка открывает листинг.",
    "Цена": "Текущая цена по Xray; по POE — средняя за 360 дней.",
    "Продажи": "Оценка продаж в штуках за месяц (Helium 10 Xray).",
    "Выручка": "Оценка выручки за месяц (Helium 10 Xray).",
    "★": "Средний рейтинг товара.",
    "Создан": "Дата создания листинга по Xray — по ней считается возраст товара.",
    // цены
    "Сегмент": "Entry — дешёвая треть товаров, Mid — средняя, Premium — дорогая.",
    "Диапазон": "Границы цен сегмента.",
    "Доля товаров": "Какая часть товаров ниши попадает в сегмент.",
    "Доля выручки": "Какая часть выручки ниши приходится на сегмент. Больше доли товаров — сегмент недообслужен.",
    "Доля кликов": "Какая часть кликов покупателей приходится на сегмент.",
    "Цена по кликам покупателей": "Цена ниши, взвешенная долей кликов: дорогой товар, на который никто не кликает, её не завышает. Это цена, которую покупатели реально рассматривают.",
    "Обычная средняя / медиана": "Простое среднее и медиана цен — каждый товар с одинаковым весом, даже если его никто не покупает.",
    "Медиана проверенных": "Медиана цены конкурентов с сотней отзывов и больше — показатель 1b.",
    "Ваша цена": "Цена из панели. Сильное отклонение от цены по кликам должно быть осознанным: премиум или демпинг.",
    // вход в нишу
    "Продаж на 1 % кликов ниши": "Сколько штук в месяц приносит один процент кликов покупателей. Считается по товарам, которые есть и в Xray (продажи), и в POE (доля кликов); показана медиана.",
    "Нужная доля кликов": "Ваша цель продаж в месяц, делённая на продажи на 1 % кликов. Столько внимания покупателей придётся отвоевать.",
    "Товаров с такой долей": "У скольких товаров ниши уже есть доля кликов не меньше нужной вам. Ноль — такой доли нет ни у кого, цель нереалистична.",
    "Оценка": "Сравнение нужной доли кликов с долями новичков ниши. Порог предварительный и на вердикт не влияет.",
    "Продажи новичков": "Медианные продажи недавно вошедших листингов — реалистичный уровень первых месяцев. С него стартует сценарий «Деньги по месяцам».",
    "Отзывы новичков": "Медиана отзывов у недавно вошедших листингов — планка, которую реально нужно догнать.",
    "Доля кликов новичков": "Сколько кликов ниши получают недавно вошедшие листинги: медиана и лучший результат.",
    "Планка": "Сколько отзывов нужно набрать, чтобы выглядеть не хуже недавних новичков.",
    "У лидера": "Отзывы самого крупного бренда — для сравнения. Догонять нужно не его.",
    "Срок": "За сколько месяцев набирается планка отзывов.",
    "При целевых продажах": "Срок до планки, если сразу продавать столько, сколько задано целью «Продаж в день».",
    "При продажах новичков": "Срок до планки при продажах, как у недавних новичков, — реалистичнее для первых месяцев.",
    "Возраст": "Сколько месяцев листингу: по дате создания из Xray, а без неё — по дате запуска из POE.",
    "Доля": "Доля кликов покупателей ниши, которую получает товар.",
    "Продажи/мес": "Оценка продаж в штуках за месяц по Xray.",
    // деньги по месяцам
    "Месяц": "Месяц от оплаты первой партии. «Продажи N» — какой по счёту месяц продаж.",
    "Заказ, шт": "Сколько штук заказано в этом месяце и сколько пришло на склад из прошлых заказов.",
    "Оплата партии": "Оплата заказанной партии по полной себестоимости (товар + доставка), в нулевом месяце — вместе со стартовыми расходами.",
    "Продано": "Сколько штук продано. «Нет в наличии» — товара не хватило на весь спрос месяца.",
    "Поступления": "Выручка минус комиссия Amazon и сбор FBA. Себестоимость здесь не вычитается — она уже оплачена вместе с партией.",
    "Реклама": "Расходы на рекламу: продажи × доля продаж через рекламу × CPC ÷ конверсия. Пока отзывов меньше планки, конверсия снижена.",
    "За месяц": "Поступления минус реклама и оплаты этого месяца.",
    "Итог": "Накопленный результат с начала. Самое глубокое отрицательное значение — пик вложений.",
    "Склад": "Остаток товара на конец месяца, штук.",
    "cashflow|Отзывы": "Сколько отзывов накоплено: отзывы программы Vine плюс доля покупателей, оставляющих отзыв. Доля считается по новичкам этой ниши; когда когорты не хватает, остаётся умолчание, и это помечено допущением.",
    // критерии, scorecard, сверка, патенты, регуляторика
    "Основание": "На чём держится статус: «данные» — прямые данные ниши, «допущение» — оценка или AI-скан, «решение» — ваш план. В счёт идут только «данные».",
    "Market": "Рынок: размер ниши, спрос, сезонность, успешность запусков, структура трафика. Вес 25 %.",
    "Competition": "Конкуренция: концентрация брендов, барьер отзывов, доминирующий бренд, Amazon как продавец. Вес 25 %.",
    "Economics": "Экономика: Gate 1, Gate 2 и ROI. Без себестоимости ось не учитывается. Вес 25 %.",
    "Brand-fit": "Насколько товар подходит вашему бренду и компетенциям. Задаётся вручную в панели «Риски». Вес 15 %.",
    "Op. risk": "Операционный риск: сертификаты, опасные грузы, патенты, короткий жизненный цикл. 10 — риск низкий. Вес 10 %.",
    "Расхождение": "Разница между двумя источниками относительно большего из значений.",
    "Вывод": "Что делать с расхождением: усреднить, взять осторожную цифру или разбираться, почему источники меряют разное.",
    "Риск": "Оценка AI, насколько патент пересекается с вашим товаром. Высокий — до проверки патентным поверенным входить нельзя.",
    "Что защищает независимый claim": "Суть главного пункта формулы патента — именно он определяет, что запрещено повторять.",
    "Пересечение с нашим ТЗ": "Какие признаки вашего товара совпадают с защищённым в патенте.",
    "Design-around": "Как изменить конструкцию, чтобы не попасть под патент.",
    "Приоритет / срок": "Дата приоритета и примерная дата окончания действия. Истёкший патент не опасен.",
    "Ведомство": "Кто регулирует: FDA — еда, косметика, медизделия; EPA — средства против вредителей и микробов; CPSC — безопасность, детские товары; FCC — электроника и радио.",
    "Что это значит для входа": "Какие документы, испытания или ограничения следуют из требования.",
    "Где сработало": "Какие слова и где найдены: в названии ниши, в заголовках конкурентов или в поисковых запросах.",
    "structure|Успешных запусков": "Сколько новых товаров за год вышли на устойчивые продажи. Делится на число запусков в показателе 1h.",
    "structure|Запусков за 360 дн": "Сколько новых товаров появилось в нише за год.",
    "structure|OOS rate, %": "Как часто товары ниши отсутствуют в наличии. Высокое значение — поставщики не справляются со спросом.",
    "structure|Спонсорских, %": "Доля товаров, которые рекламируются. Выше 80 % — рекламная война.",
    "structure|Топ-5 продуктов, click %": "Доля кликов пяти самых кликаемых товаров (не брендов).",
    "structure|Prime, %": "Доля товаров с доставкой Prime — почти всегда это FBA.",
    // статусы и источники
    "OK": "Показатель в хорошей зоне и идёт в счёт.",
    "ПОГРАНИЧНО": "Между хорошей и плохой зоной. В счёт «N из 8» не идёт.",
    "НЕ OK": "Показатель в плохой зоне.",
    "нет данных": "Для расчёта не хватает файла или поля. Это не «плохо», а «неизвестно».",
    "ожидает": "Ждёт ввода менеджера — обычно цены и себестоимости.",
    "Xray": "Helium 10 Xray: товары первой страницы выдачи с продажами, выручкой, отзывами.",
    "Cerebro": "Helium 10 Cerebro: поисковые запросы, по которым ранжируются конкуренты, с объёмами и ставками.",
    "POE": "Amazon Product Opportunity Explorer: данные самого Amazon о нише — клики, запросы, тренды, отзывы.",
    "ПРОКСИ POE": "Грубая оценка по данным POE вместо точного отчёта Helium 10. Требует сверки.",
    "вручную": "Значение введено менеджером в панели «Ручные метрики» и заменяет расчётное.",
    "SQP": "Search Query Performance из Brand Analytics: показы, клики и покупки по запросам — для рынка и для вашего ASIN.",
    // таблица Gate 2
    "CVR": "Конверсия: какая доля кликов заканчивается покупкой.",
    "Ad cost/юнит": "Расход на рекламу в пересчёте на одну проданную штуку: CPC ÷ конверсия × доля продаж через рекламу.",
    "Net after ads": "Прибыль с одной штуки после рекламы.",
    "ACOS": "Расходы на рекламу в процентах от цены продажи.",
  };
  // Пункты с номерами: Критерий 1 (1a–1h), Критерий 2 (2a–2k), критерии 1–8 (k1–k8).
  const KEY_TIPS = {
    "1a": "Размер ниши: сумма месячной выручки товаров первой страницы. Порог — $500 тыс. в месяц: в маленькой нише не хватит места.",
    "1b": "Медиана цены конкурентов с сотней отзывов и больше. От $30 — хорошо: в дешёвом товаре реклама съедает прибыль.",
    "1c": "Спрос: запросы главного ключа плюс 40 % остальных ключей кластера. Порог — 3 000 в месяц.",
    "1d": "Барьер входа по отзывам: среднее по нише. Меньше 300 — догнать реально, больше 1 000 — нет.",
    "1e": "Есть ли хозяин ниши: доля крупнейшего бренда должна быть ниже 25 %, и Amazon не должен продавать сам.",
    "1f": "Концентрация ниши: сумма квадратов долей выручки брендов, шкала от около нуля до 10 000. Меньше 1500 — деньги размазаны, за лидером есть место; 2500 и больше — рынок держат немногие. Прежняя мера, доля топ-5 брендов, зелёной была в одной нише из 65 и не различала ничего.",
    "1g": "Сезонность: какую долю истории ниша прожила ниже обычного спроса. Просадка — не меньше двух недель подряд ниже 70 % обычного уровня; одна праздничная неделя сезонностью не считается.",
    "1h": "Какая доля новых товаров за год вышла на устойчивые продажи. От 30 % — новичкам здесь удаётся закрепиться.",
    "2a": "Ваша цена продажи. Сверяется с медианой проверенных конкурентов: отклонение больше 30 % — красный.",
    "2b": "Себестоимость производства от поставщика. Зелёная только после подтверждения котировкой.",
    "2c": "Конверсия клика в покупку. Для нового листинга реалистично 8–15 %; выше — OK, только если конверсия ниши по POE или рынка по SQP это подтверждает, иначе «погранично» (оптимистично). Ниже 8 % — погранично.",
    "2d": "Цена клика в рекламе. Берётся из рекомендованной ставки главного ключа или вводится вручную.",
    "2e": "Какая доля продаж идёт через рекламу. На старте обычно около 70 %.",
    "2f": "Чистая прибыль с одной штуки после рекламы. Обязательный показатель.",
    "2g": "Расходы на рекламу за 90 дней на целевом уровне продаж — как после разгона. В примечании рядом — те же 90 дней по сценарию разгона из «Денег по месяцам».",
    "2h": "Выручка за 90 дней на целевом уровне продаж — как после разгона. В примечании рядом — те же 90 дней по сценарию разгона.",
    "2i": "Прибыль за 90 дней после рекламы на целевом уровне продаж. В примечании рядом — те же 90 дней по сценарию разгона, где первые месяцы продажи ниже, а реклама дороже.",
    "2j": "ROI С рекламой за 90 дней: прибыль после рекламы ÷ вложенное (товар + реклама). Порог — 20 %. Обязательный показатель. Отличается от карточки «ROI без рекламы» — там реклама не учтена.",
    "2k": "Прибыль после рекламы, делённая на выручку. Порог — 25 %. Обязательный показатель.",
    "k1": "Итог Критерия 1 — рыночный контекст, 6 из 8.",
    "k2": "Итог Критерия 2 — экономика с рекламой.",
    "k3": "Лояльность к бренду: какую долю поиска составляют запросы с именем бренда. Меньше 5 % — покупатели выбирают товар, а не марку.",
    "k4": "Уязвимость лидера: есть ли у него системная жалоба покупателей, которую можно закрыть своим товаром.",
    "k5": "Многоигровое поле: три и больше брендов с заметной долей — значит, в нише уживаются несколько игроков.",
    "k6": "Запас экономики против лидера: выдержите ли вы его цену и рекламное давление. Обязательный критерий.",
    "k7": "Дифференциация: измеримое отличие, которое закрывает жалобу из критерия 4.",
    "k8": "Патентный ландшафт: очевидное улучшение может быть запатентовано. Обязательный критерий.",
  };
  // Поля панели и ползунки: ключ — имя поля (data-input / data-check / data-field / data-axis / data-quick) или "#id".
  const INPUT_TIPS = {
    niche: "Рабочее название анализа — под ним он хранится в истории. По словам названия ищутся и регуляторные триггеры.",
    coreKeyword: "Главный поисковый запрос товара: тот, по которому первая страница Amazon на 80 % состоит из таких же товаров. Не самый объёмный, а самый точный.",
    myBrand: "Если вы уже продаёте в этой нише — укажите бренд: он подсветится в таблицах.",
    myAsins: "Ваши ASIN в этой нише, через запятую.",
    evaluateAsNewEntrant: "Включено — ваш бренд считается обычным конкурентом: оценка «как если бы заходили с нуля». Выключено — вы уже в нише: бренд убирается из доли топ-бренда, топ-5 и планки отзывов (барьер создают чужие), но его выручка остаётся в размере рынка, а позиции видны отдельным блоком.",
    priceMin: "Нижняя граница цен, в которых вы собираетесь продавать. Конкуренты дешевле в расчёт не попадут.",
    priceMax: "Верхняя граница цен. Конкуренты дороже в расчёт не попадут. Спрос и размер рынка всегда считаются по всей нише.",
    price: "Цена, по которой вы будете продавать. Пусто — берётся медиана проверенных конкурентов.",
    cogs: "Себестоимость одной штуки у поставщика. Главное число экономики — без него гейты не считаются. AI его не придумывает.",
    shippingPerUnit: "Доставка от поставщика до склада Amazon в пересчёте на одну штуку.",
    fbaFee: "Сбор Amazon за хранение, сборку и доставку одной штуки. Возьмите из калькулятора FBA или колонки Fees в Xray.",
    referralPct: "Комиссия Amazon с продажи. В большинстве категорий 15 %.",
    returnRate: "Доля возвратов в нише. Берётся из отчёта POE, если он загружен; введённое вручную побеждает. Каждый возврат стоит всей чистой выручки продажи: деньги вернулись покупателю, товар списан, сбор за отправку не вернулся.",
    cpc: "Цена одного клика в рекламе. Пусто — берётся рекомендованная ставка главного ключа из Cerebro.",
    cogsConfirmed: "Отметьте, когда цена получена от поставщика письменно. До этого себестоимость считается оценкой.",
    cvr: "Какая доля кликов превратится в покупки. 10 % — допущение; подсказка под ползунком показывает конверсию по данным ниши.",
    ppcShare: "Какая доля продаж приходит из платной рекламы. На старте обычно 70 %, со временем снижается.",
    unitsPerDay: "Ваша цель продаж. От неё зависят размер партии, деньги по месяцам и доля кликов, которую придётся отвоевать.",
    productionDays: "Сколько дней поставщик делает партию.",
    shippingDays: "Сколько дней партия едет до склада Amazon.",
    receivingDays: "Сколько дней Amazon принимает товар на складе. Обычно около 15.",
    adsReserve: "Деньги, отложенные на рекламу. В помесячном сценарии учитываются, только если цена клика неизвестна.",
    budget: "Сколько денег у вас есть на запуск. Сравнивается с пиком вложений.",
    horizonMonths: "Сколько месяцев продаж просчитывать в сценарии «Деньги по месяцам». По умолчанию 12.",
    rampMonths: "За сколько месяцев продажи вырастут от стартового уровня до цели. По умолчанию 6.",
    startSalesMonthly: "С каких продаж стартует новый листинг. Пусто — медиана продаж новичков ниши, а без данных — разгон с нуля.",
    firstBatchUnits: "Размер первой партии. Пусто — продажи за срок поставки, как принято в методике.",
    startupCosts: "Всё, что платится до первой продажи: фото, образцы, инспекция, Vine, регистрация марки.",
    reviewRate: "Какая доля покупателей оставляет отзыв. 2 % — допущение; если знаете по своим товарам — впишите.",
    vineReviews: "Сколько отзывов даст программа Amazon Vine в первый месяц. Максимум 30.",
    canDifferentiate: "Стоп-вопрос: есть ли у вас измеримое отличие от конкурентов. «Нет» означает No-Go.",
    gatedCategory: "Категория, где для продажи нужно одобрение Amazon.",
    dangerousGoods: "Товар попадает под правила опасных грузов (батареи, аэрозоли, горючее) — дороже хранение и доставка.",
    amazonSells: "Если в нише продаёт сам Amazon, конкурировать с ним почти невозможно. «Авто» определяет это по колонке Seller в Xray.",
    reviewMergingSuspected: "Конкуренты объединяют отзывы разных товаров в один листинг — признак нечестной ниши.",
    certificates: "Нужны ли сертификаты для продажи. Снижает оценку операционного риска.",
    patentSearch: "Итог вашей патентной проверки. Пока «не проверял», вердикт не поднимется выше «Go, условно».",
    trademarkSearch: "Свободно ли название будущего бренда (проверка в USPTO).",
    couponsDealsSaturation: "Сколько товаров в выдаче продаются с купонами и скидками. «Массово» — идёт борьба ценой.",
    designTestScore: "Результат опроса целевой аудитории (PickFu и подобные): доля голосов за ваш дизайн против конкурентов. Нужно от 30 %.",
    lifecycleMonths: "Сколько месяцев такой товар остаётся актуальным. Меньше 25 — риск не успеть окупиться.",
    listingsInSearch: "Сколько листингов Amazon показывает по главному ключу. Больше 3 000 — высокая конкуренция.",
    patentFeature: "Опишите по-английски главную особенность вашего товара — именно её AI будет искать в патентах.",
    brandFit: "Насколько товар подходит вашему бренду и опыту, от 0 до 10. Ось scorecard с весом 15 %.",
    opRisk: "Операционный риск от 0 до 10, где 10 — низкий. «Авто» считает его из галочек чеклиста.",
    "#kw-minsv": "Запросы с объёмом ниже порога не попадают в кластер автоматически.",
    "#kw-mincomp": "Для Cerebro по нескольким ASIN: фраза релевантна, если по ней ранжируется не меньше стольких конкурентов. По умолчанию — число ASIN в отчёте минус один: все конкуренты, кроме одного.",
    "#op-auto": "Считать операционный риск автоматически из галочек чеклиста.",
  };
  const SIDE_TIPS = {
    "Ниша": "Название анализа и главный поисковый запрос товара.",
    "Файлы": "Отчёты Helium 10 (Xray, Cerebro), JSON из POE и, если есть, SQP. Разбираются в браузере; на сервере хранится только результат разбора.",
    "Ключи кластера": "Какие запросы считать вашими. От выбора зависят Adj. SV и оценка трафика.",
    "Исключить бренды": "Бренды из соседней категории, случайно попавшие в отчёт. Исключённые не участвуют в выручке и долях.",
    "Ценовой диапазон анализа": "Сузить анализ конкурентов до цен, в которых вы собираетесь продавать.",
    "Экономика и бюджет": "Ваши числа: цена, себестоимость, сборы, реклама, сроки, бюджет и параметры помесячного сценария.",
    "Риски и compliance": "Чеклист рисков, патентный скан и ручные статусы критериев 3–8.",
    "Ручные метрики Критерия 1": "Заменить расчётное значение показателя своим — например, если есть более точный источник.",
  };

  const usedTips = new Set();
  function labelText(el) {
    const c = el.cloneNode(true); c.querySelectorAll(".chip, small, button, .status, input, output, select, a").forEach((x) => x.remove());
    return c.textContent.replace(/\s+/g, " ").trim().split(" (")[0].replace(/[:：]$/, "").trim();
  }
  function setTip(el, text, focusable) { el.setAttribute("data-tip", text); el.classList.add("has-tip"); if (focusable && !el.hasAttribute("tabindex")) el.setAttribute("tabindex", "0"); }
  /** Помечает только сам текст названия (а не всю строку заголовка): оборачивает первый текстовый узел. */
  function tipOnText(el, text) {
    const node = [...el.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
    if (!node) return setTip(el, text, true);
    const span = el.ownerDocument.createElement("span"); span.textContent = node.textContent.replace(/\s+$/, ""); el.replaceChild(span, node); if (/\s$/.test(node.textContent)) span.after(" "); setTip(span, text, true);
  }
  function annotate(root, sectionId) {
    if (!root || !root.querySelectorAll) return;
    const find = (label) => { for (const k of [sectionId + "|" + label, label]) if (TIPS[k]) { usedTips.add(k); return TIPS[k]; } return null; };
    root.querySelectorAll("[title]").forEach((el) => { if (el.matches("label, th, .chip, small, span, summary") && !el.hasAttribute("data-tip")) { setTip(el, el.getAttribute("title"), false); el.removeAttribute("title"); } });
    root.querySelectorAll(".gate").forEach((g) => { const k = g.querySelector(".id")?.textContent.trim(), name = g.children[1]; if (KEY_TIPS[k] && name && !name.querySelector("[data-tip]")) { usedTips.add(k); tipOnText(name, KEY_TIPS[k]); } });
    if (sectionId === "economics") root.querySelectorAll("tbody td:first-child").forEach((td) => { const k = td.querySelector("b")?.textContent.trim(); if (KEY_TIPS[k] && /^2[a-k]$/.test(k)) { usedTips.add(k); setTip(td, KEY_TIPS[k], true); } });
    if (sectionId === "challenger") root.querySelectorAll("tbody tr").forEach((tr) => { const k = "k" + (tr.querySelector("td b")?.textContent.trim() || ""), td = tr.children[1]; if (KEY_TIPS[k] && td) { usedTips.add(k); setTip(td, KEY_TIPS[k], true); } });
    const labelled = "h2, h3, h4, .tile .k, .verdict .k, th" + (sectionId === "scorecard" || sectionId === "structure" ? ", tbody td:first-child" : "");
    root.querySelectorAll(labelled).forEach((el) => { if (el.hasAttribute("data-tip") || el.querySelector("[data-tip].has-tip:not(.chip)")) return; const t = find(labelText(el)); if (t) tipOnText(el, t); });
    root.querySelectorAll(".status, .chip.src").forEach((el) => { if (el.hasAttribute("data-tip")) return; const t = find(el.textContent.trim()); if (t) setTip(el, t, false); });
    annotateInputs(root);
  }
  /** Подписи полей: ключ — имя поля управляющего элемента. Работает и для панели ввода, и для ползунков в дашборде. */
  function annotateInputs(root) {
    if (!root || !root.querySelectorAll) return;
    root.querySelectorAll("[data-input], [data-check], [data-field], [data-axis], [data-quick], #kw-minsv, #kw-mincomp, #op-auto").forEach((c) => {
      const key = c.dataset.input || c.dataset.check || c.dataset.field || c.dataset.axis || c.dataset.quick, text = INPUT_TIPS[key] || INPUT_TIPS["#" + c.id]; if (!text) return;
      const label = (c.id && root.querySelector(`label[for="${c.id}"]`)) || c.closest("label") || c.closest(".slider")?.querySelector("label"); if (!label) return;
      label.removeAttribute("title"); setTip(label, text, false); usedTips.add("input:" + (key || "#" + c.id));
    });
    root.querySelectorAll("details > summary").forEach((s) => { if (s.hasAttribute("data-tip") || s.querySelector("[data-tip]")) return; const t = SIDE_TIPS[labelText(s).replace(/^\d+\.\s*/, "")]; if (t) tipOnText(s, t); });
  }

  /** Одна всплывающая подсказка на документ: position:fixed, поэтому её не обрезают прокручиваемые таблицы; держится в пределах экрана. */
  function initTips() {
    const doc = document; if (doc.__fbaTips || !doc.body) return; doc.__fbaTips = true;
    const box = doc.createElement("div"); box.className = "tipbox"; box.setAttribute("role", "tooltip"); box.id = "fba-tipbox"; box.hidden = true; doc.body.appendChild(box);
    let cur = null, timer = 0, shownAt = 0;
    const hide = () => { clearTimeout(timer); if (cur) cur.removeAttribute("aria-describedby"); cur = null; box.hidden = true; };
    const place = (el) => {
      const r = el.getBoundingClientRect(), vw = doc.documentElement.clientWidth || window.innerWidth || 1024, vh = window.innerHeight || 768, m = 8;
      box.style.maxWidth = Math.min(340, vw - 2 * m) + "px"; box.style.left = "0px"; box.style.top = "0px";
      const b = box.getBoundingClientRect(); let left = Math.min(Math.max(m, r.left), Math.max(m, vw - b.width - m)); let top = r.bottom + 6; if (top + b.height > vh - m && r.top - b.height - 6 >= m) top = r.top - b.height - 6;
      box.style.left = Math.round(left) + "px"; box.style.top = Math.round(Math.max(m, top)) + "px";
    };
    const show = (el) => { clearTimeout(timer); const text = el.getAttribute("data-tip"); if (!text) return hide(); if (cur && cur !== el) cur.removeAttribute("aria-describedby"); cur = el; shownAt = Date.now(); box.textContent = text; box.hidden = false; el.setAttribute("aria-describedby", box.id); place(el); };
    const target = (e) => (e.target && e.target.closest ? e.target.closest("[data-tip]") : null);
    doc.addEventListener("mouseover", (e) => { const el = target(e); if (!el) return hide(); if (el === cur) return; clearTimeout(timer); timer = setTimeout(() => { if (doc.contains(el)) show(el); }, 120); });
    doc.addEventListener("mouseleave", hide);
    doc.addEventListener("focusin", (e) => { const el = target(e); if (el && el === e.target) show(el); });
    doc.addEventListener("focusout", hide);
    doc.addEventListener("click", (e) => { const el = target(e); if (el && !e.target.closest("input, select, textarea, button, a")) show(el); else hide(); });
    doc.addEventListener("keydown", (e) => { if (e.key === "Escape") hide(); });
    // Переход клавишей Tab сам прокручивает страницу к элементу: сразу после показа подсказку не прячем, а переставляем на новое место.
    window.addEventListener("scroll", () => { if (cur && Date.now() - shownAt < 400 && doc.contains(cur)) place(cur); else hide(); }, true); window.addEventListener("resize", hide);
    doc.__fbaTipsHide = () => { if (cur && !doc.contains(cur)) hide(); };
  }

  // ---------- этап 3: целевые ключи и покрытие конкурентами (spec 017) ----------
  function secKeywords(A, R, o) {
    const S = R.stage3; if (!S) return "";
    const K = S.keywords, C = S.coverage;
    if (!K.items.length) return `<h2>Целевые ключи</h2><div class="empty">${esc(K.note || "ключей нет")} — загрузите Cerebro, POE или SQP.</div>`;
    const sells = K.sellsCount ?? 0, buys = K.buysCount ?? 0;
    const salesSub = isNum(K.salesTotal) ? `оценка Cerebro по ${fmtN(K.salesKnown)} ключам из ${fmtN(K.kept)}` : K.sellsSource === "poe" ? "оценки продаж нет — считаем по конверсии запроса в нише" : "ни оценки продаж, ни конверсии";
    const must = C.items.filter((i) => i.mustHave).length, white = C.items.filter((i) => i.whiteSpace).length;
    const t = (k, v, sub, cls = "") => `<div class="tile ${cls}"><div class="k">${k}</div><div class="v">${v}</div><div class="s">${sub || ""}</div></div>`;
    const noPages = !C.listings;
    const mustAt = C.mustAt ?? 0.5;
    const rows = C.items.map((c, i) => {
      const k = K.items[i] || {};
      const share = (n) => (C.listings ? `${fmtN(n)} <small class="muted">${fmtPct(n / C.listings)}</small>` : "—");
      const marks = [c.mustHave ? '<span class="chip fail" title="Есть в тайтлах у большинства конкурентов — без этого ключа вас просто не найдут">обязательное</span>' : "",
        c.whiteSpace ? '<span class="chip ok" title="Объём выше медианы, но в тайтлах нет ни у кого — место, которое можно занять">белое пятно</span>' : "",
        k.sells ? `<span class="chip ok" title="${k.sellsSource === "cerebro" ? "Продажи ниши по этому запросу выше медианы: " + fmtN(k.sales) + " шт/мес по оценке Helium 10" : "Конверсия запроса в нише выше медианы — по нему покупают, а не только смотрят"}">сильный по продажам</span>` : "",
        k.buys ? '<span class="chip" title="По этому запросу в SQP есть покупки у НАС — так бывает только при аудите своего листинга">покупают у нас</span>' : k.trafficOnly ? '<span class="chip warn" title="Клики есть, покупок нет — такой трафик съедает бюджет">только трафик</span>' : ""].filter(Boolean).join(" ");
      return `<tr><td>${c.phrase}${marks ? "<br>" + marks : ""}</td><td class="num">${fmtN(k.sv)}${k.svSource && k.svSource !== "cerebro" ? ` <small class="muted">${esc(k.svSource)}${k.svDerived ? " · средний месяц" : ""}</small>` : ""}</td><td class="num">${isNum(k.sales) ? fmtN(k.sales) : "—"}</td><td class="num">${isNum(k.conv) ? fmtPct(k.conv, 1) : "—"}</td><td class="num">${isNum(k.clickShare) ? fmtPct(k.clickShare, 1) : "—"}</td><td class="num">${share(c.inTitle)}</td><td class="num">${share(c.inBullets)}</td><td class="num">${share(c.inSpecs)}</td></tr>`;
    }).join("");
    return `<h2>Целевые ключи <span class="chip ${K.hasVolume ? "ok" : "warn"}">${fmtN(K.kept)} из ${fmtN(K.total)}</span></h2>
      ${K.note ? `<div class="notice">${esc(K.note)}</div>` : ""}
      <div class="tiles">
        ${t("Ключей в работе", fmtN(K.kept), `из ${fmtN(K.total)} после отсева чужих брендов`)}
        ${t("Продаж ниши по ключам", isNum(K.salesTotal) ? fmtN(K.salesTotal) + " шт/мес" : fmtN(sells) + " ключей", salesSub, isNum(K.salesTotal) || sells ? "ok" : "na")}
        ${K.hasSqp ? t("Покупают у нас", fmtN(buys), "по данным SQP — только свои ASIN", buys ? "ok" : "na") : ""}
        ${t("Обязательных", fmtN(must), noPages ? "нужны страницы этапа 2" : `в тайтлах минимум у ${fmtPct(mustAt)} конкурентов`, must ? "warn" : "na")}
        ${t("Белых пятен", fmtN(white), "объём есть, в тайтлах ни у кого", white ? "ok" : "na")}
      </div>
      ${noPages ? '<div class="notice" style="margin-top:.6rem">Матрицы покрытия не будет: страницы листингов не загружены. Запустите шаг 1 этапа 2 — тексты конкурентов возьмутся оттуда, без новых трат.</div>'
        : `<p class="muted" style="font-size:.8rem;margin-top:.6rem">Покрытие по ${fmtN(C.listings)} листингам из кэша этапа 2${C.fetchedAt ? `, загружены ${fmtDate(C.fetchedAt)}` : ""}. Ключ считается покрытым, если в поле есть <b>все его значимые слова</b> — порядок не важен: Amazon индексирует слова, а не фразу целиком.</p>`}
      <div class="tablewrap" style="max-height:520px;overflow:auto"><table><thead><tr><th>Ключ</th><th class="num">Объём/мес</th><th class="num">Продажи/мес</th><th class="num">Конверсия ниши</th><th class="num">Доля кликов</th><th class="num">В тайтле</th><th class="num">В буллетах</th><th class="num">В характеристиках</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  // ---------- этап 2: предлагаемая товарная линейка (spec 025) ----------
  // Весь этап 2 отвечает на вопрос «какой ОДИН товар делать», а 88,6 % денег ниши (медиана по 67 живым
  // нишам) принадлежат карточкам из нескольких вариаций. Иерархию семей приложение разбирало и не читало.
  const PL_CHIP = { ok: "ok", no_stage2: "warn", no_repeating: "na", no_differences: "na", no_variations: "na", no_xray: "na" };

  /** Отклонённые оси: отказ обязан быть виден, иначе поле с максимальной частотой просто исчезает без объяснения. */
  function plRejected(P) {
    if (!P.axisRejected?.length) return "";
    const li = P.axisRejected.slice(0, 6).map((a) =>
      `<li><b>${esc(a.name)}</b> — меняется в ${fmtPct(a.rate, 0)} карточек, но значений ${fmtN(a.distinct)} и ни одно не повторяется настолько, чтобы на нём строить вариант</li>`).join("");
    return `<details style="margin-top:.6rem"><summary class="muted" style="font-size:.85rem;cursor:pointer">Характеристики, которые меняются часто, но осью не стали (${fmtN(P.axisRejected.length)})</summary><ul style="font-size:.85rem;margin:.4rem 0">${li}</ul></details>`;
  }

  function plDemand(it) {
    if (!it.demand.checked) return `<span class="muted" title="${esc(it.demandNote || "")}">не проверялся</span>`;
    if (!isNum(it.demand.sv)) return `<span class="muted" title="${esc(it.demandNote || "")}">не найдено</span>`;
    return fmtN(it.demand.sv) + ' <small class="muted">/мес</small>';
  }

  function secProductLine(A, R, o) {
    const P = R.productLine;
    if (!P) return ""; // наружу линейка не уходит (spec 025, FR-018): в ссылке и автономном HTML поля просто нет
    const f = P.families;
    const head = `<h2>Предлагаемая товарная линейка <span class="chip ${PL_CHIP[P.status] || "na"}">${P.status === "ok" ? fmtN(P.items.length) + " ASIN" : "не предлагается"}</span></h2>`;
    const fam = f && f.total ? `<p class="muted" style="font-size:.85rem">В нише ${fmtN(f.total)} карточек, из них ${fmtN(f.multi)} с несколькими вариациями — у них ${fmtPct(f.revenueShare, 1)} выручки ниши. Медианная карточка — ${fmtN(f.medianSize)} ASIN.</p>` : "";
    if (P.status !== "ok") return head + fam + `<div class="empty">${esc(P.note)}</div>` + plRejected(P);

    const chosen = P.axes.find((a) => a.chosen);
    const axes = P.axes.map((a) =>
      `<tr class="${a.chosen ? "leader" : ""}"><td>${esc(a.name)}${a.chosen ? ' <span class="chip ok">линейка по ней</span>' : ""}</td><td class="num">${fmtN(a.variesIn)} из ${fmtN(a.ofFamilies)}</td><td class="num">${fmtPct(a.rate, 0)}</td><td class="num">${fmtN(a.heavyValues)}</td><td class="num">${fmtN(a.distinct)}</td></tr>`).join("");

    const items = P.items.map((it) => {
      const price = it.price
        ? `${fmtMoney(it.price.market, 2)} <small class="muted">${fmtN(it.price.analogs)} анал., совпадает ${esc(it.price.matchWords || "—")}${it.price.fallback ? ", по всей области" : ""}</small>`
        : `<span class="muted">${esc(it.priceNote || "—")}</span>`;
      return `<tr class="${it.role === "main" ? "leader" : ""}"><td>${it.role === "main" ? "<b>главный</b>" : "вариант"}</td><td>${esc(it.label)}${it.premium ? ' <span class="chip ok" title="доля выручки выше доли листингов при цене выше медианы поля">★ премия</span>' : ""}</td><td class="num">${fmtPct(it.share, 1)}</td><td class="num">${fmtN(it.listings)}</td><td class="num">${price}</td><td class="num">${plDemand(it)}</td></tr>`;
    }).join("");

    return head + fam + `<p>${esc(P.note)}</p>
      <div class="tablewrap" style="margin-top:.6rem"><table><thead><tr><th>Характеристика</th><th class="num">Меняется в карточках</th><th class="num">Доля</th><th class="num">Весомых значений</th><th class="num">Всего значений</th></tr></thead><tbody>${axes}</tbody></table></div>
      ${plRejected(P)}
      <h3 style="margin-top:1rem">Что запускать: ${esc(chosen ? chosen.name : "")}</h3>
      <div class="tablewrap"><table><thead><tr><th>Роль</th><th>Значение</th><th class="num">Доля выручки поля</th><th class="num">Листингов</th><th class="num">Цена аналогов</th><th class="num">Спрос в ключах</th></tr></thead><tbody>${items}</tbody></table></div>
      <p class="muted" style="font-size:.8rem">Вариант отличается от главного ровно по одной характеристике: сочетание двух сразу дало бы цену, посчитанную на одном-двух аналогах. Главный товар — ваш выбор в «Цене вашей конфигурации». Ось берётся, только если меняется не меньше чем в ${fmtPct(P.thresholds.axisRate, 0)} карточек и внутри неё есть хотя бы ${fmtN(P.thresholds.minHeavyValues)} значения с долей от ${fmtPct(P.thresholds.valueShare, 0)} выручки поля. В публичную ссылку и в скачанный HTML линейка не попадает.</p>`;
  }

  // ---------- две вкладки дашборда: этап 1 (оценка ниши) и этап 2 (конфигурация продукта и ТЗ) ----------
  // Живут внутри контейнера, поэтому есть и в приложении, и в публичной ссылке, и в автономном HTML. Состояние — container.__opts.stage.
  const STAGE2 = new Set(["config", "tz", "productLine"]);
  // Этап 3 (spec 017): существует только внутри приложения — в снимке публичной ссылки и в автономном HTML вкладки нет вовсе.
  const STAGE3 = new Set(["keywords"]);
  const hasStage3 = (A, o) => !o?.static && Boolean(A.results?.stage3?.keywords?.items?.length);
  const hasStage2 = (A) => Boolean(A.aggregates?.xray?.asins?.length);
  function stageState(A) { const C = A.config || {}; return !hasStage2(A) ? ["na", "нужен Xray"] : C.tz ? ["ok", "ТЗ готово"] : C.table ? ["ok", "извлечено"] : C.schema ? ["warn", "схема есть"] : ["na", "не начат"]; }
  const stageOf = (A, o) => (hasStage3(A, o) && o.stage === 3 ? 3 : hasStage2(A) && o.stage === 2 ? 2 : 1);
  function stageTabsHtml(A, o) {
    if (o.stageTabs === false || (!hasStage2(A) && !hasStage3(A, o))) return "";
    const n = stageOf(A, o); const [cls, text] = stageState(A);
    const tab = (k, label) => `<a href="#" role="tab" data-stage="${k}" class="${n === k ? "active" : ""}" aria-selected="${n === k}">${label}</a>`;
    const kw = A.results?.stage3?.keywords;
    const third = hasStage3(A, o) ? tab(3, `Этап 3 · SEO-листинг <span class="chip ${kw.hasVolume ? "ok" : "warn"}">${fmtN(kw.kept)} ключей</span>`) : "";
    const second = hasStage2(A) ? tab(2, `Этап 2 · конфигурация продукта и ТЗ <span class="chip ${cls}">${esc(text)}</span>`) : "";
    return `<nav class="stagetabs noprint" data-stagetabs role="tablist" aria-label="Этапы анализа">${tab(1, "Этап 1 · оценка ниши")}${second}${third}</nav>`;
  }
  function refreshStageTabs(container, A) {
    const o = container.__opts || {}; container.dataset.stage = String(stageOf(A, o));
    const nav = container.querySelector("[data-stagetabs]"); const html = stageTabsHtml(A, o);
    if (nav && html) nav.outerHTML = html; else if (nav) nav.remove(); else if (html) container.insertAdjacentHTML("afterbegin", html);
  }
  /** Переключить вкладку: графики, нарисованные в скрытой вкладке, имеют нулевой размер — секции показанного этапа перерисовываются. */
  function setStage(container, A, n, { scroll = false } = {}) {
    const R = A?.results; if (!R) return; const o = (container.__opts = { ...(container.__opts || {}), stage: n === 3 ? 3 : n === 2 ? 2 : 1 });
    const prev = container.dataset.stage; refreshStageTabs(container, A); const cur = container.dataset.stage;
    if (cur !== prev) for (const [id] of SECTIONS) if (cur === "3" ? STAGE3.has(id) || id === "hero" : cur === "2" ? STAGE2.has(id) || id === "hero" : !STAGE2.has(id) && !STAGE3.has(id)) fill(container, id, A, R, o);
    if (typeof o.onStage === "function") o.onStage(Number(cur));
    if (scroll && typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
  }
  function bindStageTabs(container) {
    if (container.__stageBound) return; container.__stageBound = true;
    container.addEventListener("click", (e) => { const a = e.target.closest("[data-stagetabs] [data-stage]"); if (!a || !container.contains(a)) return; e.preventDefault(); setStage(container, container.__A, Number(a.dataset.stage), { scroll: true }); });
  }

  const SECTIONS = [
    ["hero", secHero], ["overview", secOverview], ["criterion1", secCriterion1], ["quick", secQuick], ["economics", secEconomics, drawEconomics], ["budget", secBudget], ["cashflow", secCashflow, drawCashflow],
    ["traffic", secTraffic, drawTraffic], ["entry", secEntry], ["competitors", secCompetitors, drawCompetitors], ["pricing", secPricing, drawPricing],
    ["trend", secTrend, (c, R, A) => drawTrend(c, A)], ["structure", secStructure], ["reviews", secReviews, (c, R, A) => drawReviews(c, A)], ["config", secConfig, drawConfig],
    ["patents", secPatents], ["challenger", secChallenger], ["scorecard", secScorecard, drawScorecard], ["reconciliation", secReconciliation], ["borderline", secBorderline], ["checklist", secChecklist], ["launchPlan", secLaunchPlan], ["tz", secTz], ["productLine", secProductLine], ["keywords", secKeywords], ["conclusion", secConclusion], ["ai", secAi],
  ];
  // ---------- сворачивание секций ----------
  // Открытыми остаются только основные показатели и гейты; остальное разворачивается стрелкой.
  // Один набор — одна строка правки, если состав нужно поменять.
  const OPEN_BY_DEFAULT = new Set(["hero", "overview", "criterion1", "economics"]);
  const OPEN_KEY = "fba_open_sections";
  const H2_HEAD = /^\s*(<h2\b[^>]*>[\s\S]*?<\/h2>)([\s\S]*)$/;

  function openState(container) {
    if (container.__open) return container.__open;
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(OPEN_KEY) || "null"); } catch {}
    container.__open = saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
    return container.__open;
  }
  const isOpen = (container, id) => { const st = openState(container); return id in st ? Boolean(st[id]) : OPEN_BY_DEFAULT.has(id); };

  /** Оборачивает секцию в <details>, если она начинается с заголовка. Нативный элемент, а не кнопка:
   *  работает с клавиатуры, не требует скрипта и не нарушает обещание «на публичной странице нет элементов управления». */
  function collapsible(container, id, html, opts) {
    if (opts?.static) return html; // экспорт и публичная ссылка остаются развёрнутыми: там читают, а не работают
    const m = H2_HEAD.exec(html);
    if (!m) return html;           // секция без заголовка — сворачивать не за что
    return `<details class="seccol"${isOpen(container, id) ? " open" : ""} data-sec="${esc(id)}"><summary>${m[1]}</summary>${m[2]}</details>`;
  }

  /** Chart.js меряет холст при создании. Внутри закрытого <details> холст нулевой, поэтому при развороте
   *  графики этой секции надо пересчитать — иначе человек увидит пустое место вместо диаграммы. */
  function resizeCharts(container, scope) {
    for (const [id, ch] of Object.entries(container.__charts || {})) {
      if (!scope.querySelector("#" + id)) continue;
      try { ch.resize(); } catch {}
    }
  }

  function bindCollapse(container) {
    if (container.__collapseBound) return;
    container.__collapseBound = true;
    // toggle не всплывает — слушаем на фазе перехвата.
    container.addEventListener("toggle", (e) => {
      const d = e.target;
      if (!d || typeof d.matches !== "function" || !d.matches("details.seccol")) return;
      const st = openState(container);
      st[d.dataset.sec] = d.open;
      try { localStorage.setItem(OPEN_KEY, JSON.stringify(st)); } catch {}
      if (d.open) resizeCharts(container, d);
    }, true);
  }

  const ECON_DEPENDENT = ["hero", "overview", "economics", "budget", "cashflow", "entry", "pricing", "borderline", "challenger", "scorecard", "launchPlan", "conclusion", "ai"];

  function render(container, A, opts = {}) {
    chartDefaults(); initTips(); container.__opts = { ...(container.__opts || {}), ...opts };
    const R = A.results; if (!R) { container.innerHTML = '<div class="panel section empty">Нет результатов — загрузите файлы или введите данные.</div>'; return; }
    container.classList.add("dash"); container.__A = A; container.dataset.stage = String(stageOf(A, container.__opts));
    container.innerHTML = stageTabsHtml(A, container.__opts) + SECTIONS.map(([id]) => `<section class="panel section" data-section="${id}" data-sec-stage="${STAGE3.has(id) ? 3 : STAGE2.has(id) ? 2 : 1}" id="sec-${id}"></section>`).join("");
    for (const [id] of SECTIONS) fill(container, id, A, R, container.__opts);
    bindStageTabs(container); bindCollapse(container);
  }
  function fill(container, id, A, R, opts) {
    const def = SECTIONS.find((s) => s[0] === id); if (!def) return;
    const el = container.querySelector(`#sec-${id}`); if (!el) return;
    if ((opts.hidden || []).includes(id)) { el.classList.add("hidden"); el.innerHTML = ""; return; } // секция скрыта автором ссылки: данных для неё в снимке нет
    const html = def[1](A, R, opts);
    if (!html) { el.classList.add("hidden"); return; }
    el.classList.remove("hidden"); el.innerHTML = collapsible(container, id, html, opts);
    try { annotate(el, id); if (document.__fbaTipsHide) document.__fbaTipsHide(); } catch (e) { console.error("tips", id, e); }
    // Фото листинга может не открыться (Amazon убрал картинку, нет сети) — тогда убираем рамку. Через addEventListener: inline-обработчики запрещены нашей CSP.
    for (const img of el.querySelectorAll(".herophoto img")) img.addEventListener("error", () => img.closest(".herophoto")?.remove(), { once: true });
    if (def[2]) try { def[2](container, R, A); } catch (e) { console.error("chart", id, e); }
  }
  function update(container, A, opts = {}, ids = ECON_DEPENDENT) {
    if (!container.querySelector("[data-section]")) return render(container, A, opts);
    const R = A.results; if (!R) return; container.__opts = { ...(container.__opts || {}), ...opts }; opts = container.__opts; container.__A = A;
    for (const id of ids) fill(container, id, A, R, opts);
    if (ids.some((id) => STAGE2.has(id)) && !ids.includes("hero")) fill(container, "hero", A, R, opts); // строка «Этап 2 …» в шапке зависит от состояния этапа 2
    if (!ids.includes("quick") && !opts.static) syncQuick(container, A, R); // секция не перерисовывается, но числа в ней обязаны быть текущими
    refreshStageTabs(container, A);
  }
  function destroy(container) { for (const c of Object.values(container.__charts || {})) { try { c.destroy(); } catch {} } container.__charts = {}; }

  window.FBARender = { render, update, destroy, setStage, fill, annotate, annotateInputs, initTips, syncQuick, quickText, tips: { TIPS, KEY_TIPS, INPUT_TIPS, SIDE_TIPS, used: usedTips }, ECON_DEPENDENT, fmt: { fmtN, fmtMoney, fmtK, fmtPct, fmtDate }, VLABEL };
})();
