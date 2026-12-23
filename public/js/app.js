// FBA Launch Evaluator — состояние приложения, привязка формы, пересчёт, история, AI, экспорт.
import { newAnalysis, migrate, splitDoc, coreSignature } from "/shared/analysis.js";
import { compute } from "/shared/compute.js";
import { DEFAULT_THRESHOLDS, mergeThresholds, METHODOLOGY_VERSION, thresholdOverrides, PRESET_LIMITS } from "/shared/thresholds.js";
import { annotateKeywords, defaultMinCompetitors, knownBrands, competitorStats, suggestClusterInfo, hasPerfScore } from "/shared/parse-cerebro.js";
import { toNum } from "/shared/num.js";
import { mergePoe, upsertPoePart, poePartKey } from "/shared/merge-poe.js";
import { detectAndParse } from "./files.js";
import { history, localHistory } from "./history.js";
import { runAi, runPatentScan, runConfigJob, runReviewsJob, runReviewsDigest, pendingJob } from "./ai.js";
import { joinedNote } from "./joined-note.js";
import { configScope, topForSchema, freshListings } from "/shared/config-scope.js";
import { families as reviewFamilies, recommend as reviewRecommend, estimate as reviewEstimate, payableOf as reviewPayable } from "/shared/reviews-pick.js";
import { sanitizeSchema, setCell, renameOption, unlistedValues, fillFromText, coverage } from "/shared/config-extract.js";
import { buildTzPayload } from "/shared/tz-payload.js";
import { api, goLogin, isLeaving } from "/js/api.js";
import { startIdleWatch } from "./idle.js";
import { cogsHint } from "/shared/cogs-hint.js";
import { exportAnalysisJson, exportHistoryJson, exportStandaloneHtml, download } from "./export.js";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const R = () => window.FBARender;
const S = { a: newAnalysis(), user: null, baseVersion: null, meta: null, sig: "", aggDirty: false, conflict: null, dirty: false, aiBusy: false, kwShowAll: false, models: [], model: "", modelPatents: "" };
// Список моделей знает только администратор (spec 031, D2). Поэтому проверка «выбор есть в списке» применяется,
// ТОЛЬКО когда список известен: иначе сохранённый ранее выбор обычного пользователя стирался бы молча (И-14).
// Пустая строка означает «решает сервер» — маршрут подставляет модель по умолчанию сам.
const modelAi = () => (S.models.length ? (S.models.includes(S.model) ? S.model : S.models[0]) : S.model || "");
const modelPatents = () => (S.models.length ? (S.models.includes(S.modelPatents) ? S.modelPatents : modelAi()) : S.modelPatents || modelAi());
// ---------- spec 029: выбор товаров для сбора отзывов ----------
// Состояние ВЫБОРА живёт в браузере, а не в анализе: это не часть отчёта, а управление платной
// операцией. В публичную ссылку и автономный HTML блок не едет вовсе.
const RV = { sel: new Set(), stars: [1, 2, 3, 4, 5], cap: 30, quotaLeft: null, quota: null, busy: null, data: null, loadedFor: null };

function reviewsPick() {
  const asins = (S.a?.aggregates?.xray?.asins || S.a?.aggregates?.whole?.xray?.asins || []).filter((x) => x?.asin);
  if (!asins.length) return null;
  const cards = reviewFamilies(asins, { selected: [...RV.sel] });
  const rec = {};
  for (const r of reviewRecommend(cards)) rec[r.key] = r.why;
  const chosen = cards.filter((c) => c.chosen);
  const payable = {};
  for (const c of cards) payable[c.key] = reviewPayable(c, RV.cap);
  return {
    asins: asins.length, cards, recommended: rec, payable,
    ratings: RV.stars, cap: RV.cap, quotaLeft: RV.quotaLeft, quota: RV.quota || null,
    // Ход выполнения живёт В СОСТОЯНИИ, а не в разметке: секция перерисовывается на каждой галочке,
    // и надпись, записанная прямо в DOM, исчезла бы при первой же перерисовке.
    busy: RV.busy,
    estimate: reviewEstimate(chosen, { ratings: RV.stars, cap: RV.cap }),
  };
}

// admin — признак роли для показа (spec 031, D1): названия моделей и провайдера видит только администратор.
// В снимке публичной ссылки и в автономном HTML опции СВОИ (static: true), и признака там нет ВОВСЕ —
// у постороннего он ложен ПО ПОСТРОЕНИЮ, а не потому, что кто-то не забыл проверить условие.
const renderOpts = () => ({ static: false, admin: S.user?.role === "admin", reviewsPick: reviewsPick(), reviewsData: RV.data, models: S.models, selectedModel: modelAi(), selectedPatentModel: modelPatents(), aiRunning: S.aiBusy, patentsRunning: S.patBusy, configRunning: S.cfgBusy || null, tzRunning: S.tzBusy || null, pageLoad: S.pageLoad, stage: S.stage, onStage: (n) => { S.stage = n; try { localStorage.setItem("fba_stage", String(n)); } catch {} } });
const dash = $("#dashboard");
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const toast = (msg, ms = 3200) => { const t = $("#toast"); t.textContent = msg; t.classList.remove("hidden"); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add("hidden"), ms); };
const numOrNull = (v) => (v === "" || v === null || v === undefined ? null : toNum(String(v))); // «29,9» → 29.9

// ---------- theme ----------
function applyTheme(t) { if (t) document.documentElement.setAttribute("data-theme", t); else document.documentElement.removeAttribute("data-theme"); }
applyTheme(localStorage.getItem("fba_theme") || "");
$("#theme-toggle").addEventListener("click", () => {
  const cur = document.documentElement.getAttribute("data-theme") || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  const next = cur === "dark" ? "light" : "dark"; localStorage.setItem("fba_theme", next); applyTheme(next); renderAll();
});

// ---------- сворачиваемая панель ввода ----------
// Анимация — только через transform (его рисует видеокарта). Ширину колонок меняем ОДИН раз, до начала движения:
// если анимировать саму сетку, браузер на каждом кадре заново раскладывает весь дашборд и перерисовывает все графики — отсюда рывки.
// Панель и дашборд едут ОДНОВРЕМЕННО: при сворачивании панель на время движения «прикалывается» поверх раскладки (position: absolute с прежними размерами).
const SIDE_MS = 180; let sideSeq = 0;
function setSide(collapsed, instant = false) {
  const layout = $("#tab-analysis"), side = $("#side"); const seq = ++sideSeq;
  localStorage.setItem("fba_side", collapsed ? "collapsed" : "open");
  const cleanup = () => { dash.style.transition = ""; dash.style.transform = ""; layout.classList.remove("side-animating"); side.classList.remove("side-pinned", "side-leaving"); for (const k of ["left", "top", "width", "height"]) side.style[k] = ""; };
  cleanup(); // прерванная предыдущая анимация (быстрый двойной клик) не оставляет следов
  const apply = () => { layout.classList.toggle("side-collapsed", collapsed); $("#side-open").classList.toggle("hidden", !collapsed);
    setTimeout(() => { for (const c of Object.values(dash.__charts || {})) { try { c.resize(); } catch {} } }, SIDE_MS + 60); }; // графики под новую ширину — после движения
  if (layout.classList.contains("side-collapsed") === collapsed) { $("#side-open").classList.toggle("hidden", !collapsed); return; }
  if (instant || layout.classList.contains("hidden") || innerWidth <= 980 || matchMedia("(prefers-reduced-motion: reduce)").matches) return apply();
  const from = dash.getBoundingClientRect().left;
  if (collapsed) { // панель остаётся на месте, пока раскладка под ней меняется
    // Пришпиливаем в координатах ЭКРАНА (position: fixed). Прежде было position: absolute со смещениями,
    // посчитанными от раскладки, и они не сходились: absolute отсчитывается от поля предка, а измеряем мы
    // внешний край, плюс сам предок сдвигается в тот же кадр. Замер в браузере: панель прыгала вправо
    // на 30 px и только потом уезжала влево — движение читалось как рывок. В экранных координатах
    // промахнуться нечем: куда панель видна сейчас, там и остаётся на время движения.
    const r = side.getBoundingClientRect();
    side.style.left = r.left + "px"; side.style.top = r.top + "px";
    side.style.width = r.width + "px"; side.style.height = r.height + "px"; side.classList.add("side-pinned"); }
  else side.classList.add("side-leaving"); // панель ждёт за краем экрана
  layout.classList.add("side-animating"); apply();
  const dx = from - dash.getBoundingClientRect().left;
  dash.style.transition = "none"; dash.style.transform = `translateX(${dx}px)`; // дашборд визуально остаётся там, где был
  // Движение — через два кадра: первый кадр браузер тратит на новую раскладку, анимация не должна «съесть» своё начало.
  requestAnimationFrame(() => requestAnimationFrame(() => { if (seq !== sideSeq) return;
    side.classList.toggle("side-leaving", collapsed); dash.style.transition = `transform ${SIDE_MS}ms ease-out`; dash.style.transform = "translateX(0)";
    setTimeout(() => { if (seq === sideSeq) cleanup(); }, SIDE_MS + 40); }));
}
$("#side-toggle").addEventListener("click", () => setSide(true));
$("#side-open").addEventListener("click", () => setSide(false));
if (localStorage.getItem("fba_side") === "collapsed") setSide(true, true); // при загрузке — без анимации

// ---------- tabs ----------
$$(".topbar nav button").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
// Открытый раздел живёт в адресе (#history) и запоминается в браузере: после F5 открывается тот же раздел, ссылку на раздел можно переслать.
// Справка приходит только администратору: сервер вырезает её из страницы остальным (21.12.2026).
// Поэтому список вкладок строится по ТОМУ, ЧТО ПРИШЛО, а не по памяти — иначе показ вкладки
// упёрся бы в несуществующий узел, и приложение падало бы на ровном месте.
const TABS = ["analysis", "history", "stats", "ideas", "settings", "thresholds", "help"].filter((t) => document.getElementById(`tab-${t}`));
const wantedTab = () => { const h = location.hash.slice(1); if (TABS.includes(h)) return h; try { const t = localStorage.getItem("fba_tab"); if (TABS.includes(t)) return t; } catch {} return "analysis"; };
window.addEventListener("hashchange", () => { const h = location.hash.slice(1); if (TABS.includes(h)) showTab(h); });
function showTab(name) {
  if (!TABS.includes(name)) name = "analysis";
  $$(".topbar nav button").forEach((b) => { const on = b.dataset.tab === name; b.classList.toggle("active", on); if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); });
  for (const t of TABS) $(`#tab-${t}`).classList.toggle("hidden", t !== name);
  try { localStorage.setItem("fba_tab", name); } catch {}
  if (location.hash.slice(1) !== name) window.history.replaceState(null, "", name === "analysis" && !location.hash ? location.pathname + location.search : "#" + name); // history в этом файле — модуль истории анализов
  if (name === "analysis") setTimeout(() => { for (const c of Object.values(dash.__charts || {})) { try { c.resize(); } catch {} } }, 0); // графики, нарисованные в скрытом разделе, получают размер
  if (name === "settings") renderSettings();
  if (name === "history") renderHistory();
  if (name === "thresholds") renderThresholds();
  if (name === "stats") renderStats();
  if (name === "ideas") renderIdeas();
}

// ---------- статистика по всем анализам (spec 018) ----------
// Кнопка раздела прячется, когда права нет. Это удобство, а не защита: данные отдаёт только сервер и только по праву.
function syncStatsTab() { $("#tab-btn-stats").classList.toggle("hidden", S.user?.statsAccess !== true); }

// ---------- радар товарных идей (spec 021) ----------
// Кнопка прячется без права — ровно как у статистики. Это удобство, а не защита.
function syncIdeasTab() { $("#tab-btn-ideas").classList.toggle("hidden", S.user?.ideasAccess !== true); }

// ---------- экспорт и импорт истории — только администратору (решение владельца 2026-12-16) ----------
// Узлы УДАЛЯЮТСЯ, а не прячутся стилем: скрытый стилем узел остаётся в разметке и в сохранённой
// странице, а сторож, читающий jsdom, css не применяет (уроки spec 025, 029 и 031).
// Импорт при этом закрыт ещё и НА СЕРВЕРЕ: кнопку можно вернуть из инструментов разработчика,
// маршрут — нельзя. У экспорта серверной половины нет и быть не может — он собирается в браузере
// из тех же данных, которые приложение законно показывает в «Истории».
function syncHistoryTools() {
  if (S.user?.role === "admin") return;
  for (const id of ["#hist-export", "#hist-import", "#hist-import-file"]) $(id)?.remove();
}
async function renderIdeas() {
  const box = $("#ideas-body");
  box.innerHTML = '<div class="panel section muted">Загружаем…</div>';
  try {
    window.FBAIdeas.render(box, await api("GET", "/api/ideas"), ideasAction);
  } catch (e) {
    if (/403|no_ideas_access/.test(e.message)) { // право сняли, пока вкладка была открыта
      S.user.ideasAccess = false; syncIdeasTab();
      box.innerHTML = '<div class="panel section"><h2>Идеи</h2><p>Раздел вам больше не открыт. Доступ выдаёт администратор поимённо.</p></div>';
      return;
    }
    box.innerHTML = `<div class="panel section"><h2>Идеи</h2><div class="notice fail">Не удалось загрузить: ${esc(e.message)}</div></div>`;
  }
}
/** Действия раздела идут через один вход: так ошибка права снимает вкладку в одном месте. */
async function ideasAction(kind, payload) {
  try {
    if (kind === "add") await api("POST", "/api/ideas/sources", payload);
    if (kind === "source") await api("PATCH", "/api/ideas/sources/" + payload.id, payload.patch);
    if (kind === "remove") await api("DELETE", "/api/ideas/sources/" + payload.id);
    if (kind === "decision") await api("POST", `/api/ideas/candidates/${payload.id}/decision`, { decision: payload.decision });
    if (kind === "sweep") { toast("Обходим площадки…"); await api("POST", "/api/ideas/sweep"); }
  } catch (e) {
    if (/409|duplicate/.test(e.message)) return toast(e.message);
    return toast("Не получилось: " + e.message);
  }
  renderIdeas();
}
async function renderStats() {
  const box = $("#stats-body");
  box.innerHTML = '<div class="panel section muted">Считаем…</div>';
  try {
    const data = await api("GET", "/api/stats");
    window.FBAStats.render(box, data);
  } catch (e) {
    if (/403|no_stats_access/.test(e.message)) { // право сняли, пока вкладка была открыта (FR-004)
      S.user.statsAccess = false; syncStatsTab();
      box.innerHTML = '<div class="panel section"><h2>Статистика</h2><p>Раздел вам больше не открыт. Доступ выдаёт администратор поимённо.</p></div>';
      return;
    }
    box.innerHTML = `<div class="panel section"><h2>Статистика</h2><div class="notice fail">Не удалось загрузить: ${esc(e.message)}</div></div>`;
  }
}

// Код ошибки "auth" у фоновых задач означает ключ ВНЕШНЕГО ПОСТАВЩИКА, а не сеанс пользователя,
// а не сеанс пользователя: свой 401 уводит на вход внутри api(). Раньше эти задачи на такой код сами звали goLogin(),
// и просроченный ключ поставщика выглядел как «нажал кнопку — приложение разлогинило и просит пароль».

/** Из идеи создаётся ПУСТОЙ анализ с перенесённым названием. Ни одной цифры радара в него
 *  не попадает: проверка ниши начинается с отчётов, а не с того, что что-то где-то взлетело.
 *  Связь односторонняя — на расчёт ниши идея не влияет ни в одном месте (ворота SC-009). */
async function ideaToAnalysis(c) {
  if (!(await leaveCurrent("Текущий анализ не сохранён. Создать новый из идеи?"))) return;
  const a = newAnalysis();
  a.niche = String(c.title || "").slice(0, 120);
  loadAnalysis(a, null);
  try { await saveNow(); await api("POST", `/api/ideas/candidates/${c.id}/analysis`, { analysisId: S.a.id }); }
  catch (e) { toast("Анализ создан, но связь с идеей не записана: " + e.message); }
  showTab("analysis");
  toast("Анализ создан. Дальше — загрузить отчёты: радар про пригодность к продаже ничего не знает");
}

// ---------- учётная запись ----------
/** Без сеанса приложение не работает: api() сам уводит на /login.html. Модели AI хранятся в аккаунте (одноразово переносим из браузера). */
async function initUser() {
  const me = await api("GET", "/api/auth/me");
  if (me.mustChangePassword) { goLogin("#change"); throw new Error("password change required"); }
  S.user = me.user; S.sessionPolicy = me.sessionPolicy || { idleMinutes: 0, maxDays: 0 };
  syncStatsTab(); syncIdeasTab(); syncHistoryTools();
  // Выход при бездействии (spec 008): правило приходит с сервера и обновляется при каждой сверке — менять его может только администратор.
  if (!S.idleWatch) S.idleWatch = startIdleWatch({ dialog: $("#idle-dlg"), getIdleMinutes: () => S.sessionPolicy?.idleMinutes || 0,
    ping: async () => { const m = await api("GET", "/api/auth/me"); if (m?.sessionPolicy) S.sessionPolicy = m.sessionPolicy; },
    // Отдельно от ping: этот запрос сеанс не продлевает, поэтому им можно узнать правило и во время бездействия.
    refreshPolicy: async () => { const p = await api("GET", "/api/session/policy", undefined, { noRedirect: true }); if (p && typeof p.idleMinutes === "number") S.sessionPolicy = p; },
    beforeLogout: async () => { if (S.dirty && !S.conflict) await saveNow(); },
    logout: async (reason, o = {}) => { if (!o.alreadyLoggedOut) { try { await api("POST", "/api/auth/logout", undefined, { noRedirect: true }); } catch {} } S.leaving = true; goLogin("", reason); } });
  const st = me.user.settings || {}; const patch = {};
  for (const [key, ls, prop] of [["modelAi", "fba_model", "model"], ["modelPatents", "fba_model_patents", "modelPatents"]]) {
    const local = localStorage.getItem(ls);
    if (st[key]) S[prop] = st[key]; else if (local) { S[prop] = local; patch[key] = local; }
    localStorage.removeItem(ls);
  }
  localStorage.removeItem("fba_token");
  if (Object.keys(patch).length) api("PATCH", "/api/auth/settings", patch).catch(() => {});
  $("#user-name").textContent = me.user.name + (me.user.role === "admin" ? " · админ" : "");
  $("#user-chip").classList.remove("hidden");
}
async function logout() { try { await api("POST", "/api/auth/logout", undefined, { noRedirect: true }); } catch {} goLogin(); }
$("#user-logout").addEventListener("click", logout);
window.addEventListener("storage-down", () => toast("Хранилище недоступно — повторите через несколько секунд", 7000));

// ---------- state → form ----------
function syncForm() {
  const a = S.a, inp = a.inputs;
  const focused = document.activeElement; // не трогаем поле, которое сейчас редактируют
  $$("[data-field]").forEach((el) => { if (el !== focused) el.value = a[el.dataset.field] ?? ""; });
  $$("[data-input]").forEach((el) => {
    if (el === focused) return;
    const k = el.dataset.input; let v = inp[k];
    if (el.type === "checkbox") { el.checked = Boolean(v); return; }
    if (k === "myAsins") { el.value = (v || []).join(", "); return; }
    if (k === "myBrand" || k === "patentFeature" || k === "canDifferentiate") { el.value = v ?? ""; return; }
    const scale = Number(el.dataset.scale || 1);
    el.value = v === null || v === undefined ? "" : el.type === "range" ? v * scale : Math.round(v * scale * 1000) / 1000;
    if (el.type === "range") setOutput(el);
  });
  $$("[data-check]").forEach((el) => { const v = inp.checklist?.[el.dataset.check]; if (el.type === "checkbox") el.checked = Boolean(v); else el.value = v ?? (el.tagName === "SELECT" ? el.options[0].value : ""); });
  const bf = $('[data-axis="brandFit"]'); bf.value = inp.axisManual?.brandFit ?? 5; setOutput(bf);
  const op = $('[data-axis="opRisk"]'); const auto = inp.axisManual?.opRisk === null || inp.axisManual?.opRisk === undefined; $("#op-auto").checked = auto; op.disabled = auto; op.value = auto ? (a.results?.scorecard?.axes?.opRisk?.score ?? 8) : inp.axisManual.opRisk; setOutput(op);
  // авто-значения из выгрузок показываем в placeholder пустых полей
  const eff = a.results?.effective || {};
  const cpcEl = $("#f-cpc"); if (cpcEl) cpcEl.placeholder = eff.cpc != null && eff.cpcFromCerebro ? `авто: $${Number(eff.cpc).toFixed(2)} — ${eff.cpcSource || "Cerebro"}` : "нет Cerebro — введите CPC";
  const priceEl = $("#f-price"); if (priceEl) priceEl.placeholder = eff.priceFromMedian && eff.price != null ? `авто: $${Number(eff.price).toFixed(2)} — медиана проверенных (1b)` : "медиана 1b";
  const cf = a.results?.cashflow; // поля сценария: в пустом поле видно, какое значение взято автоматически
  const ph = (id, text) => { const el = $(id); if (el) el.placeholder = text; };
  if (cf && !cf.pending) { ph("#f-start", `авто: ${Math.round(cf.startSales)} — ${{ cohort: "новички ниши", zero: "с нуля", input: "задано" }[cf.startSource]}`); ph("#f-first", `авто: ${cf.firstBatchUnits} шт`); }
  else { ph("#f-start", "авто"); ph("#f-first", "авто"); }
  renderFileList(); renderCluster(); renderBrandChips(); renderOverrides(); renderChallengerUser();
}
function setOutput(el) {
  const out = el.parentElement.querySelector("output"); if (!out) return;
  const v = Number(el.value); const k = el.dataset.input || el.dataset.axis || el.dataset.quick;
  out.textContent = k === "cvr" || k === "ppcShare" ? v.toFixed(k === "cvr" ? 1 : 0) + " %" : k === "price" || k === "cogs" || k === "cpc" ? "$" + v.toFixed(2) : String(v);
}

// ---------- form → state ----------
document.addEventListener("input", (e) => {
  const el = e.target;
  if (el.dataset.field) { S.a[el.dataset.field] = el.value; if (el.dataset.field === "coreKeyword") reannotateCerebro(); markDirty(); scheduleFull(); return; }
  if (el.dataset.input) { applyInput(el); markDirty(); if (el.type === "range") { setOutput(el); scheduleEcon(); } else scheduleFull(); return; }
  if (el.dataset.check) { const k = el.dataset.check; S.a.inputs.checklist[k] = el.type === "checkbox" ? el.checked : el.type === "number" ? numOrNull(el.value) : el.value; if (k === "patentSearch") S.a.inputs.checklist.patentSearchFromScan = false; /* человек ответил сам — это уже не допущение */ markDirty(); scheduleFull(); return; }
  if (el.dataset.axis) { S.a.inputs.axisManual[el.dataset.axis] = Number(el.value); setOutput(el); markDirty(); scheduleEcon(); return; }
  if (el.dataset.quick) { // ползунки в дашборде
    const k = el.dataset.quick; const scale = Number(el.dataset.scale || 1); S.a.inputs[k] = Number(el.value) / scale;
    const out = el.parentElement.querySelector("output"); if (out) out.textContent = R().quickText(k, S.a.inputs[k]); // тот же формат, что и при отрисовке: иначе число меняет вид от того, каким путём его изменили
    const side = $(`.side [data-input="${k}"]`); if (side) { side.value = side.type === "range" ? S.a.inputs[k] * Number(side.dataset.scale || 1) : S.a.inputs[k]; if (side.type === "range") setOutput(side); }
    markDirty(); scheduleEcon(); return;
  }
  if (el.id === "op-auto") { S.a.inputs.axisManual.opRisk = el.checked ? null : Number($('[data-axis="opRisk"]').value); $('[data-axis="opRisk"]').disabled = el.checked; markDirty(); scheduleEcon(); }
  if (el.id === "kw-filter") renderCluster();
  if (el.id === "kw-showall") { S.kwShowAll = el.checked; renderCluster(); }
});
document.addEventListener("change", (e) => {
  const el = e.target;
  if (el.id === "set-model-ai") { S.model = el.value; api("PATCH", "/api/auth/settings", { modelAi: el.value }).catch((e) => toast("Не удалось сохранить выбор модели: " + e.message)); renderSettings(); R().update(dash, S.a, renderOpts(), ["ai", "patents"]); return; }
  if (el.id === "set-model-patents") { S.modelPatents = el.value; api("PATCH", "/api/auth/settings", { modelPatents: el.value }).catch((e) => toast("Не удалось сохранить выбор модели: " + e.message)); renderSettings(); R().update(dash, S.a, renderOpts(), ["patents"]); return; }
  if (el.dataset.kw) { const set = new Set(S.a.inputs.clusterKeywords); el.checked ? set.add(el.dataset.kw) : set.delete(el.dataset.kw); S.a.inputs.clusterKeywords = [...set]; $("#cluster-count").textContent = `(${set.size})`; markDirty(); scheduleFull(); }
  if (el.dataset.brand) { const set = new Set(S.a.inputs.excludedBrands); el.checked ? set.add(el.dataset.brand) : set.delete(el.dataset.brand); S.a.inputs.excludedBrands = [...set]; reannotateCerebro(); markDirty(); scheduleFull(); }
  if (el.dataset.ov) { const [k, f] = el.dataset.ov.split(":"); const o = (S.a.inputs.manualOverrides[k] ||= { value: null, note: "" }); if (f === "value") o.value = numOrNull(el.value); else o.note = el.value; if (o.value === null && !o.note) delete S.a.inputs.manualOverrides[k]; markDirty(); scheduleFull(); }
  if (el.dataset.ch) { const [k, f] = el.dataset.ch.split(":"); const o = (S.a.inputs.challenger[k] ||= { status: "auto", kind: "confirmed", note: "" }); o[f] = el.value; markDirty(); scheduleFull(); }
});
function applyInput(el) {
  const k = el.dataset.input;
  if (el.type === "checkbox") { S.a.inputs[k] = el.checked; return; }
  if (k === "myAsins") { S.a.inputs.myAsins = el.value.split(/[\s,;]+/).map((s) => s.trim().toUpperCase()).filter(Boolean); return; }
  if (k === "myBrand" || k === "patentFeature" || k === "canDifferentiate") { S.a.inputs[k] = el.value.trim(); return; }
  const scale = Number(el.dataset.scale || 1); const v = numOrNull(el.value); S.a.inputs[k] = v === null ? null : v / scale;
}
function markDirty() { S.dirty = true; if (S.a.ai && !S.a.ai.staleSince) S.a.ai.staleSince = new Date().toISOString(); if (!S.conflict) setSaveState("dirty"); }

// ---------- compute / render ----------
function recompute() { S.a.results = compute(S.a); S.a.status = S.a.ai ? "ai_done" : "computed"; S.a.updatedAt = new Date().toISOString(); }
/** Что уже собрано — ТОЛЬКО ОБОБЩЁННО. Считает база, тексты отзывов сюда не приходят вовсе.
 *  Запрос читает СВОЮ базу и не стоит ни цента: к платному источнику он не обращается.
 *  Ключ `loadedFor` обязателен: секция перерисовывается на каждой галочке, и запрос без него
 *  уходил бы по кругу. */
async function loadReviewsData(force = false) {
  const a = S.a; if (!a) return;
  const rows = a.aggregates?.xray?.asins || a.aggregates?.whole?.xray?.asins || [];
  // КЛЮЧИ РОДСТВА ЕДУТ ВМЕСТЕ С ТОВАРАМИ (D16). Платим за один вариант карточки, а он может
  // исчезнуть из новой выгрузки или не попасть в срез первых 400 — тогда оплаченное найдётся
  // только по родителю. Срез остаётся: это защита от неподъёмного запроса, а не от родства.
  const asins = [...new Set(rows.flatMap((x) => [x?.asin, x?.parentAsin]).filter(Boolean))];
  if (!asins.length) return;
  const key = (a.id || "-") + ":" + asins.length;
  if (!force && RV.loadedFor === key) return;
  RV.loadedFor = key;
  try {
    const q = "analysisId=" + encodeURIComponent(a.id || "") + "&market=US&asins=" + encodeURIComponent(asins.slice(0, 400).join(","))
      + (force ? "&fresh=1" : "");   // после сбора остаток обязан быть свежим: деньги только что списались
    const r = await fetch("/api/reviews?" + q, { headers: { "x-requested-with": "fba" } });
    if (!r.ok) return;
    RV.data = await r.json();
    // Остаток месячной квоты приходит тем же ответом: отдельный запрос ради одного числа не нужен,
    // а сумма сбора на экране обязана сравниваться именно с ним.
    RV.quotaLeft = RV.data.quota ? RV.data.quota.leftUsd : null;
    RV.quota = RV.data.quota || null;
    redrawReviewsPick();
  } catch { /* раздел обязан работать и без собранных отзывов */ }
}

function renderAll() { recompute(); R().render(dash, S.a, renderOpts()); syncForm(); renderBandPanel(); renderCvrHint(); renderCogsHint(); autosave(); loadReviewsData(); }
// Вкладки «Этап 1 / Этап 2» рисует render.js внутри дашборда; приложение лишь помнит выбор.
try { const st = Number(localStorage.getItem("fba_stage")); S.stage = st === 2 || st === 3 ? st : 1; } catch { S.stage = 1; }
const setStage = (n) => R().setStage(dash, S.a, n);
function renderEcon() { recompute(); R().update(dash, S.a, renderOpts()); const op = $('[data-axis="opRisk"]'); if (op.disabled) { op.value = S.a.results.scorecard.axes.opRisk.score; setOutput(op); } renderCogsHint(); autosave(); }

/** Подсказка под COGS: потолок закупочной цены из «Цены вашей конфигурации» (этап 2) — сколько можно платить
 *  за товар, чтобы осталась целевая маржа. Текст считает чистая функция, здесь только показ. */
function renderCogsHint() {
  const el = $("#cogs-hint"); if (!el) return;
  const h = cogsHint(S.a.results?.priceConfig, S.a.inputs?.cogs);
  if (!h) { el.hidden = true; return; }
  el.className = "fhint" + (h.level === "ok" ? "" : " " + h.level); el.textContent = h.text; el.hidden = false;
}

const scheduleFull = debounce(renderAll, 250);
let rafId = 0; function scheduleEcon() { cancelAnimationFrame(rafId); rafId = requestAnimationFrame(renderEcon); }

// ---------- сохранение в общую историю (сервер) ----------
// Лёгкая часть документа уходит при любом изменении (не чаще раза в 2 с и только если содержимое реально изменилось),
// отчёты — только после загрузки/удаления файлов. Чужую правку ловит версия: сервер отвечает 409, мы показываем диалог.
const SAVE_TEXT = { dirty: "● есть несохранённые изменения", saving: "сохраняю…", saved: "✓ сохранено в общую историю", conflict: "⚠ не сохранено: анализ изменён другим человеком", error: "⚠ не сохранено" };
function setSaveState(state, extra = "") {
  const el = $("#save-state"); if (!el) return;
  el.textContent = state ? SAVE_TEXT[state] + (extra ? " — " + extra : "") : "";
  el.className = state === "saved" ? "ok" : state === "conflict" || state === "error" ? "bad" : "muted";
  if (state === "conflict") { el.style.cursor = "pointer"; el.title = "Показать варианты"; } else { el.style.cursor = ""; el.title = ""; }
}
// Последний открытый анализ хранится в учётной записи (spec 009): на общем компьютере другой человек не увидит чужую работу.
let lastSent = null;
function rememberLast(id) {
  if (!S.user || id === lastSent) return; lastSent = id; S.user.settings = { ...(S.user.settings || {}), lastAnalysisId: id };
  api("PATCH", "/api/auth/settings", { lastAnalysisId: id }, { noRedirect: true }).catch(() => { lastSent = null; });
}
function renderDocMeta() {
  const m = S.meta; const el = $("#doc-meta"); if (!el) return;
  const t = (d) => new Date(d).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" });
  el.textContent = m ? `автор: ${m.createdBy?.name || "—"} · изменил: ${m.updatedBy?.name || "—"}, ${t(m.updatedAt)}` : "";
  // чужой анализ: предупредить до первой правки и предложить копию
  const foreign = Boolean(m && S.user && m.createdBy?.id && m.createdBy.id !== S.user.id); const box = $("#foreign-note");
  if (box) { box.classList.toggle("hidden", !foreign); if (foreign) box.querySelector("[data-foreign-name]").textContent = m.createdBy?.name || "другой пользователь"; }
}
let saveChain = Promise.resolve(true);
/** Поставить сохранение в очередь (запросы к одному анализу идут строго по одному). → true, если на сервере актуальная версия. */
function saveNow(opts = {}) { saveChain = saveChain.then(() => doSave(opts)).catch((e) => { console.warn("save", e); return false; }); return saveChain; }
async function doSave({ force = false } = {}) {
  if (!hasContent()) return true;
  if (S.conflict && !force) return false;
  const doc = S.a, id = doc.id;
  const sig = coreSignature(splitDoc(doc).core);
  const coreChanged = sig !== S.sig || S.baseVersion === null || force;
  if (!coreChanged && !S.aggDirty) { S.dirty = false; return true; }
  setSaveState("saving");
  const sendAgg = S.aggDirty; S.aggDirty = false;
  try {
    let last = null;
    if (coreChanged) { last = await history.saveCore(doc, S.baseVersion, { force }); if (S.a.id !== id) return true; S.baseVersion = last.version; S.sig = sig; }
    if (sendAgg) { last = await history.saveAggregates(doc, S.baseVersion, { force }); if (S.a.id !== id) return true; S.baseVersion = last.version; }
    S.conflict = null; S.dirty = coreSignature(splitDoc(S.a).core) !== S.sig || S.aggDirty;
    if (last) S.meta = { ...(S.meta || { createdBy: { id: S.user.id, name: S.user.name }, createdAt: last.updatedAt }), version: last.version, updatedAt: last.updatedAt, updatedBy: { id: S.user.id, name: S.user.name } };
    rememberLast(id); setSaveState(S.dirty ? "dirty" : "saved"); renderDocMeta(); updateHistCount();
    if (S.dirty) autosave();
    return true;
  } catch (e) {
    if (sendAgg) S.aggDirty = true;
    if (S.a.id !== id) return false;
    if (e.code === "conflict" || e.code === "exists") { S.conflict = e; setSaveState("conflict"); showConflict(e); return false; }
    setSaveState("error", e.message); return false;
  }
}
const autosave = debounce(() => saveNow(), 2000);
/** Результат дорогой задачи (AI-вердикт, патентный скан) сохраняем сразу, не дожидаясь паузы автосохранения. */
async function persistJobResult(label) {
  S.a.updatedAt = new Date().toISOString();
  if (!(await saveNow())) toast(`${label}: результат получен, но не сохранён в общую историю — см. индикатор под кнопками`, 8000);
}
window.addEventListener("beforeunload", (e) => { if (S.dirty && hasContent() && !S.leaving) { e.preventDefault(); e.returnValue = ""; } });
window.addEventListener("storage-down", () => setSaveState("error", "хранилище недоступно, скачайте JSON на всякий случай"));

// ---------- конфликт одновременного редактирования ----------
function showConflict(e) {
  const who = e.updatedBy?.name || "другой пользователь"; const when = e.updatedAt ? new Date(e.updatedAt).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" }) : "";
  $("#conflict-text").textContent = e.code === "exists" ? "Анализ с таким идентификатором уже есть в общей истории (его сохранили с другого устройства)." : `«${S.a.niche || "Без названия"}» изменил(а) ${who}${when ? " в " + when : ""}, пока вы работали с ним.`;
  const d = $("#conflict-dlg"); if (!d.open) d.showModal();
}
$("#save-state").addEventListener("click", () => { if (S.conflict) showConflict(S.conflict); });
$("#conflict-later").addEventListener("click", () => $("#conflict-dlg").close());
// ---------- история версий (spec 009) ----------
const VLABEL_SHORT = { go: "Go", go_conditional: "Go, условно", rework: "Доработка", no_go: "No-Go" };
let versionsFor = null; // { id, niche } — чей список открыт: текущий анализ или карточка из истории
async function openVersions(id = S.a.id, niche = S.a.niche) {
  if (id === S.a.id && !S.meta?.version) return toast("Анализ ещё не сохранён — истории версий пока нет");
  versionsFor = { id, niche }; const dlg = $("#versions-dlg"), list = $("#versions-list"); $("#versions-title").textContent = niche ? `Версии анализа «${niche}»` : "Версии анализа"; dlg.showModal(); list.innerHTML = '<p class="muted">Загрузка…</p>';
  try {
    const { items } = await history.versions(id);
    const t = (d) => new Date(d).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" });
    list.innerHTML = items.length ? `<table><thead><tr><th>Состояние на</th><th>Кто записал</th><th>Ниша</th><th>Вердикт</th><th>Отчёты</th><th></th></tr></thead><tbody>${items.map((v) => `<tr><td>${esc(t(v.stateAt))}<br><small class="muted">${v.reason === "restore" ? "до восстановления" : "до правок"} ${esc(v.archivedBy || "")}, ${esc(t(v.archivedAt))}</small></td><td>${esc(v.stateBy?.name || "—")}</td><td>${esc(v.niche || "—")}</td><td>${esc(VLABEL_SHORT[v.verdict] || "—")}${v.c1 != null ? ` · К1 ${v.c1}/8` : ""}</td><td>${v.hasAggregates ? '<span class="chip ok" title="Версия хранит и отчёты того момента">с отчётами</span>' : `<span class="chip na" title="Отчёты останутся текущие">${esc((v.sources || []).join(", ") || "—")}</span>`}</td><td><button data-restore="${esc(v.id)}">Восстановить</button></td></tr>`).join("")}</tbody></table>`
      : '<p class="muted">Прежних версий нет: анализ ещё не перезаписывали.</p>';
  } catch (e) { list.innerHTML = `<p class="muted">Не удалось загрузить версии: ${esc(e.message)}</p>`; }
}
$("#btn-versions").addEventListener("click", () => openVersions());
$("#versions-close").addEventListener("click", () => $("#versions-dlg").close());
$("#versions-list").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-restore]"); if (!b) return; b.disabled = true;
  try { const id = versionsFor?.id || S.a.id; if (id === S.a.id && S.dirty && !S.conflict) await saveNow(); const r = await history.restore(id, b.dataset.restore); $("#versions-dlg").close(); loadAnalysis(r.doc, r.meta); updateHistCount();
    toast(r.aggregatesRestored ? "Версия восстановлена вместе с отчётами; прежнее состояние тоже сохранено в версиях" : "Версия восстановлена (отчёты остались текущие); прежнее состояние сохранено в версиях", 7000); }
  catch (err) { toast("Не удалось восстановить: " + err.message, 7000); b.disabled = false; }
});
$("#foreign-copy").addEventListener("click", async () => {
  try { recompute(); const r = await history.copy(S.a); const g = await history.get(r.id); loadAnalysis(g.doc, g.meta); toast("Создана ваша копия — правки теперь идут в неё"); } catch (e) { toast("Не удалось создать копию: " + e.message, 6000); }
});
$("#conflict-copy").addEventListener("click", async () => {
  try { recompute(); const r = await history.copy(S.a); const g = await history.get(r.id); $("#conflict-dlg").close(); S.conflict = null; loadAnalysis(g.doc, g.meta); toast("Ваши правки сохранены как копия — вы её автор"); }
  catch (err) { toast("Не удалось сохранить копию: " + err.message, 7000); }
});
$("#conflict-reload").addEventListener("click", async () => {
  if (!confirm("Открыть свежую версию? Ваши несохранённые правки в этой вкладке пропадут.")) return;
  try { const g = await history.get(S.a.id); $("#conflict-dlg").close(); S.conflict = null; loadAnalysis(g.doc, g.meta); toast("Открыта свежая версия"); }
  catch (err) { toast(err.message, 7000); }
});
$("#conflict-force").addEventListener("click", async () => {
  if (!confirm("Перезаписать версию коллеги своими правками? Его изменения будут потеряны.")) return;
  $("#conflict-dlg").close(); const c = S.conflict; S.conflict = null; S.aggDirty = S.aggDirty || Boolean(Object.keys(S.a.aggregates || {}).length && c?.code === "exists");
  if (S.baseVersion === null) S.baseVersion = c?.version ?? 0;
  if (await saveNow({ force: true })) toast("Сохранено поверх версии коллеги"); else toast("Не удалось сохранить", 6000);
});

const hasContent = () => Boolean(S.a.niche || Object.values(S.a.aggregates || {}).some(Boolean) || S.a.inputs.cogs !== null);

// ---------- files ----------
const drop = $("#drop");
["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
drop.addEventListener("drop", (e) => handleFiles([...e.dataTransfer.files]));
$("#file-btn").addEventListener("click", () => $("#file-input").click());
$("#file-input").addEventListener("change", (e) => { const files = [...e.target.files]; e.target.value = ""; handleFiles(files); }); // копия: FileList живой и очищается вместе с value
async function handleFiles(list) {
  for (const f of list) {
    try {
      const r = await detectAndParse(f, { coreKeyword: S.a.coreKeyword, brands: allBrands() });
      if (r.kind === "import") { await importDoc(r.data); continue; }
      if (r.kind === "poe") { toast(addPoePart(r.data, r.meta), 5000); if (!S.a.niche) S.a.niche = r.data.meta.nicheTitle; if (!S.a.coreKeyword) S.a.coreKeyword = r.data.meta.nicheTitle; reannotateCerebro(); continue; } // бренды POE тоже помечают брендовые запросы // POE не заменяется, а добавляется к объединению ниш
      // Xray, Cerebro и SQP хранятся по одному: второй файл ЗАМЕНЯЕТ первый. Молчать об этом нельзя —
      // человек, бросивший двадцать пять выгрузок, увидел бы двадцать пять сообщений об успехе и один
      // оставшийся отчёт. Склейка нескольких выгрузок делается в одном файле, а не в двадцати пяти.
      const replaced = Boolean(S.a.aggregates[r.kind]);
      S.a.aggregates[r.kind] = r.data; S.a.sources[r.kind] = r.meta; S.aggDirty = true;
      if (r.kind === "poe") { if (!S.a.niche) S.a.niche = r.data.meta.nicheTitle; if (!S.a.coreKeyword) S.a.coreKeyword = r.data.meta.nicheTitle; }
      if (r.kind === "xray") reannotateCerebro();
      if (r.kind === "cerebro") { reannotateCerebro(); if (!S.a.inputs.clusterKeywords.length) autoCluster(); }
      toast(`${r.kind.toUpperCase()}: ${r.meta.rows} ${r.kind === "xray" || r.kind === "poe" ? "ASIN" : "строк"} из ${f.name}${r.meta.duplicatesDropped ? ` (дублей удалено: ${r.meta.duplicatesDropped})` : ""}${replaced ? " — ЗАМЕНИЛ прежний отчёт этого вида" : ""}`, replaced ? 7000 : 4000);
    } catch (err) { console.error(err); toast("Ошибка: " + err.message, 6000); }
  }
  markDirty(); renderAll();
}
/** Бренды для пометки брендовых запросов Cerebro: Xray + POE + исключённые бренды. */
const allBrands = () => knownBrands({ xray: S.a.aggregates.xray, poe: S.a.aggregates.poe, excludedBrands: S.a.inputs.excludedBrands });
function reannotateCerebro() {
  const c = S.a.aggregates.cerebro; if (!c) return;
  c.keywords = annotateKeywords(c.keywords, { coreKeyword: S.a.coreKeyword, brands: allBrands() });
  // чистка кластера: фраза с брендом целиком выпадает из кластера (и из Adj. SV, трафика, графика ключей), даже если попала туда раньше, когда бренды ещё не были известны
  const branded = new Set(c.keywords.filter((k) => k.isBranded || k.isAsin).map((k) => k.phrase));
  const before = S.a.inputs.clusterKeywords.length; S.a.inputs.clusterKeywords = S.a.inputs.clusterKeywords.filter((p) => !branded.has(p));
  const dropped = before - S.a.inputs.clusterKeywords.length; if (dropped) toast(`Из кластера убрано брендовых запросов: ${dropped}`, 5000);
}
function autoCluster() { const c = S.a.aggregates.cerebro; if (!c) return; const th = mergeThresholds(S.a.thresholds).traffic;
  const info = suggestClusterInfo(c.keywords, { coreKeyword: S.a.coreKeyword, minSv: S.a.inputs.clusterMinSv ?? th.minSv, minScore: S.a.inputs.clusterMinScore ?? th.minPerfScore, want: th.clusterWant, minCompetitors: S.a.inputs.clusterMinCompetitors ?? th.minCompetitors, limit: th.clusterLimit });
  S.a.inputs.clusterKeywords = info.phrases; S.lastCluster = info; }
$("#kw-minsv").addEventListener("input", (e) => { $("#kw-minsv").parentElement.querySelector("output").textContent = e.target.value; });
$("#kw-minsv").addEventListener("change", (e) => { S.a.inputs.clusterMinSv = Number(e.target.value); autoCluster(); markDirty(); renderAll(); });
$("#kw-mincomp").addEventListener("change", (e) => { const c = S.a.aggregates.cerebro; const byScore = hasPerfScore(c?.keywords || []); const v = Number(e.target.value); if (byScore) S.a.inputs.clusterMinScore = Math.min(10, Math.max(0, Number.isFinite(v) ? v : 8)); else S.a.inputs.clusterMinCompetitors = Math.max(1, v || 3); autoCluster(); markDirty(); renderAll(); });
$("#kw-sort").addEventListener("change", renderCluster);
$("#kw-auto").addEventListener("click", () => { autoCluster(); markDirty(); renderAll(); });
/** Что отбор предлагает сверх уже выбранного. Нужно, потому что «Автовыбор» ПЕРЕЗАПИСЫВАЕТ выбор:
 *  после spec 023 у людей есть кластеры, из которых прежнее правило выбросило нужные фразы (в живом случае —
 *  все 135, отобранные вручную), и восстанавливать их перезаписью нельзя: ручную работу не вернуть. */
function clusterInfo() {
  const c = S.a.aggregates.cerebro; if (!c) return null;
  const th = mergeThresholds(S.a.thresholds).traffic;
  return suggestClusterInfo(c.keywords, { coreKeyword: S.a.coreKeyword, minSv: S.a.inputs.clusterMinSv ?? th.minSv, minScore: S.a.inputs.clusterMinScore ?? th.minPerfScore, want: th.clusterWant, minCompetitors: S.a.inputs.clusterMinCompetitors ?? th.minCompetitors, limit: th.clusterLimit });
}
function missingFromCluster() {
  const info = clusterInfo(); if (!info) return [];
  const have = new Set(S.a.inputs.clusterKeywords);
  return info.phrases.filter((p) => !have.has(p));
}
$("#kw-add").addEventListener("click", () => {
  const add = missingFromCluster();
  if (!add.length) { toast("Отбор не предлагает ничего сверх того, что уже выбрано", 4000); return; }
  S.a.inputs.clusterKeywords = [...S.a.inputs.clusterKeywords, ...add];
  toast(`Добавлено фраз: ${add.length}. Снято не было ничего; шаг отменяется через «🕘 Версии»`, 6000);
  markDirty(); renderAll();
});
$("#kw-none").addEventListener("click", () => { S.a.inputs.clusterKeywords = []; markDirty(); renderAll(); });
// ---------- несколько ниш POE в одном анализе (spec 007) ----------
// aggregates.poe — всегда ОДИН объект, по которому идёт расчёт (одна ниша как есть или объединение); aggregates.poeParts хранит ниши по отдельности, только когда их больше одной.
function poeParts() { const g = S.a.aggregates; return g.poeParts?.length ? g.poeParts : g.poe && !g.poe.merged ? [g.poe] : []; }
function setPoeParts(parts, metas) {
  const g = S.a.aggregates;
  if (!parts.length) { delete g.poe; delete g.poeParts; S.a.sources.poe = null; }
  else { const poe = mergePoe(parts); g.poe = poe; if (parts.length > 1) g.poeParts = parts; else delete g.poeParts;
    const byKey = new Map(metas.map((m) => [m.key, m])); const w = new Map((poe.merged?.niches || []).map((n) => [n.key, n.weight]));
    const list = parts.map((p) => { const key = poePartKey(p), m = byKey.get(key) || {}; return { key, fileName: m.fileName || "", nicheTitle: p.meta?.nicheTitle || "", nicheId: p.meta?.nicheId || null, format: p.format === 2 ? 2 : 1, missing: Object.entries(p.parts || {}).filter(([, s]) => s === "missing").map(([k]) => k), rows: p.asinMetrics.length, capturedAt: p.meta?.capturedAt || null, loadedAt: m.loadedAt || null, weight: w.get(key) ?? 1 }; });
    S.a.sources.poe = parts.length > 1 ? { fileName: `${parts.length} ниш(и) POE`, rows: poe.asinMetrics.length, nicheTitle: poe.meta.nicheTitle, capturedAt: poe.meta.capturedAt, parts: list } : { ...list[0], parts: undefined }; }
  S.aggDirty = true;
}
const poeMetas = () => (S.a.sources.poe?.parts?.length ? S.a.sources.poe.parts : S.a.sources.poe ? [{ ...S.a.sources.poe, key: poePartKey(S.a.aggregates.poe) }] : []);
function addPoePart(data, meta) {
  const before = poeParts(), metas = poeMetas(); const res = upsertPoePart(before, data); const { parts, action } = res; const key = poePartKey(data);
  // spec 032: файл ниши другого формата Amazon в анализ не добавляется — периоды несопоставимы. Отказ приходит из ядра.
  if (action === "rejected") throw new Error(res.message);
  setPoeParts(parts, [...metas.filter((m) => m.key !== key), { ...meta, key }]);
  const title = data.meta.nicheTitle || meta.fileName;
  return action === "updated" ? `POE: ниша «${title}» обновлена (${data.asinMetrics.length} ASIN)` : parts.length > 1 ? `POE: добавлена ниша «${title}» — объединено ниш: ${parts.length}, товаров без дублей: ${S.a.aggregates.poe.asinMetrics.length}` : `POE: ${data.asinMetrics.length} ASIN из ${meta.fileName}`;
}
function removePoePart(key) { setPoeParts(poeParts().filter((p) => poePartKey(p) !== key), poeMetas().filter((m) => m.key !== key)); reannotateCerebro(); markDirty(); renderAll(); }
function removeSource(kind) { if (kind === "poe") delete S.a.aggregates.poeParts; delete S.a.aggregates[kind]; S.a.sources[kind] = null; S.aggDirty = true; if (kind === "cerebro") S.a.inputs.clusterKeywords = []; else reannotateCerebro(); markDirty(); renderAll(); }

function renderFileList() {
  const el = $("#filelist"); const labels = { xray: "Xray", cerebro: "Cerebro", poe: "POE", sqp: "SQP" };
  const pc = (v) => Math.round(v * 100) + " %";
  const PART_RU = { products: "товаров", metrics: "метрик и запросов", trends: "трендов", reviews: "отзывов" };
  // spec 032: формат файла ниши и недостающие части видны прямо в списке файлов.
  const fmtNote = (p) => (p.format === 2 ? " · новый формат Amazon" : "") + (p.missing?.length ? ` · <b class="warn-text" title="Расширение эту часть не собрало — соберите нишу ещё раз">в файле нет: ${esc(p.missing.map((k) => PART_RU[k] || k).join(", "))}</b>` : "");
  const poeCards = (v) => v.parts.map((p) => `<div class="filecard"><span class="tag">POE</span><span class="muted">${esc(p.nicheTitle || p.fileName)} · ${p.rows} ASIN · ${pc(p.weight)} рынка${fmtNote(p)}${p.fileName ? ` · <small>${esc(p.fileName)}</small>` : ""}</span><button class="x" data-rm-poe="${esc(p.key)}" title="Убрать эту нишу из объединения">✕</button></div>`).join("") + `<div class="muted" style="font-size:.8rem;margin:-.1rem 0 .3rem">Ниши объединены в один рынок: ${v.rows} товаров без дублей. Ещё один POE-файл добавит нишу, файл той же ниши — обновит её.</div>`;
  el.innerHTML = Object.entries(S.a.sources || {}).filter(([, v]) => v).map(([k, v]) => k === "poe" && v.parts?.length > 1 ? poeCards(v) : `<div class="filecard"><span class="tag">${labels[k]}</span><span class="muted">${esc(v.fileName || "")} · ${v.rows ?? ""} ${k === "xray" ? "ASIN" : k === "cerebro" ? "ключей" : k === "poe" ? "ASIN" : "строк"}${v.duplicatesDropped ? ` · <b title="одинаковые ASIN учтены один раз">дублей удалено: ${v.duplicatesDropped}</b>` : ""}${v.nicheTitle ? " · " + esc(v.nicheTitle) : ""}${k === "poe" ? fmtNote(v) : ""}</span><button class="x" data-rm="${k}" title="Убрать">✕</button></div>`).join("") || '<div class="muted" style="font-size:.85rem">Ничего не загружено</div>';
  $$("[data-rm]", el).forEach((b) => b.addEventListener("click", () => removeSource(b.dataset.rm)));
  $$("[data-rm-poe]", el).forEach((b) => b.addEventListener("click", () => removePoePart(b.dataset.rmPoe)));
}
function renderCluster() {
  const c = S.a.aggregates.cerebro; const det = $("#det-cluster");
  if (!c) { det.classList.add("hidden"); return; }
  det.classList.remove("hidden");
  const sel = new Set(S.a.inputs.clusterKeywords); const q = ($("#kw-filter").value || "").toLowerCase();
  const th = mergeThresholds(S.a.thresholds).traffic; const minSv = S.a.inputs.clusterMinSv ?? th.minSv;
  const multi = Boolean(c.flags?.multiAsin);
  $("#kw-multi").classList.toggle("hidden", !multi);
  if (multi) {
    const byScore = hasPerfScore(c.keywords);
    const lbl = $('label[for="kw-mincomp"]'); const inp = $("#kw-mincomp");
    if (byScore) {
      const cur = S.a.inputs.clusterMinScore ?? th.minPerfScore;
      lbl.textContent = "Мин. Competitor Performance Score (Cerebro)"; inp.min = 0; inp.max = 10; inp.step = 2; inp.value = cur;
      const st = competitorStats(c.keywords, { minScore: cur, minSv });
      const info = suggestClusterInfo(c.keywords, { coreKeyword: S.a.coreKeyword, minSv, minScore: cur, want: th.clusterWant, limit: th.clusterLimit });
      const soft = info.steppedDown ? ` Под порог ${cur} попало мало фраз, поэтому взят ${info.score} — в узкой нише даже у лидеров score редко доходит до 10.` : "";
      $("#kw-multi-note").textContent = `Score — та же метрика, что фильтр Competitor Performance в Cerebro: высокая там, где конкуренты стоят на первых местах. Порог ${cur}: подходит ${st.fits} фраз, из них с SV ≥ ${minSv} — ${st.fitsBySv} (со score 10 — ${st.perfect}).${soft} Порог сразу пересобирает кластер автовыбором (не больше 60 фраз); список ключей ниже он не фильтрует.`;
    } else {
      const def = defaultMinCompetitors(c, th.minCompetitors); const cur = S.a.inputs.clusterMinCompetitors ?? def;
      lbl.textContent = "Мин. конкурентов в топе (multi-ASIN Cerebro)"; inp.min = 1; inp.max = 20; inp.step = 1; inp.value = cur;
      const fits = c.keywords.filter((k) => !k.isAsin && !k.isBranded && (k.rankingCompetitors ?? 0) >= cur);
      $("#kw-multi-note").textContent = `В этой выгрузке нет колонки Competitor Performance Score, считаем по числу ранжирующихся конкурентов (максимум по одной фразе — ${c.flags.maxCompetitors}). Порог ${cur}: подходит ${fits.length} фраз, из них с SV ≥ ${minSv} — ${fits.filter((k) => k.sv >= minSv).length}. Порог сразу пересобирает кластер автовыбором (не больше 60 фраз).`;
    }
  }
  const ms = $("#kw-minsv"); ms.value = minSv; ms.parentElement.querySelector("output").textContent = String(minSv);
  const sort = $("#kw-sort").value; const by = { sv: (k) => k.sv, sales: (k) => k.keywordSales ?? -1, comp: (k) => (k.rankingCompetitors ?? -1) * 1e6 + k.sv, rel: (k) => k.relevance * 1e7 + k.sv }[sort] || ((k) => k.sv);
  const list = c.keywords.filter((k) => (S.kwShowAll || sel.has(k.phrase) || (!k.isAsin && !k.isBranded)) && (!q || k.phrase.toLowerCase().includes(q))).sort((a, b) => by(b) - by(a)).slice(0, 400);
  $("#kwlist").innerHTML = list.map((k) => `<label><input type="checkbox" data-kw="${esc(k.phrase)}" ${sel.has(k.phrase) ? "checked" : ""}><span>${esc(k.phrase)}${k.isCore ? " ★" : ""}${k.isBranded ? ' <span class="chip warn">бренд</span>' : ""}${k.isAsin ? ' <span class="chip na">ASIN</span>' : ""}${k.sv < minSv ? ' <span class="chip na" title="ниже порога SV">low</span>' : ""}</span><span class="sv" title="SV${k.keywordSales != null ? " · продаж " + k.keywordSales : ""}${multi ? " · конкурентов " + (k.rankingCompetitors ?? "—") : ""}">${k.sv.toLocaleString("ru-RU")}${multi && k.rankingCompetitors != null ? ` <small>· ${k.rankingCompetitors}👥</small>` : ""}${k.keywordSales != null ? ` <small>· ${k.keywordSales}🛒</small>` : ""}</span></label>`).join("");
  $("#cluster-count").textContent = `(${sel.size})`;
  const total = c.keywords.length, shown = c.keywords.filter((k) => !k.isAsin && !k.isBranded).length, asins = c.keywords.filter((k) => k.isAsin).length, branded = c.keywords.filter((k) => k.isBranded).length;
  // Подпись называет ПРАВИЛО, а не только числа: до spec 023 имя бренда искалось куском слова, марка MET
  // делала брендовыми все фразы со словом «helMET», и строка «скрыто брендовых 6909» читалась как исправная работа фильтра.
  const miss = missingFromCluster().length;
  // Планка смысловой близости видна при ЛЮБОМ формате выгрузки: это ответ на вопрос, почему в кластере
  // нет (или есть) фраз вроде «capacete bike» при ключе «bike helmet». Блок про Competitor Performance Score
  // для выгрузки по одному конкуренту скрыт целиком, и прятать планку вместе с ним нельзя.
  const ci = clusterInfo();
  const near = ci ? ` · близость: ${ci.closenessLabel}${ci.closenessSteppedDown ? " (по главному слову набралось мало — планка смягчена)" : ""}` : "";
  $("#kw-stats").textContent = `всего ${total.toLocaleString("ru-RU")} · скрыто ASIN ${asins}, брендовых ${branded} (имя бренда — отдельным словом) · показано ${Math.min(list.length, 400)}${multi ? " · multi-ASIN" : ""}`
    + near + (miss ? ` · отбор предлагает ещё ${miss} фраз сверх выбранного` : "");
}
function renderBrandChips() {
  const det = $("#det-brands"); const comp = S.a.results?.competition;
  const brands = comp?.brands?.length ? comp.brands : [];
  const excluded = new Set(S.a.inputs.excludedBrands);
  const all = [...new Set([...brands.slice(0, 40).map((b) => b.brand), ...excluded])];
  if (!all.length) { det.classList.add("hidden"); return; }
  det.classList.remove("hidden");
  const cont = new Set((comp?.contaminationCandidates || []).map((c) => c.brand));
  $("#brandchips").innerHTML = all.map((b) => `<label class="chip ${excluded.has(b) ? "fail" : cont.has(b) ? "warn" : ""}"><input type="checkbox" data-brand="${esc(b)}" ${excluded.has(b) ? "checked" : ""}> ${esc(b)}${cont.has(b) ? " ?" : ""}</label>`).join("");
}
function renderOverrides() {
  const names = { "1a": "Niche Revenue, $/мес", "1b": "Средняя цена, $", "1c": "Adj. SV, /мес", "1d": "Отзывы по нише, шт", "1e": "Top brand share, доля (0.25)", "1f": "Концентрация ниши (HHI)", "1g": "Сезонная просадка, доля", "1h": "Успешность запусков, доля" };
  const ov = S.a.inputs.manualOverrides || {};
  $("#overrides").innerHTML = Object.entries(names).map(([k, n]) => `<div class="row" style="margin-bottom:.4rem"><div style="flex:2 1 160px"><label>${k} — ${n}</label><input type="number" step="any" data-ov="${k}:value" value="${ov[k]?.value ?? ""}" placeholder="авто: ${fmtAuto(k)}"></div><div style="flex:2 1 120px"><label>источник/заметка</label><input data-ov="${k}:note" value="${esc(ov[k]?.note ?? "")}" placeholder="скрин Cerebro…"></div></div>`).join("");
}
function fmtAuto(k) { const it = S.a.results?.criterion1?.items?.[k]; if (!it) return "—"; const v = it.autoValue ?? it.value; return typeof v === "number" ? (it.pct ? (v * 100).toFixed(1) + " %" : Math.round(v).toLocaleString("ru-RU")) : "нет данных"; }
function renderChallengerUser() {
  const items = { 3: "Лояльность к бренду", 4: "Уязвимость лидера", 5: "Многоигровое поле", 7: "Дифференциация (ТЗ)", 8: "Патент / FTO" };
  const u = S.a.inputs.challenger || {};
  $("#challenger-user").innerHTML = Object.entries(items).map(([k, n]) => { const o = u[k] || {}; return `<div class="row" style="margin-bottom:.4rem"><div style="flex:2 1 120px"><label>${k}. ${n}</label><select data-ch="${k}:status"><option value="auto" ${!o.status || o.status === "auto" ? "selected" : ""}>авто</option><option value="ok" ${o.status === "ok" ? "selected" : ""}>зелёный</option><option value="warn" ${o.status === "warn" ? "selected" : ""}>жёлтый</option><option value="fail" ${o.status === "fail" ? "selected" : ""}>красный</option></select></div><div style="flex:1 1 110px"><label>тип</label><select data-ch="${k}:kind"><option value="confirmed" ${o.kind === "confirmed" ? "selected" : ""}>🟢 подтверждено</option><option value="assumed" ${o.kind === "assumed" ? "selected" : ""}>🟡 допущение</option><option value="decided" ${o.kind === "decided" || (!o.kind && k === "7") ? "selected" : ""}>🔵 решено</option></select></div><div style="flex:3 1 160px"><label>основание</label><input data-ch="${k}:note" value="${esc(o.note || "")}" placeholder="${k === "7" ? "измеримое требование ТЗ" : "данные/ссылка"}"></div></div>`; }).join("");
}
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ---------- AI ----------
dash.addEventListener("click", (e) => { const b = e.target.closest('[data-action="ai"]'); if (b) startAi(); const cb = e.target.closest("[data-action^=\"config-\"], [data-action^=\"tz-\"], [data-action=\"price-apply\"]"); if (cb) return configAction(cb); const pd = e.target.closest('[data-action="patents-docx"]'); if (pd) return downloadPatentsDocx(); const pb = e.target.closest('[data-action="patents"]'); if (pb) startPatentScan(); const sb = e.target.closest('[data-action="settings"]'); if (sb) { e.preventDefault(); showTab("settings"); } });
$("#btn-patents").addEventListener("click", () => startPatentScan());
$("#btn-ai").addEventListener("click", () => startAi());
async function startAi(resumeJobId = null) {
  if (S.aiBusy) return;
  if (!S.a.results) renderAll();
  S.aiBusy = true; $("#btn-ai").disabled = true; clearJoined();
  const chosen = modelAi();
  if (S.a.ai) R().update(dash, S.a, renderOpts(), ["ai"]); // прежний результат затемняем, пока идёт новый
  const prog = $("#ai-progress"), status = $("#ai-status");
  if (prog) { prog.classList.remove("hidden"); prog.textContent = ""; } if (status) status.textContent = resumeJobId ? "продолжаю задачу после перезагрузки…" : `запрос… (${chosen || "модель по умолчанию"})`;
  try {
    // ТЕ ЖЕ ФАКТЫ, ЧТО И В ТЗ: собранные отзывы приходят отдельным запросом и живут в RV.data.
    const ai = await runAi(S.a, { model: chosen || undefined, resumeJobId, context: tzContext(),
      onJoined: (j) => showJoined("#ai-status", j),
      onMeta: (m) => { if (status) status.textContent = `модель ${m.model}…`; },
      onThinking: (t) => { if (prog) { prog.textContent += t; prog.scrollTop = prog.scrollHeight; } },
      onProgress: (n) => { if (status) status.textContent = `формирую ответ… ${n} симв.`; },
      onReconnect: (n) => { if (status) status.textContent = `связь прервалась — переподключаюсь (${n})… задача продолжается на сервере`; } });
    S.a.ai = ai; S.a.status = "ai_done"; S.dirty = true;
    R().update(dash, S.a, renderOpts(), ["hero", "ai"]);
    await persistJobResult("AI");
    toast(ai.adjustedByRules ? "AI-вердикт получен и скорректирован правилами" : "AI-вердикт получен");
  } catch (err) {
    console.error(err);
    if (status) status.textContent = "ошибка: " + err.message; toast("AI: " + err.message, 7000);
  } finally { S.aiBusy = false; $("#btn-ai").disabled = false; R().update(dash, S.a, renderOpts(), ["ai"]); }
}

async function startPatentScan(resumeJobId = null) {
  if (S.patBusy) return;
  if (!S.a.coreKeyword && !S.a.niche) return toast("Укажите нишу / главный ключ");
  if (!S.a.results) renderAll();
  S.patBusy = true; $("#btn-patents").disabled = true; clearJoined();
  if (S.a.patents) R().update(dash, S.a, renderOpts(), ["patents"]);
  const setStatus = (t) => { for (const el of [$("#patents-status"), $("#patents-side-status")]) if (el) el.textContent = t; };
  setStatus(resumeJobId ? "продолжаю скан после перезагрузки…" : "запуск…");
  try {
    const brands = (S.a.results?.competition?.brands || []).slice(0, 6).map((b) => b.brand);
    const hypotheses = (S.a.ai?.differentiation || []).map((d) => d.hypothesis);
    const chosen = modelPatents();
    const scan = await runPatentScan(S.a, { niche: S.a.niche, coreKeyword: S.a.coreKeyword, feature: S.a.inputs.patentFeature || "", hypotheses, brands, options: chosen ? { model: chosen } : {} },
      { resumeJobId, onJoined: (j) => showJoined("#patents-status", j), onStage: (d) => setStatus(d.text || d.stage), onReconnect: (n) => setStatus(`связь прервалась — переподключаюсь (${n})…`) });
    S.a.patents = scan; if (S.a.ai && !S.a.ai.staleSince) S.a.ai.staleSince = new Date().toISOString(); // AI-вердикт считался без этих данных
    // Скан прошёл — отвечаем за менеджера в чеклисте «Патенты / FTO», если он там ничего не выбирал.
    if ((S.a.inputs.checklist?.patentSearch ?? "none") === "none" && ["clear", "unsure", "conflict"].includes(scan.status)) { S.a.inputs.checklist.patentSearch = scan.status; S.a.inputs.checklist.patentSearchFromScan = true; syncForm(); }
    renderAll(); await persistJobResult("Патентный скан");
    setStatus(`готово: ${{ conflict: "есть красные флаги", unsure: "требует проверки", clear: "явных пересечений нет" }[scan.status] || scan.status}`);
    toast("Патентный скан завершён — критерий 8 получил статус «допущение»");
    document.getElementById("sec-patents")?.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (e) { console.error(e); setStatus("ошибка: " + e.message); toast("Патентный скан: " + e.message, 7000); }
  finally { S.patBusy = false; $("#btn-patents").disabled = false; R().update(dash, S.a, renderOpts(), ["patents"]); }
}


// ---------- этап 2: конфигурация продукта и ТЗ производителю (spec 010) ----------
const cfgTh = () => mergeThresholds(S.a.thresholds);
const cfgStatus = (id, t) => { const el = $(id); if (el) el.textContent = t; };

// ---- spec 027: операция уже идёт, и прогон ЧУЖОЙ ----
// Молчать об этом нельзя: человек решил бы, что прогон его, и не понял бы, почему результат
// посчитан не по его параметрам (другая модель, другая схема полей, другой охват).
// Надпись держится на экране до конца работы — её нельзя затереть сообщением о ходе работ.
const showJoined = (anchorId, j) => {
  const el = $(anchorId); if (!el) return;
  let note = $("#job-joined-note");
  if (!note) { note = document.createElement("p"); note.id = "job-joined-note"; note.className = "joined-note"; }
  note.textContent = joinedNote(j);
  (el.closest(".row") || el).insertAdjacentElement("afterend", note);
};
const clearJoined = () => { const n = $("#job-joined-note"); if (n) n.remove(); };
const JSON_H = { "content-type": "application/json", "x-requested-with": "fba" };
function mergeListings(listings) { if (!listings || !Object.keys(listings).length) return; S.a.aggregates.listings = { ...(S.a.aggregates.listings || {}), ...listings }; S.aggDirty = true; }
function ensureConfig() { if (!S.a.config) S.a.config = {}; return S.a.config; }
function renderConfig(ids = ["config", "tz"]) { recompute(); R().update(dash, S.a, renderOpts(), ids); autosave(); }
function gotoConfig(id = "sec-config") { showTab("analysis"); setStage(2); const el = document.getElementById(id); if (!el || el.classList.contains("hidden")) return toast("Секция появится после загрузки Xray"); el.scrollIntoView({ behavior: "smooth", block: "start" }); el.classList.add("flash"); setTimeout(() => el.classList.remove("flash"), 1600); }
dash.addEventListener("click", (e) => { const a = e.target.closest("[data-goto]"); if (a) { e.preventDefault(); gotoConfig(a.dataset.goto); } });

// ---------- spec 029: выбор карточек, оценок и предела; запуск сбора ----------
// Сумма пересчитывается ЗДЕСЬ, из уже загруженной выгрузки, и НИ РАЗУ не обращается к источнику:
// обращение к платному сервису ради того, чтобы показать цену, само стоило бы денег.
/** Перерисовка списка НЕ должна дёргать человека под рукой: секция рисуется заново целиком,
 *  и прокрутка списка вместе с фокусом слетала в начало на КАЖДОЙ галочке (жалоба 2026-12-03).
 *  Тот же урок, что с ползунками «Живой экономики»: короткий путь пересчёта обязан сохранять
 *  то, с чем человек сейчас взаимодействует. */
function redrawReviewsPick() {
  const before = dash.querySelector("#reviews-scroll");
  const top = before ? before.scrollTop : 0;
  const act = document.activeElement;
  const focused = act && act.dataset ? act.dataset.reviewCard || null : null;
  R().update(dash, S.a, renderOpts(), ["reviews"]);
  const after = dash.querySelector("#reviews-scroll");
  if (after) after.scrollTop = top;
  if (focused) { const el = dash.querySelector('[data-review-card="' + focused + '"]'); if (el) el.focus(); }
}
dash.addEventListener("change", (e) => {
  const card = e.target.closest("[data-review-card]");
  if (card) {
    const key = card.dataset.reviewCard;
    const fam = (reviewsPick()?.cards || []).find((c) => c.key === key);
    // отмечаем ПРЕДСТАВИТЕЛЯ товара: в платный запрос уйдёт он, остальные вариации получат его отзывы
    if (fam) { if (card.checked) RV.sel.add(fam.representative); else for (const m of fam.members) RV.sel.delete(m); }
    return redrawReviewsPick();
  }
  // Общий переключатель. СНЯТИЕ УБИРАЕТ ТОЛЬКО РЕКОМЕНДОВАННЫЕ: выбор, сделанный руками,
  // человек не поручал трогать, а восстановить его он не сможет — список длинный.
  const recAll = e.target.closest("[data-review-rec-all]");
  if (recAll) {
    const P = reviewsPick();
    const recs = (P?.cards || []).filter((c) => P.recommended[c.key]);
    for (const c of recs) { if (recAll.checked) RV.sel.add(c.representative); else for (const m of c.members) RV.sel.delete(m); }
    return redrawReviewsPick();
  }
  const star = e.target.closest("[data-review-star]");
  if (star) {
    const v = Number(star.dataset.reviewStar);
    RV.stars = star.checked ? [...new Set([...RV.stars, v])].sort((a, b) => a - b) : RV.stars.filter((x) => x !== v);
    if (!RV.stars.length) RV.stars = [v];           // совсем без оценок собирать нечего
    return redrawReviewsPick();
  }
  const cap = e.target.closest("[data-review-cap]");
  if (cap) { const n = Math.max(1, Math.min(1000, Number(cap.value) || 30)); RV.cap = n; return redrawReviewsPick(); }
});
dash.addEventListener("click", (e) => {
  if (e.target.closest('[data-action="reviews-collect"]')) return startReviewsCollect();
  const dig = e.target.closest('[data-action="reviews-digest"]');
  if (dig) return startReviewsDigest(dig);
  const open = e.target.closest(".rv-open");
  if (open) return toggleReviewTexts(open);
  const asp = e.target.closest(".rv-aspect");
  if (asp) return toggleAspectTexts(asp);
});

/**
 * ОБОБЩЕНИЕ СОБРАННЫХ ОТЗЫВОВ ДЛЯ ТЕХНИЧЕСКОГО ЗАДАНИЯ (spec 030, FR-028).
 *
 * ПРОВОДКА ОКАЗАЛАСЬ ДАРМОВОЙ: факты задания строятся ЗДЕСЬ, В БРАУЗЕРЕ, а обобщение тут
 * уже прочитано (RV.data из GET /api/reviews). Серверу ничего передавать не нужно, и ключ
 * операции spec 027 не трогается — он сравнивает для ТЗ только модель.
 *
 * Названия признаков уходят ИСХОДНЫЕ АНГЛИЙСКИЕ: словарь перевода — дело экрана, а не документа,
 * по которому производитель делает товар.
 */
function tzContext() {
  const D = RV.data; if (!D) return {};
  const niche = D.niche || [];
  const summaries = D.summaries || [];
  const insights = D.insights || [];
  if (!summaries.length && !insights.length) return {};   // отзывов нет — блока нет вовсе (FR-028c)
  const reviews = (D.digest || []).reduce((a, r) => a + (r.n || 0), 0);
  const ratings = insights.length ? insights[0].ratings : RV.stars;
  return {
    reviewsSummary: {
      products: summaries.length,
      aspects: niche.map((a) => ({
        name: a.nameRaw,
        // РУССКОЕ НАЗВАНИЕ ЕДЕТ РЯДОМ С ИСХОДНЫМ. Вердикт читает человек по-русски, и
        // «Jamming/Clogging» в русской фразе — такой же мусор, как имя поля из кода.
        // В ТЗ уходит ТОЛЬКО исходное (D7): его читает производитель, и перевод там вреден.
        nameRu: (typeof RVLABELS !== "undefined" ? RVLABELS.label(a.nameRaw) : a.nameRaw),
        positivePct: a.mentions ? a.positive / a.mentions * 100 : null,
        negativePct: a.mentions ? a.negative / a.mentions * 100 : null,
        // ДОЛЯ ВСЕХ ЖАЛОБ — знаменатель один на всю нишу, и только по ней строки сравнимы между
        // собой. Без неё модель повторила бы ошибку, которую владелец нашёл на экране 2026-12-03:
        // три жалобы с их 43 % выглядели важнее сорока одной с её 26 %.
        complaintSharePct: (a.complaintShare ?? 0) * 100,
        mentions: a.mentions,
      })),
      conclusion: insights.filter((x) => x.kind === "summary").map((x) => ({ text: x.text, support: x.support })),
      claims: insights.filter((x) => x.kind === "claim").map((x) => ({ text: x.text, support: x.support })),
      basis: { reviews, ratings },
    },
  };
}

/**
 * РАЗБОР СОБРАННЫХ ТЕКСТОВ МОДЕЛЬЮ (spec 030, US2).
 *
 * Отзывы уже оплачены — платного источника здесь нет, тратится только квота модели.
 * Неудача НИЧЕГО НЕ СТИРАЕТ: прежний разбор остаётся на месте (FR-018), и об этом говорится
 * прямо, иначе упавший разбор читался бы как «разбора нет».
 */
async function startReviewsDigest(btn) {
  // РАЗБОР ИДЁТ ПО ВСЕМ СОБРАННЫМ ОТЗЫВАМ СРАЗУ (правка владельца 2026-12-03). Список товаров
  // берётся из того же ответа, которым нарисован раздел, — придумывать его здесь нечего,
  // и ключ разбора считает сервер по этому же списку.
  // СОСТАВ — ВСЁ СОБРАННОЕ, А НЕ ТОЛЬКО ТОВАРЫ С СОХРАНЁННЫМ ОБОБЩЕНИЕМ. Счётная картина
  // (`digest`) считается базой по САМИМ отзывам и покрывает их все; обобщения есть лишь у тех,
  // кого собрали после починки потери данных. 2026-12-03 на проде это было 5 товаров из 14,
  // и разбор «по всему собранному» посчитался по 46 отзывам из 208. Сервер этот список ещё раз
  // расширит по ключу родства — здесь мы просто не отдаём ему заведомо урезанный.
  const keys = [...new Set([
    ...(RV.data?.digest || []).map((x) => x.asin),
    ...(RV.data?.summaries || []).map((x) => x.family_key),
  ].filter(Boolean))];
  // КНОПКА НЕ ИМЕЕТ ПРАВА НИЧЕГО НЕ СДЕЛАТЬ МОЛЧА. Прежняя редакция просто возвращалась, и
  // нажатие выглядело как сломанная кнопка: человек жмёт второй и третий раз, а приложение
  // знает причину и не говорит её. Любой отказ теперь называет себя словами.
  if (!S.a) return toast("Разбор нечего запускать: анализ не открыт.", 7000);
  if (!keys.length) {
    return toast("Разбор нечего запускать: в этом анализе нет ни одного собранного отзыва. "
      + "Обновите страницу (Ctrl+Shift+R) — если кнопка не отвечает, страница выполняет старую версию приложения.", 12000);
  }
  // РАЗБИРАЕМ ТО, ЧТО СОБРАНО, А НЕ ТО, ЧТО ОТМЕЧЕНО ГАЛОЧКАМИ.
  // Галочки управляют ПОКУПКОЙ: какие оценки собирать дальше. Разбор же идёт по уже оплаченным
  // отзывам, и набор у них свой. Живой случай 2026-12-03: в базе лежат 1★ 46 · 2★ 34 · 3★ 109 ·
  // 4★ 19 и НИ ОДНОЙ пятёрки — при галочке «5★» разбор честно находил ноль отзывов и отказывался,
  // а человек видел кнопку, которая «не работает». Набор берётся из счётной картины собранного.
  const have = (RV.data?.digest || []).reduce((acc, x) => {
    for (const k of [1, 2, 3, 4, 5]) if (Number(x["r" + k]) > 0) acc.add(k);
    return acc;
  }, new Set());
  const ratings = have.size ? [...have].sort((a, b) => a - b) : RV.stars;
  const was = btn.textContent;
  btn.disabled = true; btn.textContent = "разбираю…";
  try {
    const done = await runReviewsDigest({
      familyKeys: keys, ratings, market: "US", analysisId: S.a.id, niche: S.a.niche, model: modelAi(),
    }, {
      onJoined: (j) => { btn.textContent = "разбор уже идёт…"; toast(joinedNote(j), 9000); },
      onStage: (d) => { btn.textContent = String(d.text || d.stage || "разбираю…").slice(0, 40); },
      onReconnect: (n) => { btn.textContent = "переподключаюсь (" + n + ")…"; },
    });
    toast("Разобрано " + done.insights + " утверждений по " + done.reviewsUsed + " отзывам "
      + (done.scopeLabel || "") + (done.droppedIds ? " · отброшено выдуманных ссылок: " + done.droppedIds : ""), 9000);
    await loadReviewsData(true);
  } catch (err) {
    toast("Разбор не удался: " + err.message + " Прежний разбор остался на месте.", 9000);
  } finally { btn.disabled = false; btn.textContent = was; }
}

/**
 * ПОКАЗ ТЕКСТОВ ОТЗЫВОВ — ТОЛЬКО ПО ЯВНОМУ НАЖАТИЮ (FR-027a, ворота SC-011).
 *
 * Тексты не лежат в разметке скрытыми: скрытое находится поиском по странице и уезжает
 * в сохранённую копию. Они подтягиваются из НАШЕЙ базы в момент нажатия — платный источник
 * при показе не вызывается никогда (FR-027b), эти отзывы уже оплачены.
 */
async function toggleReviewTexts(btn) {
  const box = document.getElementById(btn.dataset.rv);
  if (!box) return;
  if (!box.hidden) { box.hidden = true; box.innerHTML = ""; btn.textContent = "показать отзывы"; return; }
  btn.disabled = true; btn.textContent = "читаю…";
  try {
    const r = await fetch("/api/reviews/texts?market=US&ids=" + encodeURIComponent(btn.dataset.ids || ""),
      { headers: { "x-requested-with": "fba" } });
    const list = r.ok ? ((await r.json()).reviews || []) : [];
    const esc = (t) => String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    box.innerHTML = list.length
      ? "<ul>" + list.map((x) => `<li><b>${esc(x.rating)}★</b> ${esc(x.title || "")}<br><small>${esc(x.body || "")}</small></li>`).join("") + "</ul>"
      : "<p class=\"muted\"><small>Этих отзывов в базе нет: их не собирали или они были удалены.</small></p>";
    box.hidden = false;
    btn.textContent = "скрыть отзывы";
  } catch { box.innerHTML = "<p class=\"muted\"><small>Не удалось прочитать отзывы.</small></p>"; box.hidden = false; }
  finally { btn.disabled = false; }
}

/**
 * ОТЗЫВЫ ПРО ЭТОТ ПРИЗНАК — ПО НАЖАТИЮ НА ЕГО НАЗВАНИЕ (правка владельца 2026-12-03).
 *
 * ЧТО ИМЕННО ПОКАЗЫВАЕТСЯ, СКАЗАНО НА ЭКРАНЕ, И ЭТО НЕ ВЕЖЛИВОСТЬ. Источник считает признак по
 * ВСЕМ отзывам товара с текстом (в живом замере по 433), а у нас лежат только оплаченные.
 * Связи «признак → отзыв» он не присылает вовсе. Значит показать «те самые 39» нельзя физически,
 * и единственное честное — НАШ поиск по словам в собранных отзывах, названный поиском.
 * Выдай мы его за разметку источника — числа не сошлись бы никогда, и человек решил бы,
 * что сломан счёт.
 */
async function toggleAspectTexts(btn) {
  const box = document.getElementById(btn.dataset.rv);
  if (!box) return;
  const cell = box.querySelector("td") || box;
  if (!box.hidden) { box.hidden = true; cell.innerHTML = ""; return; }
  const a = S.a; if (!a) return;
  const rows = a.aggregates?.xray?.asins || a.aggregates?.whole?.xray?.asins || [];
  const asins = [...new Set(rows.flatMap((x) => [x?.asin, x?.parentAsin]).filter(Boolean))].slice(0, 400);
  cell.innerHTML = '<p class="muted"><small>читаю…</small></p>'; box.hidden = false;
  try {
    const q = "market=US&name=" + encodeURIComponent(btn.dataset.name || "") + "&asins=" + encodeURIComponent(asins.join(","));
    const r = await fetch("/api/reviews/aspect?" + q, { headers: { "x-requested-with": "fba" } });
    const d = r.ok ? await r.json() : { reviews: [], words: [], total: 0, scanned: 0 };
    const esc = (t) => String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const head = '<p class="muted"><small>Это <b>наш поиск</b> по собранным отзывам (слова: '
      + (d.words || []).map(esc).join(", ") + '), а не разметка источника: признак он считает по всем отзывам товара, '
      + 'а у нас лежат только оплаченные — ' + (d.scanned || 0) + '. Найдено: ' + (d.total || 0) + '.</small></p>';
    cell.innerHTML = head + ((d.reviews || []).length
      ? "<ul>" + d.reviews.map((x) => `<li><b>${esc(x.rating)}★</b> ${esc(x.title || "")}<br><small>${esc(x.body || "")}</small></li>`).join("") + "</ul>"
      : '<p class="muted"><small>В собранных отзывах об этом не пишут. Признак посчитан по всем отзывам товара, а оплачена их часть — это разные выборки, и пустота здесь не значит, что проблемы нет.</small></p>');
  } catch { cell.innerHTML = '<p class="muted"><small>Не удалось прочитать отзывы.</small></p>'; }
}

async function startReviewsCollect() {
  const P = reviewsPick(); if (!P || !P.estimate.runnable) return;
  const chosen = P.cards.filter((c) => c.chosen);
  const sum = P.estimate.usd.toFixed(2);
  const budget = Math.max(P.estimate.usd * 1.2, P.estimate.usd + 0.05);
  // ПОДТВЕРЖДЕНИЕ НАЗЫВАЕТ СУММУ И ПОТОЛОК. Без него не уходит ни одного запроса — ворота SC-001.
  const ok = confirm("Собрать отзывы по " + chosen.length + " товарам (оценки " + RV.stars.join(", ") + "\u2605, до " + RV.cap + " отзывов на вариацию)?"
    + "\n\nВерхняя граница расхода: $" + sum + ". Обычно спишется меньше."
    + "\nПотолок, выше которого сбор прервётся: $" + budget.toFixed(2)
    + "\n\nВариации одного товара отдают одни и те же отзывы — платим за товар один раз.");
  if (!ok) return;
  // НАЖАТИЕ ОБЯЗАНО БЫТЬ ВИДНО СРАЗУ. Операция платная и небыстрая; экран, не изменившийся
  // после нажатия, человек читает как «не сработало» и жмёт второй раз.
  const say = (text) => { RV.busy = { text }; redrawReviewsPick(); };
  say("запускаю сбор…");
  const xr = S.a.aggregates?.xray?.asins || S.a.aggregates?.whole?.xray?.asins || [];
  try {
    const done = await runReviewsJob({
      asins: xr.map((x) => ({ asin: x.asin, parentAsin: x.parentAsin, isVariation: x.isVariation, asinRevenue: x.asinRevenue, asinSales: x.asinSales, reviews: x.reviews, rating: x.rating })),
      selected: [...RV.sel], cards: chosen.map((c) => c.representative), ratings: RV.stars, cap: RV.cap,
      market: "US", confirmed: true, budgetUsd: budget, analysisId: S.a.id, niche: S.a.niche,
    }, {
      onJoined: (j) => say(joinedNote(j)),
      onStage: (d) => say(d.text || d.stage || "идёт сбор…"),
      onReconnect: (n) => say("связь прервалась — переподключаюсь (" + n + ")… сбор продолжается на сервере"),
    });
    if (done && done.nothingToPay) { toast("Всё выбранное уже собрано и ещё свежо — платить не за что", 6000); return; }
    // ПУСТО У ВСЕХ КАРТОЧЕК — ЭТО ОТКАЗ ИСТОЧНИКА, А НЕ СБОР, И ГОВОРИТЬ НАДО ИМЕННО ТАК.
    // Живой случай 2026-12-03: «Собрано 0 отзывов · списано $0.03» читается как обычный прогон,
    // после которого просто нечего было брать. На деле Amazon не пустил источник, и повторить
    // сбор НУЖНО — поэтому здесь сказано и это тоже.
    if (done && done.nothingReturned) {
      // ПРИЧИНУ НАЗЫВАЕТ СЕРВЕР ПО ЖУРНАЛУ ИСТОЧНИКА, а не браузер по догадке: раньше здесь
      // стояло «обычно это защита Amazon», и человек не знал, сколько карточек закрыто и стоит
      // ли жать ещё раз. 2026-12-07 он нажал дважды за две минуты и заплатил за оба отказа.
      toast((done.failReason || "Источник не вернул ни одного отзыва ни по одной карточке.")
        + " За отзывы не списано, ушла только плата за запуск"
        + (done.actualUsd !== null && done.actualUsd !== undefined ? " ($" + Number(done.actualUsd).toFixed(2) + ")" : "")
        + ". Прогон записан как несостоявшийся, карточки собранными НЕ считаются.", 16000);
      renderAll(); return;
    }
    toast("Собрано " + done.collected + " отзывов" + (done.actualUsd !== null && done.actualUsd !== undefined ? " \u00b7 списано $" + Number(done.actualUsd).toFixed(2) + " при оценке $" + sum : ""), 9000);
    renderAll();
    await loadReviewsData(true);                    // собранное обязано появиться на экране сразу
  } catch (err) { toast("Сбор отзывов не удался: " + err.message, 8000); }
  finally { RV.busy = null; redrawReviewsPick(); }
}
function configAction(b) {
  const act = b.dataset.action;
  if (act === "config-schema") return startConfigSchema(); if (act === "config-edit") return openSchemaDialog(); if (act === "config-extract") return startConfigExtract(); if (act === "config-fill") return fillCellsFromText();
  if (act === "config-tz") return startConfigTz(); if (act === "tz-docx") return downloadTzDocx(); if (act === "config-promo") return startConfigPromo();
  if (act === "price-apply") { const v = Number(b.dataset.price); if (!Number.isFinite(v)) return; S.a.inputs.price = Math.round(v * 100) / 100; markDirty(); renderAll(); return toast(`Цена ${S.a.inputs.price.toFixed(2)} $ подставлена в экономику — Gate 1/2, ROI, бюджет и деньги по месяцам пересчитаны`, 6000); }
  const T = S.a.config?.tz; if (!T) return;
  if (act === "tz-add") T.rows.push({ section: "конструкция", param: "", requirement: "", rationale: "", priority: "should", source: "вручную", unverified: false });
  if (act === "tz-del") T.rows.splice(Number(b.dataset.i), 1);
  if (act === "tz-addq") (T.openQuestions ||= []).push("");
  T.editedAt = new Date().toISOString(); markDirty(); renderConfig(["tz"]);
}
async function startConfigSchema(resumeJobId = null) {
  if (S.cfgBusy) return; if (!S.a.aggregates?.xray?.asins?.length) return toast("Загрузите Xray — этап 2 работает по его ASIN");
  if (!S.a.results) renderAll();
  const th = cfgTh(); const top = topForSchema(configScope(S.a, th), th);
  if (top.length < 3) return toast("В области меньше трёх ASIN — проверьте Xray и исключённые бренды");
  S.cfgBusy = { type: "schema", text: resumeJobId ? "продолжаю задачу после перезагрузки…" : "запуск…" }; setStage(2); R().update(dash, S.a, renderOpts(), ["config", "tz"]); cfgStatus("#config-status", S.cfgBusy.text);
  const onStage = (d) => { if (d.stage === "partial") return mergeListings(d.listings); S.cfgBusy.text = d.text || d.stage; cfgStatus("#config-status", S.cfgBusy.text); };
  try {
    const chosen = modelAi();
    clearJoined(); const done = await runConfigJob(S.a, "config_schema", "/api/config/schema", { niche: S.a.niche, coreKeyword: S.a.coreKeyword, asins: top, listings: freshListings(S.a.aggregates.listings, top.map((i) => i.asin), th), prevSchema: S.a.config?.schema || null, options: chosen ? { model: chosen } : {} },
      { resumeJobId, onJoined: (j) => showJoined("#config-status", j), onStage, onReconnect: (n) => cfgStatus("#config-status", `связь прервалась — переподключаюсь (${n})… задача продолжается на сервере`) });
    mergeListings(done.listings); ensureConfig().schema = done.schema; markDirty(); renderAll(); await persistJobResult("Схема полей");
    toast(`Схема полей: ${done.schema.fields.length} полей по ${done.schema.basedOn} листингам${Object.keys(done.listings || {}).length ? ` · загружено страниц: ${Object.keys(done.listings).length}` : ""} — проверьте и поправьте перед извлечением`, 7000);
    document.getElementById("sec-config")?.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (e) { console.error(e); if (S.aggDirty) { markDirty(); autosave(); } toast("Схема полей: " + e.message, 8000); }
  finally { S.cfgBusy = null; R().update(dash, S.a, renderOpts(), ["config", "tz"]); }
}
async function startConfigExtract(resumeJobId = null) {
  if (S.cfgBusy) return; const C = S.a.config; if (!C?.schema?.fields?.length) return toast("Сначала предложите и утвердите схему полей (шаг 1)");
  if (!S.a.results) renderAll();
  const th = cfgTh(); const scope = configScope(S.a, th); if (!scope.asins.length) return toast("Нет ASIN для извлечения");
  const cached = freshListings(S.a.aggregates.listings, scope.asins, th); const missing = scope.asins.length - Object.keys(cached).length;
  if (!resumeJobId && missing > 0 && !confirm(`Будет загружено ${missing} страниц листингов — это платно (${Object.keys(cached).length} уже в кэше, за них платить не придётся) — и выполнено извлечение по ${scope.asins.length} листингам${scope.capped ? ` (предел ${scope.asins.length} из ${scope.total} — см. «Пороги»)` : ""}. Продолжить?`)) return;
  S.cfgBusy = { type: "extract", text: resumeJobId ? "продолжаю задачу после перезагрузки…" : "запуск…" }; setStage(2); R().update(dash, S.a, renderOpts(), ["config", "tz"]); cfgStatus("#config-status", S.cfgBusy.text);
  const onStage = (d) => { if (d.stage === "partial") return mergeListings(d.listings); S.cfgBusy.text = d.text || d.stage; cfgStatus("#config-status", S.cfgBusy.text); };
  try {
    const chosen = modelAi();
    clearJoined(); const done = await runConfigJob(S.a, "config_extract", "/api/config/extract", { niche: S.a.niche, schema: C.schema, asins: scope.items, listings: cached, prevTable: C.table || null, batchSize: th.config.batchSize, options: chosen ? { model: chosen } : {} },
      { resumeJobId, onJoined: (j) => showJoined("#config-status", j), onStage, onReconnect: (n) => cfgStatus("#config-status", `связь прервалась — переподключаюсь (${n})… задача продолжается на сервере`) });
    mergeListings(done.listings); C.table = done.table; markDirty(); renderAll(); await persistJobResult("Извлечение характеристик");
    const cov = Object.values(done.table.coverage || {}); const avg = cov.length ? cov.reduce((x, v) => x + v, 0) / cov.length : 0;
    toast(`Извлечено: ${Object.keys(done.table.rows).length} листингов, среднее покрытие ${Math.round(avg * 100)} %${done.table.failed?.length ? `, не загружено ${done.table.failed.length}` : ""}${Object.keys(done.listings || {}).length ? ` · загружено страниц: ${Object.keys(done.listings).length}` : ""}`, 8000);
    document.getElementById("sec-config")?.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (e) { console.error(e); if (S.aggDirty) { markDirty(); autosave(); } toast("Извлечение: " + e.message, 8000); }
  finally { S.cfgBusy = null; R().update(dash, S.a, renderOpts(), ["config", "tz"]); }
}
/** Дозаполнить пустые клетки прямо из текста листингов: без AI, без загрузки страниц, мгновенно. */
function fillCellsFromText() {
  const C = S.a.config; if (!C?.table) return toast("Сначала извлеките характеристики (шаг 2)");
  const { filled } = fillFromText({ schema: C.schema, rows: C.table.rows, listings: S.a.aggregates.listings || {} });
  if (!filled) return toast("Пустых клеток, которые видно прямо в тексте листинга, не нашлось");
  C.table.coverage = coverage(C.table, C.schema);
  markDirty(); renderAll();
  toast(`Дозаполнено ${filled} клеток из тайтлов, буллетов и характеристик — без AI и без загрузки страниц (пометка «·»)`, 7000);
}

/** Промо без данных (spec 014): страницы загружены до появления разбора промо — у записи нет поля promo. */
const PROMO_VERSION = 2; // см. server/promo-parse.js
function promoMissingAsins() { const L = S.a.aggregates?.listings || {}; const rows = S.a.config?.table?.rows || {}; return Object.keys(rows).filter((a) => L[a] && !L[a].error && (!L[a].promo || (L[a].promo.v ?? 1) < PROMO_VERSION)); }
async function startConfigPromo(resumeJobId = null) {
  if (S.cfgBusy) return; if (!S.a.config?.table) return toast("Сначала извлеките характеристики (шаг 2)");
  const asins = promoMissingAsins(); if (!asins.length && !resumeJobId) return toast("Промо уже есть у всех загруженных листингов");
  if (!resumeJobId && !confirm(`Страницы ${asins.length} листингов будут загружены заново ради промо (купоны, дилы, List Price, Subscribe & Save) — это платно, ${asins.length} страниц. Таблица характеристик и ручные правки не меняются, AI не вызывается. Продолжить?`)) return;
  S.cfgBusy = { type: "promo", text: resumeJobId ? "продолжаю задачу после перезагрузки…" : "запуск…" }; setStage(2); R().update(dash, S.a, renderOpts(), ["config", "tz"]); cfgStatus("#config-status", S.cfgBusy.text);
  const onStage = (d) => { if (d.stage === "partial") return mergeListings(d.listings); S.cfgBusy.text = d.text || d.stage; cfgStatus("#config-status", S.cfgBusy.text); };
  try {
    clearJoined(); const done = await runConfigJob(S.a, "config_promo", "/api/config/promo", { niche: S.a.niche, asins }, { resumeJobId, onJoined: (j) => showJoined("#config-status", j), onStage, onReconnect: (n) => cfgStatus("#config-status", `связь прервалась — переподключаюсь (${n})… задача продолжается на сервере`) });
    mergeListings(done.listings); markDirty(); renderAll(); await persistJobResult("Промо листингов");
    toast(`Промо обновлены: ${Object.keys(done.listings || {}).length} страниц, с промо ${done.withPromo ?? 0}${done.failed?.length ? `, не загрузилось ${done.failed.length}` : ""}`, 8000);
  } catch (e) { console.error(e); if (S.aggDirty) { markDirty(); autosave(); } toast("Промо: " + e.message, 8000); }
  finally { S.cfgBusy = null; R().update(dash, S.a, renderOpts(), ["config", "tz"]); }
}
/** Подробный патентный ландшафт одним файлом (дашборд показывает то же самое кратко). */
async function downloadPatentsDocx() {
  const scan = S.a.patents; if (!scan) return toast("Сначала запустите патентный скан");
  try {
    const r = await fetch("/api/patents/docx", { method: "POST", credentials: "same-origin", headers: JSON_H,
      body: JSON.stringify({ scan, meta: { niche: S.a.niche, coreKeyword: S.a.coreKeyword, date: new Date().toISOString().slice(0, 10) } }) });
    if (r.status === 401) return goLogin(); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).message || "HTTP " + r.status);
    const name = /filename="([^"]+)"/.exec(r.headers.get("content-disposition") || "")?.[1] || "patents.docx";
    // ТОТ ЖЕ путь скачивания, что и у ТЗ: собственная копия не добавляла ссылку в документ и гасила её тут же.
    download(name, await r.blob());
    toast("Патентный ландшафт скачан: " + name, 6000);
  } catch (e) { console.error(e); toast("Не удалось скачать ландшафт: " + e.message, 7000); }
}
async function startConfigTz(resumeJobId = null) {
  if (S.tzBusy) return; const C = S.a.config; if (!C?.table) return toast("Сначала извлеките характеристики (шаг 2)");
  if (!S.a.results) renderAll();
  S.tzBusy = { text: resumeJobId ? "продолжаю задачу после перезагрузки…" : "запуск…" }; setStage(2); R().update(dash, S.a, renderOpts(), ["tz"]); cfgStatus("#tz-status", S.tzBusy.text);
  try {
    const chosen = modelAi();
    clearJoined(); const done = await runConfigJob(S.a, "config_tz", "/api/config/tz", { niche: S.a.niche, coreKeyword: S.a.coreKeyword, payload: buildTzPayload(S.a, tzContext()), options: chosen ? { model: chosen } : {} },
      { resumeJobId, onJoined: (j) => showJoined("#config-status", j), onStage: (d) => cfgStatus("#tz-status", d.text || d.stage), onReconnect: (n) => cfgStatus("#tz-status", `связь прервалась — переподключаюсь (${n})…`) });
    C.tz = done.tz; markDirty(); R().update(dash, S.a, renderOpts(), ["tz"]); await persistJobResult("ТЗ");
    const unv = done.tz.rows.filter((r) => r.unverified).length;
    toast(`ТЗ: ${done.tz.rows.length} требований${unv ? `, проверьте числа в ${unv} строках` : ""}`, 7000);
    document.getElementById("sec-tz")?.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (e) { console.error(e); toast("ТЗ: " + e.message, 8000); }
  finally { S.tzBusy = null; R().update(dash, S.a, renderOpts(), ["tz"]); }
}
async function downloadTzDocx() {
  const T = S.a.config?.tz; if (!T) return toast("Сначала составьте ТЗ");
  try {
    const r = await fetch("/api/tz/docx", { method: "POST", headers: JSON_H, body: JSON.stringify({ tz: T, meta: { niche: S.a.niche, coreKeyword: S.a.coreKeyword, listingsAnalyzed: S.a.results?.config?.whole?.asins ?? null } }) });
    if (r.status === 401) return goLogin(); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).message || "HTTP " + r.status);
    const name = /filename="([^"]+)"/.exec(r.headers.get("content-disposition") || "")?.[1] || "TZ.docx"; download(name, await r.blob()); toast("DOCX скачан: " + name);
  } catch (e) { toast("DOCX: " + e.message, 7000); }
}
// правка клеток таблицы характеристик: клик → select/input → setCell (source: manual)
dash.addEventListener("click", (e) => {
  const td = e.target.closest("td[data-cell]"); if (!td || td.querySelector("select, input")) return;
  const [asin, fid] = td.dataset.cell.split("|"); const C = S.a.config; const f = C?.schema?.fields.find((x) => x.id === fid); if (!f || !C.table) return;
  const cur = C.table.rows[asin]?.values?.[fid]?.value ?? null;
  td.innerHTML = f.type === "choice" ? `<select>${["", ...f.options].map((o) => `<option value="${esc(o)}" ${(o || null) === cur ? "selected" : ""}>${o ? esc(o) : "нет данных"}</option>`).join("")}</select>` : `<input type="${f.type === "number" ? "number" : "text"}" step="any" value="${cur === null ? "" : esc(String(cur))}" placeholder="нет данных" style="width:${f.type === "number" ? "6rem" : "10rem"}">`;
  const el = td.firstElementChild; el.focus(); let done = false;
  const commit = () => { if (done) return; done = true; C.table = setCell(C.table, C.schema, asin, fid, el.value === "" ? null : el.value); markDirty(); renderConfig(); };
  el.addEventListener("change", commit); el.addEventListener("keydown", (ev) => { if (ev.key === "Enter") commit(); if (ev.key === "Escape") { done = true; renderConfig(["config"]); } }); el.addEventListener("blur", () => setTimeout(() => { if (el.isConnected) commit(); }, 150));
});
// правка ТЗ прямо в таблице
const tzText = (el) => { const c = el.cloneNode(true); c.querySelectorAll(".chip, button").forEach((x) => x.remove()); return c.textContent.replace(/\s+/g, " ").trim(); };
function tzEdit(el) {
  const T = S.a.config?.tz; if (!T) return; T.editedAt = new Date().toISOString();
  if (el.hasAttribute("data-tz-summary")) T.summary = tzText(el);
  else if (el.hasAttribute("data-tz-q")) T.openQuestions[Number(el.dataset.tzQ)] = tzText(el);
  else { const [i, k] = el.dataset.tz.split("|"); const r = T.rows[Number(i)]; if (!r) return; r[k] = el.tagName === "SELECT" ? el.value : tzText(el); if (k === "rationale" || k === "requirement") r.unverified = false; }
  markDirty(); autosave();
}
dash.addEventListener("input", (e) => { const el = e.target.closest("[data-tz], [data-tz-summary], [data-tz-q]"); if (el && el.tagName !== "SELECT") tzEdit(el); });
dash.addEventListener("change", (e) => { const el = e.target.closest("select[data-tz]"); if (el) { tzEdit(el); R().update(dash, S.a, renderOpts(), ["tz"]); } });
// цена вашей конфигурации (spec 013): выбор значений полей хранится с анализом
dash.addEventListener("change", (e) => {
  const el = e.target.closest("select[data-price-field]"); const C = S.a.config; if (!el || !C?.schema) return;
  const f = C.schema.fields.find((x) => x.id === el.dataset.priceField); if (!f) return;
  const asNum = f.type === "number" && !/[–—-]/.test(el.value.trim().slice(1)); // «6–15» — интервал, его оставляем строкой
  C.priceChoice = { ...(C.priceChoice || {}) }; C.priceChoice[f.id] = el.value === "" ? null : asNum ? Number(el.value) : el.value;
  markDirty(); renderConfig(["config"]);
});
dash.addEventListener("focusout", (e) => { const el = e.target.closest("[data-tz], [data-tz-summary], [data-tz-q]"); if (el && el.tagName !== "SELECT" && S.a.config?.tz) R().update(dash, S.a, renderOpts(), ["tz"]); });
// диалог схемы полей
const slugId = (name) => String(name).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "f" + Date.now().toString(36);
const schemaRow = (f, i, unl = []) => `<tr data-fi="${i}"><td><input data-sf="name" value="${esc(f?.name || "")}" placeholder="Название поля"></td><td><select data-sf="type">${["choice", "number", "text"].map((t) => `<option value="${t}" ${(f?.type || "text") === t ? "selected" : ""}>${{ choice: "выбор", number: "число", text: "текст" }[t]}</option>`).join("")}</select></td><td><input data-sf="unit" value="${esc(f?.unit || "")}" style="width:5rem" placeholder="шт, см"></td><td><textarea data-sf="options" rows="2" placeholder="значения через запятую (для типа «выбор»)">${esc((f?.options || []).join(", "))}</textarea>${unl.length ? `<div class="muted" style="font-size:.75rem;margin-top:.2rem">Вне списка в таблице: ${unl.slice(0, 8).map((u) => `<button type="button" class="chip" data-sf-add="${esc(u.value)}" title="Добавить в список">${esc(u.value)} · ${u.count}</button>`).join(" ")}</div>` : ""}</td><td><button type="button" data-sf-del title="Удалить поле">×</button></td></tr>`;
function openSchemaDialog() {
  const C = S.a.config; if (!C?.schema) return;
  const unl = unlistedValues(C.schema, C.table); $("#schema-rows").innerHTML = C.schema.fields.map((f, i) => schemaRow(f, i, unl[f.id] || [])).join("");
  $("#schema-note").textContent = C.table ? "Таблица уже извлечена: переименованное значение перенесётся в клетки, удалённое станет «нет данных», новое поле заполнится при повторном извлечении." : "После правки запустите извлечение (шаг 2). Значения поля «выбор» — только из этого списка; синонимы объединяйте здесь.";
  $("#schema-dlg").showModal();
}
$("#schema-add").addEventListener("click", () => $("#schema-rows").insertAdjacentHTML("beforeend", schemaRow(null, "new")));
$("#schema-rows").addEventListener("click", (e) => { const b = e.target.closest("[data-sf-del]"); if (b) return b.closest("tr").remove();
  const add = e.target.closest("[data-sf-add]"); if (add) { const ta = add.closest("tr").querySelector('[data-sf="options"]'); const cur = ta.value.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean); if (!cur.includes(add.dataset.sfAdd)) ta.value = [...cur, add.dataset.sfAdd].join(", "); add.remove(); } });
$("#schema-close").addEventListener("click", () => $("#schema-dlg").close());
$("#schema-save").addEventListener("click", () => {
  const C = S.a.config; if (!C?.schema) return; const oldFields = C.schema.fields; let table = C.table;
  const fields = $$("#schema-rows tr").map((tr) => { const g = (k) => tr.querySelector(`[data-sf="${k}"]`).value; const old = tr.dataset.fi === "new" ? null : oldFields[Number(tr.dataset.fi)];
    return { id: old?.id || slugId(g("name")), name: g("name").trim(), type: g("type"), unit: g("unit").trim() || null, options: g("options").split(/[,;\n]/).map((x) => x.trim()).filter(Boolean), hint: old?.hint || "", _old: old }; }).filter((f) => f.name);
  if (!fields.length) return toast("Нужно хотя бы одно поле");
  if (table) for (const f of fields) { // переименование / удаление значений — согласованно с таблицей
    const old = f._old; if (!old || old.type !== "choice" || f.type !== "choice") continue;
    const removed = old.options.filter((o) => !f.options.includes(o)), added = f.options.filter((o) => !old.options.includes(o));
    removed.forEach((from, k) => { table = renameOption({ fields: [old] }, table, f.id, from, added.length === removed.length ? added[k] : "").table; });
  }
  for (const f of fields) delete f._old;
  C.schema = sanitizeSchema({ ...C.schema, fields, editedAt: new Date().toISOString() }); if (table) C.table = table;
  $("#schema-dlg").close(); markDirty(); renderAll(); toast(`Схема сохранена: ${C.schema.fields.length} полей`);
});

/** После загрузки анализа — продолжить незавершённые задачи (страница перезагружалась во время AI). */
function resumePendingJobs() {
  const hourAgo = Date.now() - 60 * 60 * 1000;
  const a = pendingJob.get(S.a.id, "analyze"); if (a?.jobId && a.startedAt > hourAgo) startAi(a.jobId); else if (a) pendingJob.clear(S.a.id, "analyze");
  const p = pendingJob.get(S.a.id, "patents"); if (p?.jobId && p.startedAt > hourAgo) startPatentScan(p.jobId); else if (p) pendingJob.clear(S.a.id, "patents");
  for (const [type, fn] of [["config_schema", startConfigSchema], ["config_extract", startConfigExtract], ["config_promo", startConfigPromo], ["config_tz", startConfigTz]]) { const j = pendingJob.get(S.a.id, type); if (j?.jobId && j.startedAt > hourAgo) fn(j.jobId); else if (j) pendingJob.clear(S.a.id, type); }
}

// ---------- save / export / new ----------
$("#btn-save").addEventListener("click", async () => {
  if (!hasContent()) return toast("Нечего сохранять");
  recompute(); markDirty();
  if (await saveNow()) toast("Сохранено в общую историю");
});
$("#btn-json").addEventListener("click", () => { recompute(); exportAnalysisJson(S.a); });
$("#btn-html").addEventListener("click", async () => { recompute(); try { await exportStandaloneHtml(S.a); toast("HTML-дашборд скачан"); } catch (e) { toast("Ошибка экспорта: " + e.message); } });
/** Перед уходом с текущего анализа: дописать изменения; если не вышло — спросить. */
async function leaveCurrent(question) {
  if (!hasContent()) return true;
  if (await saveNow()) return true;
  return confirm(question);
}
$("#btn-new").addEventListener("click", async () => { if (!(await leaveCurrent("Текущий анализ не сохранён. Начать новый и потерять несохранённые изменения?"))) return; loadAnalysis(newAnalysis(), null); });

/** meta — сведения сервера ({version, createdBy, updatedBy, …}) или null для нового, ещё не сохранённого анализа. */
function loadAnalysis(doc, meta = null) {
  R().destroy(dash); S.a = migrate(doc); S.meta = meta; S.baseVersion = meta?.version ?? null; S.aggDirty = false; S.conflict = null; S.dirty = false;
  if (S.a.aggregates?.cerebro) reannotateCerebro();
  if (S.a.thresholds && Object.keys(S.a.thresholds).length) renderThresholds();
  renderAll(); showTab("analysis");
  // Подпись — после пересчёта: открытие анализа само по себе ничего не сохраняет и не меняет «кто изменил».
  S.sig = meta ? coreSignature(splitDoc(S.a).core) : ""; S.dirty = false;
  if (meta) rememberLast(S.a.id);
  setSaveState(meta ? "saved" : ""); renderDocMeta();
  resumePendingJobs();
}
async function importDoc(obj) {
  if (obj.type === "fba-launch-evaluator/analysis") {
    const d = migrate(obj.analysis); const r = await history.importOne(d);
    toast(r.imported ? `Импортирован анализ «${d.niche}» — вы его автор` : `«${d.niche}» уже есть в общей истории — открыта версия из истории`, 5000);
    const g = await history.get(d.id); loadAnalysis(g.doc, g.meta);
  } else if (obj.type === "fba-launch-evaluator/history") {
    const docs = (obj.analyses || []).map(migrate);
    const r = await history.importMany(docs, (i, n) => toast(`Импорт: ${i} из ${n}…`, 60000));
    toast(`Импорт: +${r.added} новых, ${r.skipped} уже были${r.failed ? `, ${r.failed} не удалось` : ""}`, 6000); updateHistCount(); renderHistory();
  } else throw new Error("Неизвестный формат файла");
}

// ---------- history tab ----------
async function updateHistCount() { try { const n = await history.count(); $("#hist-count").textContent = n ? `(${n})` : ""; } catch {} }
async function renderHistory() {
  const box = $("#histlist");
  let data;
  try { data = await history.list({ mine: $("#hist-mine").value === "1", q: $("#hist-search").value.trim() }); }
  catch (e) { box.innerHTML = `<div class="empty">Не удалось загрузить историю: ${esc(e.message)}</div>`; return; }
  const V = R().VLABEL; const t = (d) => new Date(d).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" });
  box.innerHTML = data.items.map((h) => {
    const canDelete = h.createdBy.id === S.user.id || S.user.role === "admin";
    const who = h.updatedBy.id === h.createdBy.id ? `автор: <b>${esc(h.createdBy.name)}</b>` : `автор: <b>${esc(h.createdBy.name)}</b> · изменил: <b>${esc(h.updatedBy.name)}</b>`;
    return `<div class="histrow">${h.thumbUrl ? `<img class="histthumb" src="${esc(h.thumbUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<div class="histthumb empty" aria-hidden="true"></div>'}<div><div class="t">${esc(h.niche || "Без названия")} ${h.verdict && V[h.verdict] ? `<span class="status vchip ${h.verdict}">${V[h.verdict]}</span>` : ""}${h.aiDone ? ' <span class="chip">AI</span>' : ""}${h.patentsDone ? ' <span class="chip">патенты</span>' : ""}${h.shares ? ` <span class="chip ok" title="Активных публичных ссылок: ${h.shares}">ссылка</span>` : ""}${h.versions ? ` <span class="chip" title="Прежних состояний в истории версий: ${h.versions}">версий: ${h.versions}</span>` : ""}${h.id === S.a.id ? ' <span class="chip">открыт</span>' : ""}</div>
    <div class="m who">${who} · ${esc(t(h.updatedAt))}</div>
    <div class="m">ключ: ${esc(h.coreKeyword || "—")} · Критерий 1: ${h.c1 ?? "—"}/8 · scorecard ${h.score != null ? Math.round(h.score) + " %" : "—"} · ${h.sources.join(", ") || "без файлов"}</div></div>
    <div class="b"><button data-open="${h.id}" class="primary">Открыть</button><button data-share="${h.id}" data-niche="${esc(h.niche || "")}">🔗 Поделиться</button><button data-json="${h.id}">JSON</button><button data-versions="${h.id}" data-niche="${esc(h.niche || "")}" title="Прежние состояния анализа — можно вернуть любое"${h.versions ? "" : " disabled"}>🕘 Версии</button>${canDelete ? `<button data-del="${h.id}" class="danger">Удалить</button>` : ""}</div></div>`;
  }).join("") || `<div class="empty">${$("#hist-search").value || $("#hist-mine").value === "1" ? "Ничего не найдено." : "История пуста. Анализы сохраняются сюда автоматически и видны всей команде."}</div>`;
  // Не открылась картинка — ставим на её место пустую рамку: inline onerror запрещён нашей CSP.
  for (const img of box.querySelectorAll("img.histthumb")) img.addEventListener("error", () => { const d = document.createElement("div"); d.className = "histthumb empty"; img.replaceWith(d); }, { once: true });
  if (data.total > data.items.length) box.insertAdjacentHTML("beforeend", `<div class="muted" style="padding:.5rem">Показаны последние ${data.items.length} из ${data.total} — уточните поиск.</div>`);
}
$("#histlist").addEventListener("click", async (e) => {
  const b = e.target.closest("button"); if (!b) return;
  try {
    if (b.dataset.versions) return openVersions(b.dataset.versions, b.dataset.niche);
    if (b.dataset.open) {
      if (b.dataset.open === S.a.id) return showTab("analysis");
      if (!(await leaveCurrent("Текущий анализ не сохранён. Открыть другой и потерять несохранённые изменения?"))) return;
      const g = await history.get(b.dataset.open); loadAnalysis(g.doc, g.meta);
    } else if (b.dataset.share) { openShareDialog(b.dataset.share, b.dataset.niche); }
    else if (b.dataset.json) { exportAnalysisJson((await history.get(b.dataset.json)).doc); }
    else if (b.dataset.del) {
      if (!confirm("Удалить анализ из общей истории? Он пропадёт у всей команды, публичные ссылки на него перестанут работать.")) return;
      await history.delete(b.dataset.del);
      if (S.a.id === b.dataset.del) { rememberLast(null); loadAnalysis(newAnalysis(), null); showTab("history"); }
      renderHistory(); updateHistCount();
    }
  } catch (err) { toast(err.message, 7000); }
});
// Переход из строки статистики в сам анализ — тем же путём, что из истории (spec 018, FR-022).
$("#stats-body").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-open]"); if (!b) return;
  try {
    if (b.dataset.open === S.a.id) return showTab("analysis");
    if (!(await leaveCurrent("Текущий анализ не сохранён. Открыть другой и потерять несохранённые изменения?"))) return;
    const g = await history.get(b.dataset.open); loadAnalysis(g.doc, g.meta);
  } catch (err) { toast(err.message, 7000); }
});
$("#hist-mine").addEventListener("change", renderHistory);
$("#hist-search").addEventListener("input", debounce(renderHistory, 300));
$("#hist-export")?.addEventListener("click", async () => { try { const all = await history.getAllFull((i, n) => toast(`Готовлю экспорт: ${i} из ${n}…`, 60000)); exportHistoryJson(all); toast(`Экспортировано анализов: ${all.length}`); } catch (e) { toast("Экспорт: " + e.message, 7000); } });
$("#hist-import")?.addEventListener("click", () => $("#hist-import-file").click());
$("#hist-import-file")?.addEventListener("change", async (e) => { const f = e.target.files[0]; if (!f) return; try { await importDoc(JSON.parse(await f.text())); } catch (err) { toast("Импорт: " + err.message, 6000); } e.target.value = ""; });

// ---------- settings tab ----------
// Подписи к моделям живут НА СЕРВЕРЕ и приходят закрытым ответом GET /api/models (spec 031, D2):
// названия моделей и провайдеров не должны лежать в файлах, которые сервер отдаёт всем.
function renderSettings() {
  renderModels();
  $("#set-login-state").textContent = S.user ? `Вы вошли как ${S.user.name} (логин ${S.user.login}, ${S.user.role === "admin" ? "администратор" : "пользователь"}).` : "";
  $("#pw-user").value = S.user?.login || "";
  api("GET", "/api/auth/me").then((me) => { const has = me.user.hasPassword !== false; $("#pw-form").classList.toggle("hidden", !has); if (!has) $("#set-login-state").textContent += " Вы входите через Google — пароля у учётной записи нет; при необходимости его задаст администратор."; }).catch(() => {});
  $("#set-users").classList.toggle("hidden", S.user?.role !== "admin");
  if (S.user?.role === "admin") { renderUsers(); renderSessionPolicy(); }
}

/** Блок выбора модели. Для не-администратора он не прячется стилем, а ОТСУТСТВУЕТ в разметке (spec 031, D2):
 *  скрытое стилем всё равно приезжает в браузер и видно в сохранённой странице. Сохранённый ранее выбор при этом
 *  не стирается и продолжает действовать — его хранит учётная запись, а не этот блок (И-14, И-15). */
async function renderModels() {
  const box = $("#set-models"); if (!box) return;
  if (S.user?.role !== "admin") { box.innerHTML = ""; S.models = []; return; }
  let d; try { d = await api("GET", "/api/models"); } catch { box.innerHTML = '<p class="muted">Список моделей недоступен — сервер не отвечает.</p>'; return; }
  S.models = Array.isArray(d.models) ? d.models : []; S.provider = d.provider;
  const opt = (cur) => S.models.map((m) => `<option value="${esc(m)}" ${m === cur ? "selected" : ""}>${esc(m)} — ${esc(d.notes?.[m] || "")}</option>`).join("") || '<option value="">(список моделей недоступен)</option>';
  box.innerHTML = `<h3>Модели AI <span class="chip">только администратор</span></h3>
    <p class="muted">Провайдер: <b>${esc(d.provider || "—")}</b>. Список моделей задаётся на сервере. Выбор хранится в вашей учётной записи.</p>
    <div class="grid2">
      <div class="field"><label for="set-model-ai">Модель для AI-вердикта</label><select id="set-model-ai">${opt(modelAi())}</select><small class="muted">вердикт, обоснование и рекомендации</small></div>
      <div class="field"><label for="set-model-patents">Модель для патентного скана</label><select id="set-model-patents">${opt(modelPatents())}</select><small class="muted">чтение патентных claims</small></div>
    </div>
    <div class="notice info" style="margin-top:.4rem">AI-вердикт: ${esc(modelAi() || "—")} · патентный скан: ${esc(modelPatents() || "—")}. ${esc(d.freeHint || "")}</div>`;
}
$("#set-logout").addEventListener("click", logout);
$("#pw-form").addEventListener("submit", async (e) => {
  e.preventDefault(); const msg = $("#pw-msg"); msg.textContent = "";
  try { await api("POST", "/api/auth/password", { current: $("#pw-current").value, next: $("#pw-next").value }); e.target.reset(); $("#pw-user").value = S.user.login; msg.textContent = "Пароль изменён, остальные сеансы закрыты."; toast("Пароль изменён"); }
  catch (err) { msg.textContent = err.message; }
});

// ---------- пользователи (только администратор) ----------
function genPassword(n = 14) {
  const abc = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // без похожих символов l/1/I/O/0
  const buf = new Uint32Array(n); crypto.getRandomValues(buf);
  return Array.from(buf, (x) => abc[x % abc.length]).join("");
}
async function copyText(t) { try { await navigator.clipboard.writeText(t); toast("Скопировано"); } catch { window.prompt("Скопируйте вручную:", t); } }
// ---------- правила сеансов (admin, spec 008) ----------
const IDLE_LABEL = (m) => (m === 0 ? "выключено — сеанс не завершается сам" : m < 60 ? `${m} минут` : m === 60 ? "1 час" : m < 1440 ? `${m / 60} часа(ов)` : "24 часа");
const MAXD_LABEL = (d) => (d === 0 ? "без ограничения — 30 дней, продлевается активностью" : d === 1 ? "1 день" : `${d} дней`);
async function renderSessionPolicy() {
  try {
    const info = await api("GET", "/api/admin/session-policy"); const fill = (id, opts, cur, label) => { $(id).innerHTML = opts.map((v) => `<option value="${v}" ${v === cur ? "selected" : ""}>${esc(label(v))}</option>`).join(""); };
    fill("#sp-idle", info.options.idleMinutes, info.policy.idleMinutes, IDLE_LABEL); fill("#sp-max", info.options.maxDays, info.policy.maxDays, MAXD_LABEL);
    $("#sp-msg").textContent = info.updatedAt ? `Изменено: ${new Date(info.updatedAt).toLocaleString("ru-RU", { dateStyle: "medium", timeStyle: "short" })}${info.updatedBy ? " · " + info.updatedBy : ""}` : "Правила не задавались — действует поведение по умолчанию.";
  } catch (e) { $("#sp-msg").textContent = "Не удалось загрузить правила: " + e.message; }
}
async function saveSessionPolicy() {
  try { const info = await api("PUT", "/api/admin/session-policy", { idleMinutes: Number($("#sp-idle").value), maxDays: Number($("#sp-max").value) }); S.sessionPolicy = info.policy; S.idleWatch?.check();
    toast(info.policy.idleMinutes ? `Правила сохранены: выход после ${IDLE_LABEL(info.policy.idleMinutes)} бездействия — действует для всех сразу` : "Правила сохранены"); renderSessionPolicy();
  } catch (e) { toast("Не удалось сохранить правила: " + e.message, 6000); renderSessionPolicy(); }
}
$("#sp-idle").addEventListener("change", saveSessionPolicy); $("#sp-max").addEventListener("change", saveSessionPolicy);

async function renderUsers() {
  if (!$("#un-pass").value) $("#un-pass").value = genPassword();
  let list = [];
  try { list = await api("GET", "/api/users"); } catch (e) { $("#users-list").innerHTML = `<tr><td colspan="9" class="muted">Не удалось загрузить: ${esc(e.message)}</td></tr>`; return; }
  const fmt = (d) => (d ? new Date(d).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" }) : "—");
  $("#users-list").innerHTML = list.map((u) => {
    const self = u.id === S.user.id; const lockedNow = u.lockedUntil && new Date(u.lockedUntil) > new Date();
    const status = !u.active ? '<span class="chip na">отключён</span>' : lockedNow ? '<span class="chip warn">заблокирован до ' + esc(fmt(u.lockedUntil)) + "</span>" : u.mustChangePassword ? '<span class="chip">временный пароль</span>' : '<span class="chip ok">активен</span>';
    const method = u.hasPassword && u.email ? "Google и пароль" : u.email ? (u.googleLinked ? "Google" : "Google · ещё не входил") : "пароль";
    return `<tr class="${u.active ? "" : "off"}"><td>${esc(u.name)}${self ? ' <span class="muted">(вы)</span>' : ""}</td><td>${u.email ? esc(u.email) + "<br>" : ""}<small class="muted">логин: <code>${esc(u.login)}</code></small></td><td>${esc(method)}</td><td>${u.role === "admin" ? "администратор" : "пользователь"}</td><td>${status}</td><td>${esc(fmt(u.lastLoginAt))}</td><td>${u.analyses ?? 0}</td><td>${u.role === "admin" ? '<span class="chip" title="Администратору раздел открыт всегда">по роли</span>' : u.statsAccess ? '<span class="chip ok">открыт</span>' : '<span class="chip na">закрыт</span>'}</td>
      <td>${u.role === "admin" ? '<span class="chip" title="Администратору раздел открыт всегда">по роли</span>' : u.ideasAccess ? '<span class="chip ok">открыт</span>' : '<span class="chip na">закрыт</span>'}</td>
      <td><div class="acts"><button data-uact="role" data-id="${u.id}" data-role="${u.role === "admin" ? "user" : "admin"}">${u.role === "admin" ? "Сделать пользователем" : "Сделать админом"}</button><button data-uact="email" data-id="${u.id}" data-email="${esc(u.email || "")}" data-name="${esc(u.name)}">Почта</button><button data-uact="reset" data-id="${u.id}" data-name="${esc(u.name)}">${u.hasPassword ? "Сбросить пароль" : "Задать пароль"}</button>${u.role === "admin" ? "" : `<button data-uact="stats" data-id="${u.id}" data-to="${u.statsAccess ? "0" : "1"}">${u.statsAccess ? "Закрыть статистику" : "Открыть статистику"}</button>`}${u.role === "admin" ? "" : `<button data-uact="ideas" data-id="${u.id}" data-to="${u.ideasAccess ? "0" : "1"}">${u.ideasAccess ? "Закрыть идеи" : "Открыть идеи"}</button>`}<button data-uact="toggle" data-id="${u.id}" data-active="${u.active ? "0" : "1"}" class="${u.active ? "danger" : ""}">${u.active ? "Отключить" : "Включить"}</button></div></td></tr>`;
  }).join("") || '<tr><td colspan="9" class="muted">Пользователей нет</td></tr>';
}
$("#users-list").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-uact]"); if (!b) return;
  try {
    if (b.dataset.uact === "role") await api("PATCH", `/api/users/${b.dataset.id}`, { role: b.dataset.role });
    // Право на раздел «Статистика» (spec 018): выдаёт и снимает только администратор, поимённо.
    if (b.dataset.uact === "stats") { await api("PATCH", `/api/users/${b.dataset.id}`, { statsAccess: b.dataset.to === "1" }); toast(b.dataset.to === "1" ? "Раздел «Статистика» открыт" : "Раздел «Статистика» закрыт"); }
    if (b.dataset.uact === "ideas") { await api("PATCH", `/api/users/${b.dataset.id}`, { ideasAccess: b.dataset.to === "1" }); toast(b.dataset.to === "1" ? "Раздел «Идеи» открыт" : "Раздел «Идеи» закрыт"); }
    if (b.dataset.uact === "email") {
      const v = window.prompt(`Почта аккаунта Google для «${b.dataset.name}» (пусто — убрать вход через Google):`, b.dataset.email); if (v === null) return;
      await api("PATCH", `/api/users/${b.dataset.id}`, { email: v.trim() }); toast(v.trim() ? "Почта сохранена — человек может входить через Google" : "Почта убрана");
    }
    if (b.dataset.uact === "toggle") { if (b.dataset.active === "0" && !confirm("Отключить пользователя? Он потеряет доступ в течение минуты, его анализы останутся.")) return; await api("PATCH", `/api/users/${b.dataset.id}`, { active: b.dataset.active === "1" }); }
    if (b.dataset.uact === "reset") {
      if (!confirm(`Сбросить пароль пользователю «${b.dataset.name}»? Его текущие сеансы будут закрыты.`)) return;
      const pw = genPassword(); await api("POST", `/api/users/${b.dataset.id}/reset-password`, { password: pw });
      window.prompt("Новый временный пароль — передайте его пользователю (при входе он задаст свой):", pw);
    }
    renderUsers();
  } catch (err) { toast(err.message, 7000); }
});
$("#un-gen").addEventListener("click", () => { $("#un-pass").value = genPassword(); });
$("#un-copy").addEventListener("click", () => copyText(`Логин: ${$("#un-login").value.trim().toLowerCase()}\nВременный пароль: ${$("#un-pass").value}\n${location.origin}`));
function syncUserMode() {
  const google = $("#un-mode").value === "google";
  $$(".un-password-only").forEach((el) => el.classList.toggle("hidden", google)); $$(".un-google-only").forEach((el) => el.classList.toggle("hidden", !google));
  $("#un-email").required = google; $("#un-login").required = !google; $("#un-pass").required = !google; $("#un-name").required = !google;
  if (!google && !$("#un-pass").value) $("#un-pass").value = genPassword();
}
$("#un-mode").addEventListener("change", syncUserMode);
fetch("/api/health").then((r) => r.json()).then((h) => {
  if (!h.googleLogin) { $("#un-mode").value = "password"; $("#un-mode").querySelector('[value="google"]').disabled = true; $("#un-google-off").textContent = "Вход через Google на сервере не настроен (нет GOOGLE_OAUTH_CLIENT_ID / SECRET) — доступен только вход по паролю."; }
  syncUserMode();
}).catch(syncUserMode);
$("#user-new").addEventListener("submit", async (e) => {
  e.preventDefault(); const msg = $("#un-msg"); msg.textContent = ""; const google = $("#un-mode").value === "google";
  try {
    const body = { name: $("#un-name").value.trim(), role: $("#un-role").value, email: $("#un-email").value.trim() };
    if (!google) { body.login = $("#un-login").value; body.password = $("#un-pass").value; }
    const r = await api("POST", "/api/users", body);
    if (google) { msg.textContent = `Добавлен ${r.user.email}. Человеку достаточно открыть сайт и нажать «Войти через Google».`; await copyText(`${location.origin}\nВход: кнопка «Войти через Google», аккаунт ${r.user.email}`); }
    else { msg.textContent = `Добавлен ${r.user.name} (${r.user.login}). Передайте ему логин и временный пароль.`; await copyText(`Логин: ${r.user.login}\nВременный пароль: ${$("#un-pass").value}\n${location.origin}`); }
    $("#un-name").value = ""; $("#un-login").value = ""; $("#un-email").value = ""; $("#un-pass").value = google ? "" : genPassword(); renderUsers();
  } catch (err) { msg.textContent = err.message; }
});

$("#set-theme").addEventListener("click", () => $("#theme-toggle").click());
$("#set-side").addEventListener("click", () => { const c = $("#tab-analysis").classList.contains("side-collapsed"); setSide(!c); showTab("analysis"); });

// ---------- «Поделиться»: публичные ссылки на снимок дашборда ----------
const shareUrl = (sh) => location.origin + sh.path;
const SHARE_STATE = { active: ["ok", "активна"], expired: ["na", "срок истёк"], revoked: ["na", "отозвана"] };
function shareItemHtml(sh, { withNiche = false } = {}) {
  const t = (d) => (d ? new Date(d).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" }) : "—");
  const st = SHARE_STATE[sh.state] || SHARE_STATE.revoked; const active = sh.state === "active";
  return `<div class="shareitem ${active ? "" : "off"}" data-share-id="${sh.id}">
    <div>${withNiche ? `<b>${esc(sh.niche || "Без названия")}</b> · ` : ""}<span class="chip ${st[0]}">${st[1]}</span> <span class="chip">${sh.mode === "no_economics" ? "без закупочной экономики" : "весь дашборд"}</span>${active && sh.stale ? ' <span class="chip warn" title="Анализ менялся после создания снимка — получатель видит прежнюю версию">анализ изменён после снимка</span>' : ""}</div>
    ${active ? `<div class="url">${esc(shareUrl(sh))}</div>` : ""}
    <div class="muted">создал(а) ${esc(sh.createdBy.name)} ${esc(t(sh.createdAt))} · снимок от ${esc(t(sh.snapshotAt))} · ${sh.expiresAt ? "действует до " + esc(t(sh.expiresAt)) : "без срока"} · просмотров: <b>${sh.views}</b>${sh.lastViewedAt ? ", последний " + esc(t(sh.lastViewedAt)) : ""}</div>
    ${active ? `<div class="acts"><button data-sact="copy">Копировать</button><button data-sact="open">Открыть</button><button data-sact="refresh" class="${sh.stale ? "primary" : ""}" title="Заменить снимок текущим состоянием анализа, адрес останется прежним">Обновить ссылку</button><button data-sact="revoke" class="danger">Отозвать</button></div>` : ""}</div>`;
}
const shareDlg = { analysisId: null, items: [] };
async function loadShareList() {
  const box = $("#share-list");
  try { shareDlg.items = await api("GET", `/api/analyses/${encodeURIComponent(shareDlg.analysisId)}/shares`); box.innerHTML = shareDlg.items.map((sh) => shareItemHtml(sh)).join("") || '<div class="muted">Ссылок пока нет.</div>'; }
  catch (e) { box.innerHTML = `<div class="muted">Не удалось загрузить ссылки: ${esc(e.message)}</div>`; }
}
async function openShareDialog(analysisId, niche) {
  if (analysisId === S.a.id && hasContent() && !(await saveNow())) return toast("Сначала сохраните анализ — ссылка строится из сохранённой версии", 6000);
  shareDlg.analysisId = analysisId; $("#share-niche").textContent = niche ? `· ${niche}` : ""; $("#share-msg").textContent = ""; $("#share-list").innerHTML = '<div class="muted">Загружаю…</div>';
  const d = $("#share-dlg"); if (!d.open) d.showModal();
  loadShareList();
}
$("#btn-share").addEventListener("click", async () => {
  if (!hasContent()) return toast("Нечем делиться — загрузите файлы или заполните данные");
  recompute(); if (!(await saveNow())) return toast("Анализ не сохранён — ссылка строится из сохранённой версии", 6000);
  openShareDialog(S.a.id, S.a.niche);
});
$("#share-close").addEventListener("click", () => $("#share-dlg").close());
$("#share-form").addEventListener("submit", async (e) => {
  e.preventDefault(); const btn = $("#share-create"), msg = $("#share-msg"); btn.disabled = true; msg.textContent = "создаю…";
  try {
    const exp = $("#share-expiry").value;
    const { share } = await api("POST", `/api/analyses/${encodeURIComponent(shareDlg.analysisId)}/shares`, { mode: $("#share-mode").value, expiresInDays: exp === "null" ? null : Number(exp) });
    let copied = true; try { await navigator.clipboard.writeText(shareUrl(share)); } catch { copied = false; }
    msg.textContent = copied ? "Ссылка создана и скопирована в буфер обмена." : "Ссылка создана — скопируйте её из списка ниже.";
    await loadShareList(); if (!$("#tab-history").classList.contains("hidden")) renderHistory();
  } catch (err) { msg.textContent = err.message; }
  finally { btn.disabled = false; }
});
async function shareAction(e, reload) {
  const b = e.target.closest("[data-sact]"); if (!b) return;
  const id = b.closest("[data-share-id]").dataset.shareId; const sh = [...shareDlg.items, ...(shareAction.all || [])].find((x) => x.id === id); if (!sh) return;
  try {
    if (b.dataset.sact === "copy") return copyText(shareUrl(sh));
    if (b.dataset.sact === "open") return void window.open(shareUrl(sh), "_blank", "noopener");
    if (b.dataset.sact === "refresh") {
      if (sh.analysisId === S.a.id && !(await saveNow())) return toast("Анализ не сохранён — обновлять нечем", 6000);
      if (!confirm("Заменить снимок текущим состоянием анализа? Получатели по этой же ссылке увидят новую версию.")) return;
      await api("POST", `/api/shares/${id}/refresh`); toast("Снимок обновлён, адрес прежний");
    }
    if (b.dataset.sact === "revoke") { if (!confirm("Отозвать ссылку? Она сразу перестанет открываться у всех, кому вы её отправили.")) return; await api("DELETE", `/api/shares/${id}`); toast("Ссылка отозвана"); }
    await reload(); if (!$("#tab-history").classList.contains("hidden")) renderHistory();
  } catch (err) { toast(err.message, 7000); }
}
$("#share-list").addEventListener("click", (e) => shareAction(e, loadShareList));
async function loadAllShares() {
  const box = $("#set-shares-list");
  try { shareAction.all = await api("GET", "/api/shares"); box.innerHTML = shareAction.all.map((sh) => shareItemHtml(sh, { withNiche: true })).join("") || '<div class="muted">Ссылок нет.</div>'; }
  catch (e) { box.innerHTML = `<div class="muted">${esc(e.message)}</div>`; }
}
$("#set-shares-load").addEventListener("click", loadAllShares);
$("#set-shares-list").addEventListener("click", (e) => shareAction(e, loadAllShares));

// ---------- подсказка CVR из SQP ----------
function renderCvrHint() {
  const box = $("#cvr-hint"); if (!box) return; const h = S.a.results?.cvrHint;
  const pc = (v) => (v * 100).toFixed(1).replace(".", ",") + " %"; const cur = S.a.inputs.cvr; const be = S.a.results?.economics?.breakEvenCvr;
  const beLine = typeof be === "number" && be > 0 ? `<br>Безубыточный CVR для вашей экономики: <b>${pc(be)}</b> — ниже него реклама съедает всю прибыль с единицы.` : "";
  if (!h) {
    // Данных о конверсии клика нет ни в одном файле — говорим об этом прямо, а не оставляем пустое место.
    box.innerHTML = `<b>${pc(cur)} — допущение, не данные.</b> Подсказка появится после загрузки <b>POE</b> (конверсия клика ниши — есть для любой ниши) или <b>SQP</b> из Brand Analytics (только если вы уже продаёте по этим запросам).${beLine}`;
    box.classList.remove("hidden"); return;
  }
  const btn = (x) => `<button type="button" data-cvr-set="${x.cvr}" style="padding:.1rem .45rem;font-size:.75rem">подставить</button>`;
  const lines = [];
  if (h.niche) lines.push(`<b>POE, конверсия клика ниши: ${pc(h.niche.cvr)}</b> <span title="${h.niche.purchases.toLocaleString("ru-RU")} покупок на ${h.niche.clicks.toLocaleString("ru-RU")} кликов по товарам ниши за 360 дней; запросов в расчёте: ${h.niche.queries} из ${h.niche.queriesTotal}">(${h.niche.clicks.toLocaleString("ru-RU")} кликов${h.niche.smallSample ? ", мало данных" : ""})</span> ${btn(h.niche)}<br><span class="muted">Это средняя по зрелым листингам ниши — у нового листинга без отзывов обычно ниже. Для сравнения: покупкой заканчиваются ${pc(h.niche.searchConv)} поисков, но реклама платится за клик, а не за поиск.</span>`);
  const sq = [h.market ? `рынок <b>${pc(h.market.cvr)}</b> (${h.market.clicks.toLocaleString("ru-RU")} кликов${h.market.smallSample ? ", мало данных" : ""}) ${btn(h.market)}` : "", h.mine ? `ваш ASIN <b>${pc(h.mine.cvr)}</b> (${h.mine.clicks.toLocaleString("ru-RU")} кликов${h.mine.smallSample ? ", мало данных" : ""}) ${btn(h.mine)}` : ""].filter(Boolean);
  if (sq.length) lines.push(`SQP, клик → покупка ${esc(h.scopeLabel)}: ${sq.join(" · ")}`);
  const notes = [];
  if (h.aboveRealistic) notes.push("выше 15 % — для нового листинга без отзывов это оптимистично");
  if (Math.abs(cur - h.suggested) / h.suggested > 0.25) notes.push(`сейчас в расчёте ${pc(cur)} — ${cur > h.suggested ? "оптимистичнее" : "осторожнее"} данных`);
  box.innerHTML = lines.join("<br>") + (notes.length ? `<br><span style="color:var(--warn)">${esc(notes.join("; "))}</span>` : "") + beLine;
  box.classList.remove("hidden");
}
$("#cvr-hint").addEventListener("click", (e) => {
  const b = e.target.closest("[data-cvr-set]"); if (!b) return;
  const v = Math.min(0.30, Math.max(0.03, Math.round(Number(b.dataset.cvrSet) * 200) / 200)); // шаг ползунка 0,5 %
  S.a.inputs.cvr = v; markDirty(); renderAll(); toast(`CVR = ${(v * 100).toFixed(1).replace(".", ",")} % — из SQP`);
});

// ---------- ценовой диапазон анализа (spec 003) ----------
function setBand(min, max) {
  S.a.inputs.priceMin = min; S.a.inputs.priceMax = max;
  $("#f-pmin").value = min ?? ""; $("#f-pmax").value = max ?? "";
  markDirty(); renderAll();
}
function renderBandPanel() {
  const pb = S.a.results?.priceBand; const stats = $("#band-stats"); if (!stats) return;
  const invalid = pb && pb.valid === false;
  $("#f-pmin").classList.toggle("invalid", Boolean(invalid)); $("#f-pmax").classList.toggle("invalid", Boolean(invalid));
  $("#band-badge").classList.toggle("hidden", !pb?.active); if (pb?.active) $("#band-badge").textContent = pb.label;
  const segs = S.a.results?.priceSegments?.segments || [];
  $("#band-segments").innerHTML = segs.map((sg) => `<button type="button" class="${sg.selected ? "on" : ""}" data-band-min="${sg.min}" data-band-max="${sg.max}" title="Доля товаров ${Math.round(sg.itemsShare * 100)} %, доля ${S.a.results.priceSegments.weightLabel === "revenue" ? "выручки" : "кликов"} ${Math.round(sg.weightShare * 100)} %">${esc(sg.name)} $${Math.round(sg.min)}–${Math.round(sg.max)}</button>`).join("");
  if (invalid) stats.innerHTML = `<span style="color:var(--fail)">${esc(pb.error)}</span>`;
  else if (pb?.active) {
    const share = typeof pb.revenueShare === "number" ? `, ${Math.round(pb.revenueShare * 100)} % ${pb.weightLabel === "revenue" ? "выручки ниши" : "кликов ниши"}` : "";
    const warn = pb.sample === "insufficient" ? " — слишком мало: конкурентные показатели не считаются" : pb.sample === "small" ? " — малая выборка, доли ненадёжны" : "";
    stats.innerHTML = `В диапазоне <b>${pb.inCount} из ${pb.totalCount}</b> листингов${share}${pb.noPrice ? `; без цены — ${pb.noPrice}` : ""}<span style="color:var(--warn)">${warn}</span>${pb.myPriceOutside ? '<br><span style="color:var(--warn)">Цена вашего товара вне диапазона.</span>' : ""}`;
  } else stats.textContent = pb?.source ? `Диапазон не задан — анализ по всем ${pb.totalCount} листингам.` : "Загрузите Xray или POE — появятся сегменты цен.";
}
function pickBandFrom(el) { const b = el.closest("[data-band-min]"); if (!b) return false; setBand(Number(b.dataset.bandMin), Number(b.dataset.bandMax)); toast(`Анализ конкурентов сужен до $${Math.round(Number(b.dataset.bandMin))}–${Math.round(Number(b.dataset.bandMax))}`); return true; }
$("#band-segments").addEventListener("click", (e) => { pickBandFrom(e.target); });
dash.addEventListener("click", (e) => { if (e.target.closest(".seg-pick")) pickBandFrom(e.target); });
$("#band-reset").addEventListener("click", () => { if (S.a.inputs.priceMin === null && S.a.inputs.priceMax === null) return; setBand(null, null); toast("Диапазон сброшен — анализ по всей нише"); });

// ---------- перенос локальной истории браузера в общую (одноразово, идемпотентно) ----------
async function migrateLocalHistory(msgEl) {
  const say = (t) => { if (msgEl) msgEl.textContent = t; };
  const docs = (await localHistory.readAll()).filter((d) => d && d.id);
  if (!docs.length) { say("В этом браузере локальной истории нет."); localStorage.setItem("fba_migrated", "1"); return null; }
  const prepared = []; for (const d of docs) { try { prepared.push(migrate(d)); } catch (e) { console.warn("migrate", d.id, e); } }
  const r = await history.importMany(prepared, (i, n) => say(`Переношу: ${i} из ${n}…`));
  if (!r.failed) localStorage.setItem("fba_migrated", "1");
  say(`Перенесено: +${r.added} новых, ${r.skipped} уже были в общей истории${r.failed ? `, ${r.failed} не удалось — повторите` : ""}.`);
  updateHistCount(); if (!$("#tab-history").classList.contains("hidden")) renderHistory();
  return r;
}
async function offerLocalMigration() {
  if (localStorage.getItem("fba_migrated")) return;
  // Перенос идёт тем же POST /api/analyses/import, а он с 16.12.2026 только для администратора.
  // Предложить перенос и упереться в отказ — хуже, чем не предлагать: человек решит, что сломалось.
  if (S.user?.role !== "admin") return;
  const docs = await localHistory.readAll();
  if (!docs.length) { localStorage.setItem("fba_migrated", "1"); return; }
  const bar = $("#migrate-bar");
  bar.innerHTML = `В этом браузере осталось анализов из прежней версии: <b>${docs.length}</b>. Перенести их в общую историю? Вы станете их автором, дубли не появятся. <button id="migrate-go" class="primary">Перенести</button> <button id="migrate-skip">Не сейчас</button> <span id="migrate-msg"></span>`;
  bar.classList.remove("hidden");
  toast(`В браузере есть локальная история (${docs.length}) — перенос во вкладке «История»`, 7000);
  $("#migrate-skip").addEventListener("click", () => bar.classList.add("hidden"));
  $("#migrate-go").addEventListener("click", async (e) => {
    e.target.disabled = true; const r = await migrateLocalHistory($("#migrate-msg")); e.target.disabled = false;
    if (r && !r.failed) { $("#migrate-go").remove(); $("#migrate-skip").textContent = "Закрыть"; await openLastIfEmpty(); }
  });
}
async function openLastIfEmpty() {
  if (hasContent()) return; const last = S.user?.settings?.lastAnalysisId; if (!last) return;
  try { const g = await history.get(last); loadAnalysis(g.doc, g.meta); showTab("history"); } catch {}
}
$("#set-migrate").addEventListener("click", async (e) => { e.target.disabled = true; try { await migrateLocalHistory($("#set-migrate-msg")); } catch (err) { $("#set-migrate-msg").textContent = err.message; } e.target.disabled = false; });

// ---------- thresholds tab ----------
const THR_NAMES = { criterion1: "Критерий 1 — рыночный контекст", economics: "Экономика (Gate 1 / Gate 2 / Критерий 2)", budget: "Бюджет", traffic: "Трафик по ключам и Cerebro", poe: "POE / концентрация", challenger: "Критерии 3–8 против доминирующего игрока", reviewsMoat: "Ров отзывов лидера", scorecard: "Scorecard", reconciliation: "Сверка источников", checklist: "Чеклист рисков", priceBand: "Ценовой диапазон анализа", entry: "Вход в нишу: трафик и новички (пороги предварительные)", cashflow: "Деньги по месяцам и отзывы", borderline: "Пограничные значения", config: "Этап 2 — конфигурация продукта", amazon: "Amazon как продавец", stage3: "Этап 3 — SEO-листинг" };
// Человеческие подписи порогов: [название, единица/подсказка]. Доли — в долях единицы (0.25 = 25 %).
const THR_LABELS = {
  "criterion1.passCount": ["Минимум зелёных подпунктов из 8", "шт (порог прохождения Критерия 1)"],
  "criterion1.nicheRevenueMonthly": ["1a — выручка ниши, минимум", "$/мес"],
  "criterion1.priceOk": ["1b — цена OK от", "$"], "criterion1.priceWarn": ["1b — цена «погранично» от", "$ (ниже — НЕ OK)"],
  "criterion1.adjSv": ["1c — Adj. SV главного ключа, минимум", "запросов/мес"],
  "criterion1.reviewsOk": ["1d — отзывов по нише, OK если меньше", "шт"], "criterion1.reviewsFail": ["1d — НЕ OK если больше", "шт"],
  "criterion1.topBrandShare": ["1e — доля топ-бренда, НЕ OK от", "доля (0.25 = 25 %)"],
  "criterion1.hhiOk": ["1f — концентрация ниши: раздроблена, если меньше", "0…10 000"], "criterion1.hhiFail": ["1f — концентрирована, если не меньше", "0…10 000"],
  "lethargy.smooth": ["Летаргия — сглаживание (одно на числитель и знаменатель)", "доля"],
  "lethargy.moneyMin": ["Летаргия — ярлык даётся от доли выручки", "доля"],
  "lethargy.giantMin": ["Летаргия — «спящий гигант» от индекса", "индекс"],
  "lethargy.tiredMin": ["Летаргия — «подустал» от индекса", "индекс"],
  "lethargy.efficientMax": ["Летаргия — «эффективен» ниже индекса", "индекс"],
  "criterion1.seasonDownOk": ["1g — доля года ниже обычного спроса, OK если меньше", "доля"], "criterion1.seasonDownFail": ["1g — НЕ OK если больше", "доля"],
  "criterion1.seasonLowOf": ["Неделя считается слабой ниже этой доли обычного спроса", "доля"], "criterion1.seasonMinRun": ["Просадка — не короче", "нед. подряд"],
  // spec 032: сезонность на МЕСЯЧНОМ ряду (новый формат Amazon) — пороги в месяцах, не в долях.
  "criterion1.seasonMonthlyPoints": ["1g по месяцам — сколько последних месяцев смотреть", "мес."], "criterion1.seasonMonthlyOkMax": ["1g по месяцам — OK, если слабых месяцев не больше", "мес."], "criterion1.seasonMonthlyFailMin": ["1g по месяцам — НЕ OK, если слабых месяцев столько и больше", "мес."],
  "criterion1.launchOk": ["1h — успешность запусков OK от", "доля"], "criterion1.launchFail": ["1h — НЕ OK если меньше", "доля"],
  "criterion1.provenReviews": ["«Проверенный» конкурент — отзывов от", "шт (для медианы цены)"], "criterion1.minTrendWeeks": ["Минимум недель POE для сезонности", "нед."],
  "economics.resalableShare": ["Возвраты — доля товара, годного к перепродаже", "доля"],
  "economics.returnFee": ["Возвраты — сбор за обработку", "$"],
  "economics.returnRateSuspicious": ["Возвраты — доля, выше которой помечаем подозрительной", "доля"],
  "economics.marginMin": ["Gate 1 — маржа без рекламы, минимум", "доля"], "economics.profitMin": ["Gate 1 — прибыль на юнит, минимум", "$"],
  "economics.cheapPrice": ["Дешёвый сегмент — цена ниже", "$"], "economics.cheapMarginMin": ["Дешёвый сегмент — маржа вместо $15, минимум", "доля"],
  "economics.cvrGrid": ["Gate 2 — сетка CVR для стресс-теста", "доли через запятую"], "economics.cvrPassMax": ["Gate 2 — PASS если Net > 0 при CVR ≤", "доля"],
  "economics.roiOk": ["ROI норма от", "1.5 = 150 %"], "economics.roiLoss": ["ROI убыток ниже", "1.0 = 100 %"], "economics.roiSuspicious": ["ROI «перепроверь данные» выше", "2.0 = 200 %"],
  "economics.c2PassCount": ["Критерий 2 — минимум OK из 11", "шт"], "economics.roiAdsMin": ["2j — ROI с рекламой, минимум", "доля"], "economics.marginAdsMin": ["2k — маржинальность с рекламой, минимум", "доля"],
  "economics.cvrRealistic": ["2c — реалистичный CVR нового листинга", "от, до"], "economics.ppcShareRealistic": ["2e — реалистичная доля PPC на старте", "от, до"], "economics.periodDays": ["Горизонт расчёта 2g–2k", "дней"],
  "budget.receivingDays": ["Приёмка Amazon", "дней (добавляется к сроку партии)"], "budget.batches": ["Партий в бюджете", "шт (по умолчанию две)"],
  "traffic.top2ShareMax": ["Доля топ-2 ключей, НЕ OK выше", "доля"], "traffic.relevantMin": ["Релевантных ключей, минимум", "шт"], "traffic.minSv": ["Значимый ключ — SV от", "запросов/мес"], "traffic.groupsMin": ["Групп ключей, минимум", "шт"],
  "traffic.minCompetitors": ["Cerebro multi-ASIN — конкурентов в топе от", "шт (фраза релевантна)"], "traffic.clusterLimit": ["Авто-кластер — максимум фраз", "шт"],
  "poe.searchConvLow": ["Конверсия поиска — «спрос не удовлетворён» ниже", "доля"], "poe.sponsoredHigh": ["Спонсорских товаров — «рекламная война» выше", "доля"], "poe.top20ProductsHigh": ["Топ-20 продуктов click share — концентрация выше", "доля"],
  "challenger.activateTopBrand": ["Доминирующий бренд — доля от", "доля (включает критерии 3–8)"], "challenger.passCount": ["Минимум зелёных из 8", "шт"],
  "challenger.loyaltyOk": ["3 — лояльность к бренду OK ниже", "доля"], "challenger.loyaltyFail": ["3 — НЕ OK выше", "доля"],
  "challenger.leaderRatingSafe": ["4 — лидер неуязвим при рейтинге выше", "★"], "challenger.complaintMinPct": ["4 — системная жалоба от", "% упоминаний"],
  "challenger.playersMin": ["5a — брендов с заметной долей, минимум", "шт"], "challenger.playerShareMin": ["5a — заметная доля бренда от", "доля"], "challenger.top5Ok": ["5b — топ-5 OK ниже", "доля"], "challenger.top5Fail": ["5b — НЕ OK выше", "доля"],
  "reviewsMoat.breakable": ["Ров пробиваем, отзывов лидера меньше", "шт"], "reviewsMoat.medium": ["Средний барьер до", "шт (выше — непробиваем)"],
  "reconciliation.noise": ["Расхождение источников — шум до", "доля"], "reconciliation.borderline": ["Погранично до", "доля (выше — конфликт)"],
  "priceBand.smallSample": ["Малая выборка — листингов в диапазоне меньше", "шт (предупреждение: доли брендов ненадёжны)"], "priceBand.minSample": ["Недостаточная выборка — листингов меньше", "шт (конкурентные показатели диапазона не считаются)"],
  "entry.minOverlap": ["Продажи на 1 % кликов — общих товаров Xray и POE, минимум", "шт"], "entry.cohortMinAgeMonths": ["Новичок — возраст листинга от", "мес"], "entry.cohortMaxAgeMonths": ["Новичок — возраст листинга до", "мес"],
  "entry.minCohort": ["Когорта новичков — минимум товаров для ориентиров", "шт"], "entry.inheritedReviewRate": ["Унаследованные отзывы — больше чем продажи × возраст ×", "доля (плюс 50 отзывов запаса)"],
  "entry.reachOkPct": ["Достижимо — нужная доля кликов не выше перцентиля новичков", "перцентиль, 0–100"], "entry.reachWarnPct": ["На пределе — не выше перцентиля новичков", "перцентиль, 0–100"], "entry.reachOkProducts": ["Без когорты: достижимо, если такая доля есть у товаров, минимум", "шт"],
  "entry.dateGapDays": ["Расхождение дат Xray и POE — показывать от", "дней"], "entry.clickPriceGap": ["Цена по кликам — подсвечивать расхождение от", "доля"],
  "launchPlan.minSessions": ["План — сессий, прежде чем судить о конверсии", "шт"],
  "launchPlan.acosDaysInRow": ["План — сколько дней подряд терпеть высокий расход на рекламу", "дней"],
  "cashflow.slowFactor": ["Сценарии — во сколько раз дольше разгон при медленном старте", "×"],
  "cashflow.fastFactor": ["Сценарии — во сколько раз короче разгон при быстром росте", "×"],
  "cashflow.safetyDays": ["Точка дозаказа — страховой запас сверх срока поставки", "дней"],
  "cashflow.horizonMonths": ["Горизонт сценария по умолчанию", "месяцев продаж"], "cashflow.rampMonths": ["Разгон до цели по умолчанию", "мес"], "cashflow.reviewRate": ["Покупателей с отзывом по умолчанию", "доля — когда когорты новичков не хватает"], "cashflow.reviewRateCap": ["Покупателей с отзывом — потолок", "доля (защита от битых данных когорты)"], "cashflow.reviewRateMinMembers": ["Покупателей с отзывом — минимум новичков для расчёта", "шт"],
  "cashflow.vineReviews": ["Отзывов по программе Vine по умолчанию", "шт"], "cashflow.newListingCvrFactor": ["Конверсия до планки отзывов — множитель", "доля от заданного CVR"],
  "borderline.pct": ["Пограничное значение — ближе к порогу чем", "доля"],
  "amazon.mode": ["Amazon продаёт сам в нише — что делать", "block — No-Go, если это собственная марка Amazon или вендор с долей выше порога доминации; consider — никогда не блокировать вердикт, только 1e, scorecard и чеклист"],
  "amazon.vendorWatch": ["Вендор: с какой доли смотреть внимательно", "Amazon продаёт ЧУЖОЙ бренд. Ниже этой доли — обычный конкурент, на вердикт не влияет. Выше — предупреждение с долей и трендом, 1e не может быть OK. Доля 0,15 = 15 %"],
  "amazon.vendorBlock": ["Вендор: с какой доли это No-Go", "доля бренда, который продаёт Amazon, выше этой — слишком сильная доминация, вердикт No-Go. Доля 0,6 = 60 %"],
  "amazon.scope": ["Где искать Amazon", "niche — вся ниша; band — только мой ценовой диапазон (без диапазона — вся ниша)"],
  "config.topForSchema": ["Схема полей — листингов для AI", "шт (первые по выручке)"], "config.maxAsins": ["Извлечение — максимум страниц за запуск", "шт"], "config.cacheDays": ["Кэш страниц", "дней"],
  "config.batchSize": ["Листингов на один вызов AI", "шт"], "config.numericDistinctMax": ["Числовое поле как дискретное — различных значений до", "шт (больше — интервалы)"], "config.minAnalogs": ["Цена конфигурации — аналогов для надёжного ориентира", "шт (меньше — ослабляем совпадение полей до 80 % и 60 %)"],
  "stage3.topKeywords": ["Ключей в работе", "шт (первые по покупкам и объёму)"],
  "stage3.mustHaveShare": ["«Обязательный» ключ — доля тайтлов конкурентов", "0,5 = половина. Выше — ключ считается обязательным: без него не найдут"],
  "stage3.whiteSpaceShare": ["«Белое пятно» — доля тайтлов не выше", "0,05 = 5 %. При объёме выше медианы это место можно занять"],
  "stage3.titleMax": ["Тайтл, максимум", "знаков"], "stage3.highlightsMax": ["Item Highlights, максимум", "знаков"],
  "stage3.bulletMax": ["Буллет, максимум", "знаков"], "stage3.backendBytes": ["Backend search terms, максимум", "байт UTF-8"],
  "checklist.designTestMin": ["Тест дизайна (PickFu) — минимум голосов", "%"], "checklist.lifecycleMonthsMin": ["Жизненный цикл, минимум", "мес"], "checklist.listingsHigh": ["Листингов в выдаче — высокая конкуренция от", "шт"],
};
const THR_OPTIONS = { "amazon.mode": [["block", "однозначно No-Go"], ["consider", "учитывать в общей картине"]], "amazon.scope": [["niche", "вся ниша"], ["band", "мой ценовой диапазон"]] };
function renderThresholds() {
  const th = mergeThresholds(S.a.thresholds);
  const def = DEFAULT_THRESHOLDS;
  const groups = Object.entries(th).filter(([, v]) => v && typeof v === "object");
  $("#thr").innerHTML = groups.map(([g, obj]) => `<div class="card"><h4>${THR_NAMES[g] || g}</h4>${Object.entries(obj).map(([k, v]) => {
    const [label, unit] = THR_LABELS[`${g}.${k}`] || [k, ""]; const d = def[g]?.[k]; const changed = JSON.stringify(d) !== JSON.stringify(v);
    const hint = `<small class="muted">${esc(unit)}${changed ? ` · по умолчанию ${Array.isArray(d) ? d.join(", ") : d}` : ""}</small>`;
    if (typeof v === "number") return `<div class="field"><label title="${esc(g + "." + k)}">${esc(label)}${changed ? ' <span class="chip warn">изменено</span>' : ""}</label><input type="number" step="any" data-thr="${g}.${k}" value="${v}">${hint}</div>`;
    if (typeof v === "string") { const opts = THR_OPTIONS[`${g}.${k}`] || [[v, v]]; return `<div class="field"><label title="${esc(g + "." + k)}">${esc(label)}${changed ? ' <span class="chip warn">изменено</span>' : ""}</label><select data-thr="${g}.${k}" data-str="1">${opts.map(([val, name]) => `<option value="${esc(val)}" ${val === v ? "selected" : ""}>${esc(name)}</option>`).join("")}</select>${hint}</div>`; }
    if (Array.isArray(v)) return `<div class="field"><label title="${esc(g + "." + k)}">${esc(label)}${changed ? ' <span class="chip warn">изменено</span>' : ""}</label><input data-thr="${g}.${k}" data-arr="1" value="${v.join(", ")}">${hint}</div>`;
    return "";
  }).join("")}</div>`).join("");
  if ($("#help-ver")) $("#help-ver").textContent = METHODOLOGY_VERSION;
  renderPresetBar();
}
// ---------- личные наборы порогов (spec 011): хранятся в настройках учётной записи, применяются к анализу только кнопкой ----------
const presets = () => (Array.isArray(S.user?.settings?.thresholdPresets) ? S.user.settings.thresholdPresets : []);
const countOverrides = (t) => Object.values(t || {}).reduce((n, g) => n + Object.keys(g || {}).length, 0);
const selectedPreset = () => presets().find((p) => p.id === $("#thr-preset").value) || null;
function renderPresetBar() {
  const sel = $("#thr-preset"); if (!sel) return; const cur = sel.value; const list = presets();
  sel.innerHTML = '<option value="">— выберите набор —</option>' + list.map((p) => `<option value="${esc(p.id)}">${esc(p.name)} · ${countOverrides(p.thresholds)}</option>`).join("");
  if (list.some((p) => p.id === cur)) sel.value = cur; syncPresetButtons();
  const ov = countOverrides(thresholdOverrides(S.a.thresholds)); $("#thr-preset-note").textContent = ov ? `В этом анализе изменено порогов: ${ov}` : "В этом анализе пороги по умолчанию";
}
function syncPresetButtons() { const has = Boolean(selectedPreset()); for (const id of ["#thr-load", "#thr-update", "#thr-delete"]) $(id).disabled = !has; }
async function savePresets(list, okText) {
  try { const r = await api("PATCH", "/api/auth/settings", { thresholdPresets: list }); S.user.settings = r.settings; renderPresetBar(); if (okText) toast(okText); return true; }
  catch (e) { if (e.status === 401) goLogin(); toast("Наборы порогов: " + e.message, 7000); return false; }
}
$("#thr-preset").addEventListener("change", syncPresetButtons);
$("#thr-save-as").addEventListener("click", async () => {
  const ov = thresholdOverrides(S.a.thresholds); const n = countOverrides(ov); if (!n) return toast("Пороги сейчас по умолчанию — сохранять нечего: сначала измените нужные значения");
  if (presets().length >= PRESET_LIMITS.max) return toast(`Не больше ${PRESET_LIMITS.max} наборов — удалите ненужный`);
  const name = prompt("Название набора порогов:", ""); if (!name || !name.trim()) return;
  const id = "p" + Date.now().toString(36); if (await savePresets([...presets(), { id, name: name.trim().slice(0, PRESET_LIMITS.nameMax), thresholds: ov, updatedAt: new Date().toISOString() }], `Набор «${name.trim()}» сохранён: ${n} порогов`)) { $("#thr-preset").value = id; syncPresetButtons(); }
});
$("#thr-load").addEventListener("click", () => { const p = selectedPreset(); if (!p) return; S.a.thresholds = structuredClone(p.thresholds); renderThresholds(); markDirty(); renderAll(); toast(`Пороги из набора «${p.name}» применены к этому анализу (${countOverrides(p.thresholds)})`); });
$("#thr-update").addEventListener("click", async () => { const p = selectedPreset(); if (!p) return; const ov = thresholdOverrides(S.a.thresholds); if (!countOverrides(ov)) return toast("Пороги сейчас по умолчанию — набор не перезаписан"); await savePresets(presets().map((x) => (x.id === p.id ? { ...x, thresholds: ov, updatedAt: new Date().toISOString() } : x)), `Набор «${p.name}» обновлён: ${countOverrides(ov)} порогов`); });
$("#thr-delete").addEventListener("click", async () => { const p = selectedPreset(); if (!p || !confirm(`Удалить набор «${p.name}»?`)) return; $("#thr-preset").value = ""; await savePresets(presets().filter((x) => x.id !== p.id), `Набор «${p.name}» удалён`); });
$("#thr").addEventListener("change", (e) => {
  const el = e.target; if (!el.dataset.thr || !el.isConnected) return; // change от поля, удалённого при перерисовке (Chrome шлёт его при потере фокуса), не должен попасть в уже другой анализ
  const [g, k] = el.dataset.thr.split("."); S.a.thresholds[g] ||= {};
  S.a.thresholds[g][k] = el.dataset.arr ? el.value.split(/[,\s]+/).filter(Boolean).map(Number) : el.dataset.str ? el.value : Number(el.value);
  markDirty(); scheduleFull(); renderPresetBar(); toast("Порог изменён — пересчёт");
});
$("#thr-reset").addEventListener("click", () => { S.a.thresholds = {}; renderThresholds(); markDirty(); renderAll(); toast("Пороги сброшены к умолчаниям"); });

// ---------- init ----------
const showApp = () => document.body.classList.remove("booting");
(async function init() {
  const startTab = wantedTab(); // до загрузки анализа: она сама переключает на «Анализ»
  try { R().initTips(); R().annotateInputs($(".side")); } catch (e) { console.warn("tips", e); } // подсказки у полей панели (spec 006)
  if ($("#help-ver")) $("#help-ver").textContent = METHODOLOGY_VERSION;
  try { const h = await fetch("/api/health").then((r) => r.json()); S.pageLoad = h.pageLoad !== false; } catch {}
  if (!window.Chart) toast("Chart.js не загрузился — графики не будут отрисованы. Проверьте блокировщик скриптов.", 10000);

  // Оболочку показываем только после проверки сеанса: без него api() уже уводит на страницу входа, и мигать приложением незачем.
  try { await initUser(); } catch (e) { if (!isLeaving()) { showApp(); toast("Не удалось проверить сеанс: " + (e?.message || e), 9000); } return; }
  showApp();
  updateHistCount();
  localStorage.removeItem("fba_last"); // прежняя привязка к браузеру — больше не используется
  const last = S.user?.settings?.lastAnalysisId; lastSent = last || null;
  let opened = false;
  if (last) { try { const g = await history.get(last); loadAnalysis(g.doc, g.meta); opened = true; } catch (e) { if (e.status === 404) rememberLast(null); } } // до переноса локальной истории анализ может быть ещё только в браузере
  if (!opened) { renderAll(); resumePendingJobs(); }
  showTab(startTab);
  offerLocalMigration().catch((e) => console.warn("migration offer", e));
})();
