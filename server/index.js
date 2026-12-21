// FBA Launch Evaluator — сервер: статика + /api (health, учётные записи, фоновые AI-задачи с SSE).
import express from "express";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FREE_HINT, modelNote } from "./model-notes.js";
import { redactError } from "./error-text.js";
import { rateLimiter } from "./auth.js";
import { connect, isStorageError } from "./db/index.js";
import { migrate } from "./db/migrate.js";
import { createSessions, csrfGuard, readCookie } from "./sessions.js";
import { createAppSettings } from "./app-settings.js";
import { createGoogleAuth, GoogleAuthError, OAUTH_COOKIE, STATE_TTL_MS } from "./google-auth.js";
import { createUsers, UserError } from "./users.js";
import { createAnalyses } from "./analyses.js";
import { createShares } from "./shares.js";
import { createStats } from "./stats.js";
import { createIdeasStore } from "./ideas-store.js";
import { createIdeas, PLATFORMS } from "./ideas.js";
import { analyzeStream, configFromEnv } from "./claude.js";
import { patentScanStream } from "./patents.js";
import { schemaStream, extractStream, tzStream, promoStream } from "./config-jobs.js";
import { reviewsStream } from "./reviews.js";
import { reviewsDigestStream, nicheKeyOf } from "./reviews-digest.js";
import { matchAspect } from "./reviews-aspect-search.js";
import { createReviewsStore } from "./reviews-store.js";
import { rollUp } from "../shared/reviews-aspects.js";
import { readQuota } from "./reviews.js";
import { buildTzDocx, tzFileName } from "./tz-docx.js";
import { buildPatentsDocx, patentsFileName } from "./patents-docx.js";
import { startJob, getJob, subscribe, cancelJob, runningCount } from "./jobs.js";
import { jobKey, paramsOf, diffParams } from "./job-params.js";
import { log } from "./log.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

export const inflight = { count: 0, draining: false };

/** deps.db — подключённая БД (обязательна): см. server/db/index.js; в тестах — PGlite из tests/helpers/db.js. */
export function createApp(cfg = configFromEnv(), deps = {}) {
  const db = deps.db;
  if (!db) throw new Error("createApp: нужна БД (deps.db)");
  const appSettings = deps.appSettings || createAppSettings(db, deps.appSettingsOpts || {});
  const sessions = deps.sessions || createSessions(db, { ...cfg, getPolicy: appSettings.getSessionPolicy });
  const users = deps.users || createUsers(db, sessions, deps.usersOpts || {});
  const analyses = deps.analyses || createAnalyses(db, deps.analysesOpts || {});
  const google = deps.google || createGoogleAuth(cfg, deps.googleOpts || {});
  const shares = deps.shares || createShares(db, analyses, { publicUrl: cfg.publicUrl, ...(deps.sharesOpts || {}) });
  const stats = deps.stats || createStats(db, deps.statsOpts || {});
  const ideasStore = deps.ideasStore || createIdeasStore(db);
  const reviewsStore = deps.reviewsStore || createReviewsStore(db);
  /** Остаток квоты держится в памяти 30 секунд: раздел открывают часто, а счётчик аккаунта
   *  так быстро не меняется. После сбора клиент просит свежий — деньги только что списались. */
  let quotaCache = { at: 0, value: null };
  const quotaNow = async (fresh) => {
    if (cfg.mock) return { usedUsd: 0, capUsd: 5, leftUsd: 5 };
    if (!cfg.reviewsKey) return null;
    if (!fresh && Date.now() - quotaCache.at < 30000) return quotaCache.value;
    try {
      const v = await readQuota(cfg.reviewsKey);
      quotaCache = { at: Date.now(), value: v };
      return v;
    } catch { return null; }
  };
  const ideas = deps.ideas || createIdeas(db, ideasStore, { getCap: appSettings.getIdeasCap, cfg, ...(deps.ideasOpts || {}) });
  const app = express();
  app.locals.sessions = sessions; app.locals.users = users; app.locals.analyses = analyses; app.locals.shares = shares; app.locals.stats = stats; app.locals.ideas = ideas;
  app.use("/api", (req, res, next) => { if (inflight.draining && req.path !== "/health") { res.set("Retry-After", "5"); return res.status(503).json({ error: "draining", message: "Сервер перезапускается — повторите через несколько секунд" }); } next(); });
  app.disable("x-powered-by");
  app.set("trust proxy", 1);

  app.use((req, res, next) => {
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Referrer-Policy", "no-referrer");
    res.set("X-Frame-Options", "DENY");
    res.set("Content-Security-Policy", "default-src 'self'; img-src 'self' data: https://m.media-amazon.com https://images-na.ssl-images-amazon.com; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'");
    next();
  });

  // Ответ о состоянии отвечает БЕЗ входа, значит его читает любой в интернете, кто знает адрес (spec 031, D8).
  // Поэтому названия провайдера и моделей отсюда убраны и живут в закрытом GET /api/models.
  // Поля, которые ОБЯЗАНЫ остаться: running (его читает .data/check-deploy.mjs — выкатывать можно только при running == 0;
  // ПРОВЕРЕНО ЧТЕНИЕМ: сам deploy.mjs к приложению не обращается вовсе, и в плане был назван не тот файл),
  // googleLogin (его читает страница входа), ok, uptime, storage, mock. Сломать их значит сломать развёртывание МОЛЧА.
  // pageLoad — способность загружать страницы листингов, а не название сервиса: интерфейс должен уметь сказать
  // «не настроено», не называя, что именно не настроено.
  app.get("/api/health", (req, res) => res.json({ ok: true, mock: cfg.mock, uptime: Math.round(process.uptime()), running: runningCount(),
    storage: db.kind, googleLogin: google.enabled, pageLoad: Boolean(cfg.mock || cfg.scrapflyKey) })); // БД не трогаем — Neon должен спать при простое

  // Правила сеансов — ДО attachUser: вкладка узнаёт их, не продлевая сеанс. Иначе проверка правила сама отменяла бы выход
  // при бездействии (любой запрос обновляет «последнюю активность»), а без неё вкладка, открытая до включения правила,
  // не знает о нём вовсе: сервер молча закрывает сеанс, а браузер не предупреждает и не сохраняет несохранённое.
  // Два числа, одинаковые для всех, — личных данных тут нет.
  app.get("/api/session/policy", async (req, res) => { try { res.set("Cache-Control", "no-store").json(await appSettings.getSessionPolicy()); } catch { res.json({ idleMinutes: 0, maxDays: 0 }); } });

  // Лимиты тела — по роутам (contracts/api.md): 100 KB по умолчанию, 1 MB для AI-задач.
  const jsonSmall = express.json({ limit: "100kb" });
  const jsonMid = express.json({ limit: "1mb" });
  // 24 МБ: замер 2026-11-14 — разбор тела на 11,8 МБ стоит 30 мс и заметного прироста RSS не даёт,
  // а тридцать ниш POE рядом с тяжёлым Cerebro упираются ровно в прежние 12 МБ (103 %).
  const jsonBig = express.json({ limit: "24mb" }); // агрегаты отчётов и импорт целого анализа
  app.use("/api", sessions.attachUser, csrfGuard);
  const { requireUser, requireAdmin, requirePasswordChanged } = sessions;
  const authed = [requireUser, requirePasswordChanged];
  const admin = [requireAdmin, requirePasswordChanged];
  // Право на раздел «Статистика» (spec 018): роль admin или выданный поимённо флаг. Проверка в ОДНОМ месте,
  // отказ — без единой цифры: ни счёта анализов, ни долей, ни названий ниш (FR-002, SC-001).
  const canStats = (u) => u?.role === "admin" || u?.statsAccess === true;
  const requireStats = [requireUser, requirePasswordChanged, (req, res, next) => (canStats(req.user) ? next()
    : res.status(403).json({ error: "no_stats_access", message: "Раздел «Статистика» вам не открыт" }))];
  // Право на раздел «Идеи» (spec 021) — дословно тот же образец. Тело отказа РОВНО {error, message}:
  // ни одного числа раздела. 403 с лентой в теле — это провал, который по коду выглядит успехом (ворота SC-011a).
  const canIdeas = (u) => u?.role === "admin" || u?.ideasAccess === true;
  const requireIdeas = [requireUser, requirePasswordChanged, (req, res, next) => (canIdeas(req.user) ? next()
    : res.status(403).json({ error: "no_ideas_access", message: "Раздел «Идеи» вам не открыт" }))];

  // ---------- вход и своя учётная запись ----------
  const loginLimiter = rateLimiter({ limit: cfg.loginRateLimit || 10, windowMs: 10 * 60 * 1000 });
  // statsAccess в своей учётной записи — ВЫЧИСЛЕННОЕ право: по нему браузер решает, показывать ли кнопку раздела.
  // Это удобство, а не защита: кнопку можно дорисовать руками, данные всё равно отдаёт только сервер и только по праву.
  const me = (u) => ({ user: { id: u.id, login: u.login, name: u.name, role: u.role, settings: u.settings || {}, email: u.email || null, hasPassword: u.hasPassword !== false, statsAccess: canStats(u), ideasAccess: canIdeas(u) }, mustChangePassword: Boolean(u.mustChangePassword) });
  app.post("/api/auth/login", loginLimiter, jsonSmall, async (req, res) => {
    const { login, password } = req.body || {};
    try {
      const u = await users.authenticate(login, password);
      const token = await sessions.createSession(u.id, req.get("user-agent") || "");
      sessions.setCookie(res, token);
      log("info", "login ok", { login: u.login, ip: req.ip });
      res.json(me(u));
    } catch (e) {
      if (e instanceof UserError) log("warn", "login failed", { login: String(login ?? "").slice(0, 40), code: e.code, ip: req.ip });
      throw e;
    }
  });
  // ---------- вход через Google (spec 004): только приглашённые почты; сеанс после входа — обычный ----------
  const callbackUrl = (req) => { const base = cfg.publicUrl ? (cfg.publicUrl.endsWith("/") ? cfg.publicUrl.slice(0, -1) : cfg.publicUrl) : `${req.protocol}://${req.get("host")}`; return base + "/api/auth/google/callback"; };
  const oauthCookie = { httpOnly: true, secure: Boolean(cfg.production), sameSite: "lax", path: "/api/auth/google" };
  app.get("/api/auth/google/start", loginLimiter, (req, res) => {
    if (!google.enabled) return res.status(404).json({ error: "not_found", message: "Вход через Google не настроен" });
    const { url, state } = google.begin({ redirectUri: callbackUrl(req), next: req.query.next });
    res.cookie(OAUTH_COOKIE, state, { ...oauthCookie, maxAge: STATE_TTL_MS });
    res.redirect(302, url);
  });
  app.get("/api/auth/google/callback", async (req, res) => {
    const back = (code) => { res.clearCookie(OAUTH_COOKIE, oauthCookie); res.redirect(302, "/login.html?error=" + code); };
    if (!google.enabled) return back("google_failed");
    try {
      if (req.query.error) { log("warn", "google login cancelled", { reason: String(req.query.error).slice(0, 40), ip: req.ip }); return back("google_cancelled"); }
      const g = await google.finish({ code: req.query.code, state: req.query.state, cookieState: readCookie(req, OAUTH_COOKIE), redirectUri: callbackUrl(req) });
      let u;
      try { u = await users.findForGoogle(g); }
      catch (e) { if (e instanceof UserError && e.code === "google_not_invited") { log("warn", "google login rejected", { email: g.email, reason: "not_invited", ip: req.ip }); return back("google_not_invited"); } throw e; }
      const token = await sessions.createSession(u.id, req.get("user-agent") || "");
      sessions.setCookie(res, token); res.clearCookie(OAUTH_COOKIE, oauthCookie);
      log("info", "login ok", { login: u.login, via: "google", ip: req.ip });
      res.redirect(302, g.next || "/");
    } catch (e) {
      if (e instanceof GoogleAuthError) { log("warn", "google login failed", { code: e.code, ip: req.ip }); return back(e.code === "state" ? "google_retry" : e.code === "cancelled" ? "google_cancelled" : "google_failed"); }
      if (isStorageError(e)) { log("error", "storage unavailable", { path: req.path, code: e.code }); return back("google_failed"); }
      log("error", "google login error", { message: e?.message }); back("google_failed");
    }
  });

  app.post("/api/auth/logout", async (req, res) => { await sessions.destroySession(req.sessionToken); sessions.clearCookie(res); res.status(204).end(); });
  // Правила сеансов приложению нужны, чтобы самому выйти при бездействии и предупредить заранее (spec 008).
  app.get("/api/auth/me", requireUser, async (req, res) => res.json({ ...me(req.user), sessionPolicy: await appSettings.getSessionPolicy() }));
  app.post("/api/auth/password", requireUser, jsonSmall, async (req, res) => {
    await users.changePassword(req.user.id, req.body?.current, req.body?.next, req.sessionToken);
    log("info", "password changed", { login: req.user.login });
    res.status(204).end();
  });
  app.patch("/api/auth/settings", authed, jsonSmall, async (req, res) => res.json({ settings: await users.updateSettings(req.user.id, req.body || {}) }));

  // ---------- правила сеансов (admin, spec 008) ----------
  app.get("/api/admin/session-policy", admin, async (req, res) => res.json(await appSettings.sessionPolicyInfo()));
  app.put("/api/admin/session-policy", admin, jsonSmall, async (req, res) => {
    const info = await appSettings.setSessionPolicy(req.body || {}, req.user.id);
    log("info", "session policy changed", { by: req.user.login, ...info.policy });
    res.json(info);
  });

  // ---------- пользователи (admin) ----------
  app.get("/api/users/names", authed, async (req, res) => res.json(await users.listNames()));
  // Названия моделей и провайдера — только администратору (spec 031, FR-009): замер пользования показал,
  // что свой выбор модели делал НОЛЬ не-админов из трёх, а подписи к моделям называют провайдеров поимённо.
  app.get("/api/models", admin, (req, res) => {
    const list = cfg.mock ? ["mock"] : cfg.provider === "openrouter" ? cfg.openrouterModels : [cfg.model];
    res.json({ provider: cfg.mock ? "mock" : cfg.provider,
      model: cfg.mock ? "mock" : cfg.provider === "openrouter" ? cfg.openrouterModel : cfg.model,
      models: list, notes: Object.fromEntries(list.map((m) => [m, cfg.mock ? "режим проверки" : modelNote(m)])),
      freeHint: cfg.mock ? "" : FREE_HINT });
  });
  app.get("/api/users", admin, async (req, res) => res.json(await users.listUsers()));
  app.post("/api/users", admin, jsonSmall, async (req, res) => {
    const u = await users.createUser(req.body || {});
    log("info", "user created", { login: u.login, role: u.role, by: req.user.login });
    res.status(201).json({ user: u });
  });
  app.patch("/api/users/:id", admin, jsonSmall, async (req, res) => {
    const u = await users.updateUser(req.params.id, req.body || {});
    log("info", "user updated", { login: u.login, role: u.role, active: u.active, by: req.user.login });
    // Кто, кому и в какую сторону выдал право на раздел — отдельной записью (FR-005).
    if (req.body && typeof req.body.statsAccess === "boolean") log("info", "stats access changed", { by: req.user.login, user: u.login, to: u.statsAccess });
    if (req.body && typeof req.body.ideasAccess === "boolean") log("info", "ideas access changed", { by: req.user.login, user: u.login, to: u.ideasAccess });
    res.json({ user: u });
  });
  app.post("/api/users/:id/reset-password", admin, jsonSmall, async (req, res) => {
    await users.resetPassword(req.params.id, req.body?.password);
    log("info", "password reset", { id: req.params.id, by: req.user.login });
    res.status(204).end();
  });

  // ---------- статистика по всем анализам (spec 018) ----------
  // Чтение: раздел ничего не пишет в analyses (FR-009). Пересчёт никогда не ходит в AI, Scrapfly и патентный поиск.
  app.get("/api/stats", requireStats, async (req, res) => res.set("Cache-Control", "no-store").json(await stats.get()));

  // ---------- радар товарных идей (spec 021) ----------
  // Раздел НЕ оценивает пригодность к продаже: ни числом, ни словом, ни порядком сортировки (FR-017).
  // Он показывает, что выбилось из фона собственного раздела, и честно называет, чего не собрал.
  app.get("/api/ideas", requireIdeas, async (req, res) =>
    res.set("Cache-Control", "no-store").json(await ideas.get({ sinceDays: Number(req.query.days) || 7 })));

  app.post("/api/ideas/sources", requireIdeas, jsonSmall, async (req, res) => {
    const { platform, handle, title, thresholdMult } = req.body || {};
    const market = req.body?.market === "EU" ? "EU" : "US";
    if (!PLATFORMS.includes(platform)) return res.status(400).json({ error: "bad_platform", message: "Площадка не из списка" });
    const h = String(handle ?? "").trim(), t = String(title ?? "").trim();
    if (!h || !t) return res.status(400).json({ error: "bad_source", message: "Нужны адрес раздела и название" });
    // Совпадение ловится ДО сохранения: молча создать второй раздел за двойной расход нельзя (FR-009).
    const dup = await ideasStore.findSource(platform, h, market);
    if (dup) return res.status(409).json({ error: "duplicate", message: "Такой раздел уже заведён: «" + dup.title + "»", existing: { id: dup.id, title: dup.title } });
    const row = await ideasStore.createSource({ platform, handle: h, title: t, market, thresholdMult: thresholdMult ?? null, createdBy: req.user.id });
    log("info", "idea source added", { by: req.user.login, platform, handle: h, market });
    res.status(201).json({ source: row });
  });

  app.patch("/api/ideas/sources/:id", requireIdeas, jsonSmall, async (req, res) => {
    const { active, thresholdMult } = req.body || {};
    let row = null;
    if (typeof active === "boolean") row = await ideasStore.setSourceActive(req.params.id, active);
    if (thresholdMult !== undefined) row = await ideasStore.setSourceThreshold(req.params.id, thresholdMult);
    if (!row) return res.status(404).json({ error: "not_found", message: "Раздел не найден" });
    res.json({ source: row });
  });

  app.delete("/api/ideas/sources/:id", requireIdeas, async (req, res) => { await ideasStore.deleteSource(req.params.id); res.json({ ok: true }); });

  app.post("/api/ideas/candidates/:id/decision", requireIdeas, jsonSmall, async (req, res) => {
    const d = req.body?.decision;
    if (!["none", "kept", "dismissed"].includes(d)) return res.status(400).json({ error: "bad_decision", message: "Решение: интересно, неинтересно или снять отметку" });
    // Отклонённое НЕ удаляется — иначе следующий же обход вернул бы его в ленту как новое.
    const row = await ideasStore.decide(req.params.id, d, req.user.id);
    if (!row) return res.status(404).json({ error: "not_found", message: "Идея не найдена" });
    res.json({ candidate: ideas.feedRow(row) });
  });

  // Связь односторонняя: из идеи можно создать анализ, но анализ про идею ничего не знает
  // и на расчёт ниши она не влияет ни в одном месте (ворота SC-009).
  app.post("/api/ideas/candidates/:id/analysis", requireIdeas, jsonSmall, async (req, res) => {
    const row = await ideasStore.linkAnalysis(req.params.id, req.body?.analysisId ?? null);
    if (!row) return res.status(404).json({ error: "not_found", message: "Идея не найдена" });
    res.json({ candidate: ideas.feedRow(row) });
  });

  app.get("/api/ideas/dismissed", requireIdeas, async (req, res) => res.json({ items: (await ideasStore.dismissed()).map(ideas.feedRow) }));

  app.post("/api/ideas/sweep", requireIdeas, async (req, res) => res.json(await ideas.sweepAll()));

  app.get("/api/admin/ideas-cap", admin, async (req, res) => res.json({ cap: await appSettings.getIdeasCap() }));
  app.put("/api/admin/ideas-cap", admin, jsonSmall, async (req, res) => {
    try { res.json({ cap: await appSettings.setIdeasCap(req.body?.cap, req.user.id) }); }
    catch (e) { res.status(e.status || 400).json({ error: e.code || "invalid", message: e.message }); }
  });

  // ---------- общая история анализов ----------
  app.get("/api/analyses", authed, async (req, res) => res.json(await analyses.list({ userId: req.user.id, mine: req.query.mine === "1", q: req.query.q, limit: req.query.limit, offset: req.query.offset })));
  // Импорт — только администратору (решение владельца 2026-12-16). Кнопку в браузере убрали,
  // но кнопка — это удобство: вернуть её из инструментов разработчика может кто угодно. Правило
  // держит сервер, иначе запрет жил бы только на экране.
  app.post("/api/analyses/import", admin, jsonBig, async (req, res) => {
    const r = await analyses.importDoc(req.body?.analysis, req.user);
    if (r.imported) log("info", "analysis imported", { id: r.id, by: req.user.login });
    res.status(r.imported ? 201 : 200).json(r);
  });
  app.get("/api/analyses/:id", authed, async (req, res) => res.json(await analyses.get(req.params.id)));
  app.put("/api/analyses/:id", authed, jsonMid, async (req, res) => {
    const b = req.body || {};
    res.json(await analyses.saveCore({ id: req.params.id, baseVersion: b.baseVersion ?? null, core: b.core, force: b.force === true }, req.user));
  });
  app.put("/api/analyses/:id/aggregates", authed, jsonBig, async (req, res) => {
    const b = req.body || {};
    res.json(await analyses.saveAggregates({ id: req.params.id, baseVersion: b.baseVersion, aggregates: b.aggregates, force: b.force === true }, req.user));
  });
  // История версий (spec 009)
  app.get("/api/analyses/:id/versions", authed, async (req, res) => res.json({ items: await analyses.listVersions(req.params.id) }));
  app.post("/api/analyses/:id/versions/:vid/restore", authed, async (req, res) => { const r = await analyses.restoreVersion(req.params.id, req.params.vid, req.user); log("info", "version restored", { by: req.user.login, analysis: req.params.id, version: req.params.vid }); res.json(r); });
  app.post("/api/analyses/:id/copy", authed, jsonBig, async (req, res) => res.status(201).json(await analyses.copy({ core: req.body?.core, aggregates: req.body?.aggregates }, req.user)));
  app.delete("/api/analyses/:id", authed, async (req, res) => {
    await analyses.remove(req.params.id, req.user);
    log("info", "analysis deleted", { id: req.params.id, by: req.user.login });
    res.status(204).end();
  });

  // ---------- публичные ссылки: управление (нужен вход) ----------
  app.get("/api/shares", authed, async (req, res) => res.json(await shares.listAll(req.user)));
  app.get("/api/analyses/:id/shares", authed, async (req, res) => res.json(await shares.listForAnalysis(req.params.id)));
  app.post("/api/analyses/:id/shares", authed, jsonSmall, async (req, res) => {
    const b = req.body || {};
    const sh = await shares.create({ analysisId: req.params.id, mode: b.mode ?? "full", expiresInDays: b.expiresInDays === undefined ? 30 : b.expiresInDays }, req.user);
    log("info", "share created", { share: sh.id, analysis: req.params.id, mode: sh.mode, expiresAt: sh.expiresAt, by: req.user.login }); // токен ссылки в логи не пишем
    res.status(201).json({ share: sh });
  });
  app.post("/api/shares/:shareId/refresh", authed, async (req, res) => { const sh = await shares.refresh(req.params.shareId, req.user); log("info", "share refreshed", { share: sh.id, by: req.user.login }); res.json({ share: sh }); });
  app.delete("/api/shares/:shareId", authed, async (req, res) => { await shares.revoke(req.params.shareId, req.user); log("info", "share revoked", { share: req.params.shareId, by: req.user.login }); res.status(204).end(); });

  // ---------- публичная часть: без входа (research R7) ----------
  // Несуществующая, отозванная, истёкшая ссылка и ссылка удалённого анализа дают один и тот же ответ.
  const publicLimiter = rateLimiter({ limit: cfg.publicRateLimit || 60, windowMs: 10 * 60 * 1000 });
  const publicHeaders = (res) => res.set({ "X-Robots-Tag": "noindex, nofollow", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  app.get("/api/public/shares/:token", publicLimiter, async (req, res) => {
    publicHeaders(res);
    const snap = await shares.getPublic(req.params.token);
    if (!snap) return res.status(404).json({ error: "link_unavailable", message: "Ссылка недействительна: её не существует, она отозвана или истёк срок действия" });
    shares.countView(req.params.token, req.ip, Boolean(req.user)).catch(() => {});
    res.json({ snapshot: snap });
  });
  app.get("/s/:token", publicLimiter, (req, res) => { publicHeaders(res); res.sendFile(join(root, "public", "share.html")); }); // одна и та же оболочка для любого токена

  const limiter = rateLimiter({ limit: cfg.rateLimitPerHour, windowMs: 60 * 60 * 1000, key: (req) => req.user?.id || req.ip });
  const sseHeaders = (res) => { res.status(200).set({ "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" }); res.flushHeaders?.(); };

  // Spec 027: одна операция одного анализа выполняется один раз. Ключ строится ЗДЕСЬ, потому что
  // только здесь известно тело запроса; дальше всё решает реестр в jobs.js. Вкладка, открытая до
  // обновления, идентификатора не присылает — правило к ней не применяется, и это НЕ молча (FR-014).
  const keyOf = (type, body, req) => {
    const key = jobKey({ type, analysisId: body.analysisId });
    if (!key) log("info", "job start without analysisId", { type, user: req.user.login, note: "правило «одна операция за раз» к этому запросу не применяется — вкладка открыта до обновления" });
    return key;
  };
  /** Ответ на запуск. При присоединении — тот же код 202 и тот же jobId (путь подписки в клиенте не меняется),
   *  плюс блок joined: кто запустил, когда и ЧЕМ его параметры отличаются от моих. Молчаливое присоединение
   *  хуже отказа: человек решил бы, что прогон его, и не понял, почему таблица заполнена не по его схеме. */
  const launched = (res, req, type, body, { job, joined }) => {
    if (!joined) return res.status(202).json({ jobId: job.id });
    const differs = diffParams(paramsOf(type, body), joined.params);
    log("info", "job joined", { id: job.id, type, user: req.user.login, startedBy: joined.startedBy, differs: differs.length });
    return res.status(202).json({ jobId: job.id, joined: { startedBy: joined.startedBy, startedAt: joined.startedAt, differs } });
  };

  // Запуск AI-анализа как фоновой задачи → { jobId }. Поток событий — GET /api/jobs/:id/events.
  app.post("/api/analyze", authed, limiter, jsonMid, (req, res) => {
    const body = req.body || {};
    if (!body.payload || typeof body.payload !== "object") return res.status(400).json({ error: "bad_request", message: "payload обязателен" });
    const started = startJob("analyze", (signal) => analyzeStream(body, cfg, { signal }), { niche: String(body.niche || "").slice(0, 60), userId: req.user.id, userName: req.user.name }, { key: keyOf("analyze", body, req), params: paramsOf("analyze", body) });
    const job = started.job; if (!started.joined) log("info", "analyze job start", { id: job.id, user: req.user.login, niche: job.meta.niche, payloadChars: JSON.stringify(body.payload).length, provider: cfg.mock ? "mock" : cfg.provider, model: body.options?.model || (cfg.provider === "openrouter" ? cfg.openrouterModel : cfg.model) });
    return launched(res, req, "analyze", body, started);
  });
  app.post("/api/patents/scan", authed, limiter, jsonMid, (req, res) => {
    const body = req.body || {};
    if (!body.coreKeyword && !body.niche) return res.status(400).json({ error: "bad_request", message: "niche/coreKeyword обязателен" });
    if (!cfg.mock && cfg.provider !== "openrouter") return res.status(400).json({ error: "bad_request", message: "Патентный скан требует AI_PROVIDER=openrouter" });
    const started = startJob("patents", (signal) => patentScanStream(body, cfg, { signal }), { niche: String(body.niche || body.coreKeyword || "").slice(0, 60), userId: req.user.id, userName: req.user.name }, { key: keyOf("patents", body, req), params: paramsOf("patents", body) });
    const job = started.job; if (!started.joined) log("info", "patent scan job start", { id: job.id, user: req.user.login, niche: job.meta.niche });
    return launched(res, req, "patents", body, started);
  });
  // Этап 2 (spec 010): схема полей → извлечение характеристик → ТЗ. Страницы грузит сервер через Scrapfly (ключ только здесь).
  // Текст отказа не называет сервис и не называет переменную окружения (spec 031, FR-013): администратору
  // настоящую причину говорит журнал сервера, а пользователю нужен ответ на вопрос «кого звать».
  const scrapflyReady = (req, res, next) => (cfg.mock || cfg.scrapflyKey ? next()
    : res.status(400).json({ error: "bad_request", message: req.user?.role === "admin"
      ? "Загрузка страниц не настроена: задайте SCRAPFLY_API_KEY на сервере"
      : "Загрузка страниц листингов не настроена. Сообщите администратору." }));
  const configJob = (type, stream, check) => (req, res) => {
    const body = req.body || {}; const bad = check(body); if (bad) return res.status(400).json({ error: "bad_request", message: bad });
    const started = startJob(type, (signal) => stream(body, cfg, { signal }), { niche: String(body.niche || body.coreKeyword || "").slice(0, 60), userId: req.user.id, userName: req.user.name }, { key: keyOf(type, body, req), params: paramsOf(type, body) });
    const job = started.job; if (!started.joined) log("info", type + " job start", { id: job.id, user: req.user.login, niche: job.meta.niche, asins: Array.isArray(body.asins) ? body.asins.length : 0 });
    return launched(res, req, type, body, started);
  };
  app.post("/api/config/schema", authed, limiter, scrapflyReady, jsonBig, configJob("config_schema", schemaStream, (b) => (!Array.isArray(b.asins) || !b.asins.length ? "asins обязательны" : null)));
  app.post("/api/config/extract", authed, limiter, scrapflyReady, jsonBig, configJob("config_extract", extractStream, (b) => (!Array.isArray(b.asins) || !b.asins.length ? "asins обязательны" : !b.schema?.fields?.length ? "schema обязательна" : null)));
  app.post("/api/config/promo", authed, limiter, scrapflyReady, jsonBig, configJob("config_promo", promoStream, (b) => (!Array.isArray(b.asins) || !b.asins.length ? "asins обязательны" : null))); // spec 014: перезагрузка страниц ради промо, без AI
  app.post("/api/config/tz", authed, limiter, jsonMid, configJob("config_tz", tzStream, (b) => (!b.payload || typeof b.payload !== "object" ? "payload обязателен" : null)));

  // ---------- spec 029: настоящие отзывы по выбранным товарам ----------
  // ПЛАТНАЯ ОПЕРАЦИЯ НА ВНЕШНЕМ СЧЁТЕ, а не кредиты внутреннего сервиса: повтор здесь стоит живых денег.
  // Поэтому операция входит в реестр (ключ по виду и анализу), и два человека на одном анализе
  // присоединяются к одному прогону вместо того, чтобы оплатить два.
  const reviewsReady = (req, res, next) => (cfg.mock || cfg.reviewsKey ? next()
    : res.status(400).json({ error: "bad_request", message: req.user?.role === "admin"
      ? "Сбор отзывов не настроен: задайте ключ источника на сервере (APIFY_TOKEN)"
      : "Сбор отзывов не настроен. Сообщите администратору." }));
  /** Что УЖЕ собрано — ТОЛЬКО ОБОБЩЁННО. Наружу уходят счётные величины (сколько отзывов,
   *  какие оценки, за какой срок), а тексты остаются на сервере: так решил хозяин 2026-12-03,
   *  и заодно это снимает вопрос о весе ответа. Отзывы живут отдельно от анализа, поэтому
   *  в публичную ссылку и выгруженный HTML они не попадают по построению (SC-003). Вход обязателен. */
  app.get("/api/reviews", authed, async (req, res) => {
    const analysisId = String(req.query.analysisId || "").trim() || null;
    const market = String(req.query.market || "US").toUpperCase();
    const asins = String(req.query.asins || "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 400);
    try {
      // spec 030: `summaries` — ЭТО ОБОБЩЕНИЕ ТОВАРА (сводка источника и признаки),
      // а `summary` — сводка ПРОГОНОВ сбора из первого выпуска. Имена разные и разводятся нарочно.
      // Текстов отзывов здесь нет ни в том, ни в другом.
      const [summary, digest, summaries, insights, quota] = await Promise.all([
        analysisId ? reviewsStore.summary(analysisId) : Promise.resolve(null),
        asins.length ? reviewsStore.digest(asins, market) : Promise.resolve([]),
        asins.length ? reviewsStore.summaryByAsins(asins, market) : Promise.resolve([]),
        asins.length ? reviewsStore.insightsByAsins(asins, market) : Promise.resolve([]),
        quotaNow(req.query.fresh === "1"),
      ]);
      // КЛЮЧ РАЗБОРА ПО ВСЕМУ СБОРУ (правка владельца 2026-12-03). Разбор принадлежит НАБОРУ
      // товаров, а не одному из них, и считается из отсортированного списка их ключей родства.
      // Клиент его не придумывает и не хранит — он приходит отсюда вместе с данными, поэтому
      // второго места правды не возникает.
      // СОСТАВ БЕРЁТСЯ ИЗ СОБРАННЫХ ОТЗЫВОВ, А НЕ ИЗ СОХРАНЁННЫХ ОБОБЩЕНИЙ: обобщения есть
      // только у товаров, собранных после починки потери данных, и 2026-12-03 на проде их было
      // 5 на 14 товаров с отзывами. Правило здесь и в запуске разбора ОДНО, иначе разбор лёг бы
      // под одним ключом, а экран искал бы его под другим.
      const nicheKey = nicheKeyOf(await reviewsStore.coveredKeys(asins, market));
      const nicheInsights = nicheKey && !asins.includes(nicheKey)
        ? await reviewsStore.insightsByAsins([nicheKey], market) : [];
      // СВОД ПО НИШЕ (US3) СЧИТАЕТ СЕРВЕР, А НЕ БРАУЗЕР. `public/js/render.js` — классический
      // скрипт без import (он инлайнится в автономный HTML), и правило пришлось бы написать второй раз.
      const niche = rollUp(summaries.map((x) => (x.aspects || []).map((a) => ({
        nameRaw: a.name_raw, mentions: a.mentions, positive: a.positive, negative: a.negative,
        badShare: a.mentions ? a.negative / a.mentions : 0,
      }))));
      // В ответе только доллары. Ключа здесь нет и быть не может — он не покидает сервер.
      // Причина неудавшегося прогона хранится ДОСЛОВНО (разбор поломок без неё невозможен), но наружу
      // идёт по роли (spec 031, FR-013): в ней лежит текст внешнего источника, и он называет источник.
      const safeSummary = summary && summary.fail_reason && req.user?.role !== "admin"
        ? { ...summary, fail_reason: "Сбор не удался. Если повторится — сообщите администратору." } : summary;
      res.set("Cache-Control", "no-store").json({
        summary: safeSummary, digest, summaries, niche, quota, nicheKey,
        insights: [...insights, ...nicheInsights],
      });
    } catch (e) { res.status(500).json({ error: "server", message: req.user?.role === "admin" ? String(e.message || e) : "Не удалось прочитать собранные отзывы. Повторите через минуту." }); }
  });
  /** ТЕКСТЫ ОТЗЫВОВ ПО ЯВНОМУ НАЖАТИЮ (FR-027a). Читает НАШУ базу — платный источник
   *  при показе не вызывается никогда (FR-027b), поэтому здесь нет ни reviewsReady, ни ключа. */
  app.get("/api/reviews/texts", authed, async (req, res) => {
    const market = String(req.query.market || "US").toUpperCase();
    const ids = String(req.query.ids || "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 50);
    if (!ids.length) return res.json({ reviews: [] });
    try {
      const reviews = await reviewsStore.textsByIds(ids, market);
      res.set("Cache-Control", "no-store").json({ reviews });
    } catch (e) { res.status(500).json({ error: "server", message: String(e.message || e) }); }
  });
  /**
   * ОТЗЫВЫ ПО ПРИЗНАКУ — ТОЖЕ ТОЛЬКО ПО ЯВНОМУ НАЖАТИЮ (правка владельца 2026-12-03:
   * «в таблиці натискаєш на признак і кидає на розгорнуті відгуки з цим недоліком»).
   *
   * ЭТО НАШ ПОИСК ПО СЛОВАМ, А НЕ РАЗМЕТКА ИСТОЧНИКА, и ответ говорит это полем `words`:
   * источник считает признаки по ВСЕМ отзывам товара (в живом замере по 433), а у нас лежат
   * оплаченные тридцать — совпадения чисел не будет никогда, и выдавать одно за другое нельзя.
   * Читается НАША база: платный источник при показе не вызывается (FR-027b).
   */
  app.get("/api/reviews/aspect", authed, async (req, res) => {
    const market = String(req.query.market || "US").toUpperCase();
    const name = String(req.query.name || "").trim().slice(0, 80);
    const asins = String(req.query.asins || "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 400);
    if (!name || !asins.length) return res.json({ reviews: [], words: [], total: 0, scanned: 0 });
    try {
      const rows = await reviewsStore.byAsins(asins, market, { limit: 2000 });
      const r = matchAspect(rows, name, { limit: 40 });
      res.set("Cache-Control", "no-store").json({
        words: r.words, total: r.total ?? 0, scanned: r.scanned,
        reviews: r.matched.map((x) => ({
          external_id: x.external_id, asin: x.asin, rating: x.rating,
          posted_on: x.posted_on, title: x.title, body: x.body, verified: x.verified,
        })),
      });
    } catch (e) { res.status(500).json({ error: "server", message: String(e.message || e) }); }
  });
  /** РАЗБОР СОБРАННЫХ ТЕКСТОВ МОДЕЛЬЮ (spec 030). Платного источника отзывов здесь нет —
   *  тексты уже оплачены и лежат у нас; тратится только квота модели. Операция входит в реестр
   *  spec 027 тем же ключом, что и остальные семь: два одновременных разбора одного товара дают ОДИН. */
  app.post("/api/reviews/digest", authed, limiter, jsonSmall, (req, res) => {
    const body = req.body || {};
    const started = startJob("reviews_digest", (signal) => reviewsDigestStream(body, cfg, { signal, store: reviewsStore }), { niche: String(body.niche || "").slice(0, 60), userId: req.user.id, userName: req.user.name }, { key: keyOf("reviews_digest", body, req), params: paramsOf("reviews_digest", body) });
    if (!started.joined) log("info", "reviews digest start", { id: started.job.id, user: req.user.login, ratings: body.ratings });
    return launched(res, req, "reviews_digest", body, started);
  });
  app.post("/api/reviews/collect", authed, limiter, reviewsReady, jsonBig, (req, res) => {
    const body = req.body || {};
    if (!Array.isArray(body.asins) || !body.asins.length) return res.status(400).json({ error: "bad_request", message: "asins обязательны" });
    if (!Array.isArray(body.selected) || !body.selected.length) return res.status(400).json({ error: "bad_request", message: "ничего не выбрано" });
    if (body.confirmed !== true) return res.status(400).json({ error: "not_confirmed", message: "Сбор платный: нужно подтверждение" });
    const started = startJob("reviews", (signal) => reviewsStream({ ...body, userId: req.user.id }, cfg, { signal, store: reviewsStore }), { niche: String(body.niche || "").slice(0, 60), userId: req.user.id, userName: req.user.name }, { key: keyOf("reviews", body, req), params: paramsOf("reviews", body) });
    const job = started.job;
    if (!started.joined) log("info", "reviews job start", { id: job.id, user: req.user.login, cards: body.cards?.length ?? 0, cap: body.cap, market: body.market });
    return launched(res, req, "reviews", body, started);
  });
  app.post("/api/patents/docx", authed, jsonMid, async (req, res) => {
    const { scan, meta } = req.body || {};
    if (!scan || !Array.isArray(scan.items)) return res.status(400).json({ error: "bad_request", message: "scan.items обязателен" });
    const buf = await buildPatentsDocx(scan, { ...(meta || {}), preparedBy: meta?.preparedBy || req.user.name, adminView: req.user?.role === "admin" });
    res.set({ "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "Content-Disposition": `attachment; filename="${patentsFileName(meta || {})}"`, "Cache-Control": "no-store" }).send(buf);
  });
  app.post("/api/tz/docx", authed, jsonMid, async (req, res) => {
    const { tz, meta } = req.body || {};
    if (!tz || !Array.isArray(tz.rows)) return res.status(400).json({ error: "bad_request", message: "tz.rows обязателен" });
    const buf = await buildTzDocx(tz, { ...(meta || {}), preparedBy: meta?.preparedBy || req.user.name });
    res.set({ "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "Content-Disposition": `attachment; filename="${tzFileName(meta || {})}"`, "Cache-Control": "no-store" }).send(buf);
  });
  // Состояние задачи (для восстановления после перезагрузки страницы)
  app.get("/api/jobs/:id", authed, (req, res) => {
    const job = getJob(req.params.id);
    if (!job) return res.status(404).json({ error: "not_found", message: "Задача не найдена или истекла (результаты хранятся 1 час)" });
    res.json({ id: job.id, type: job.type, status: job.status, createdAt: job.createdAt, events: job.events.length, result: job.status === "done" ? job.result : null, error: redactError(job.error, req.user?.role) });
  });
  // SSE с replay: EventSource переподключается сам, Last-Event-ID → продолжаем с нужного места
  app.get("/api/jobs/:id/events", authed, (req, res) => {
    const job = getJob(req.params.id);
    if (!job) return res.status(404).json({ error: "not_found", message: "Задача не найдена или истекла" });
    sseHeaders(res);
    const from = Number(req.get("last-event-id") ?? req.query.from ?? -1) + 1;
    const unsub = subscribe(job, res, from, req.user?.role);
    if (job.status !== "running") { res.end(); return; }
    const ping = setInterval(() => { if (!res.writableEnded) res.write(": ping\n\n"); }, 15000);
    const onEnd = (ev) => { if (ev.event === "end") { clearInterval(ping); job.listeners.delete(onEnd); unsub(); res.end(); } };
    job.listeners.add(onEnd);
    res.on("close", () => { clearInterval(ping); unsub(); job.listeners.delete(onEnd); });
  });
  app.delete("/api/jobs/:id", authed, (req, res) => res.json({ cancelled: cancelJob(req.params.id) }));
  app.use("/api", (req, res) => res.status(404).json({ error: "not_found", message: "Нет такого метода API" }));

  // Кэш: vendor (Chart.js, PapaParse) — долго; файлы приложения — всегда ревалидация по ETag (no-cache),
  // иначе после деплоя пользователь до часа видит старую версию.
  // Главная страница без действующего сеанса ведёт на вход сразу ответом сервера: иначе браузер успевает показать оболочку приложения и «мигнуть» ею перед переходом.
  // Страница входа отдаётся уже зная, включён ли вход через Google: иначе кнопка «доезжает» после ответа /api/health и страница прыгает.
  let loginHtml = null;
  app.get("/login.html", (req, res) => {
    if (loginHtml === null) loginHtml = readFileSync(join(root, "public", "login.html"), "utf8");
    const html = google.enabled ? loginHtml.replace("<html lang=\"ru\">", '<html lang="ru" data-google="1">') : loginHtml;
    res.set({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }).send(html);
  });
  // Справка — только администратору (решение владельца 2026-12-21).
  // Прятать вкладку в браузере было бы неправдой: текст Справки лежит в index.html, который
  // получает КАЖДЫЙ, и читается через «просмотр кода» или сохранение страницы. Поэтому раздел
  // ВЫРЕЗАЕТСЯ НА СЕРВЕРЕ: кто не администратор, тот его просто не получает. Это та же граница,
  // что в spec 031 у ответа о состоянии: браузер не может показать то, чего ему не прислали.
  let appHtml = null, appHtmlNoHelp = null;
  const HELP_SECTION = /\n[ \t]*<section id="tab-help"[\s\S]*?<\/section>/;
  const HELP_TAB = /\n[ \t]*<button data-tab="help">[\s\S]*?<\/button>/;
  const pageHtml = (user) => {
    if (appHtml === null) {
      appHtml = readFileSync(join(root, "public", "index.html"), "utf8");
      const cut = appHtml.replace(HELP_SECTION, "").replace(HELP_TAB, "");
      // Вырезание обязано СРАБОТАТЬ. Молча отдать полную страницу — худший исход: запрет
      // выглядел бы выполненным. Если разметка переедет, падает сторож, а не тишина.
      if (cut === appHtml || /tab-help/.test(cut)) throw new Error("index.html: раздел Справки не вырезался — проверьте разметку");
      appHtmlNoHelp = cut;
    }
    return user?.role === "admin" ? appHtml : appHtmlNoHelp;
  };
  const sendPage = (res, user) => res.set({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" }).send(pageHtml(user));
  const pageGuard = async (req, res, next) => {
    const token = readCookie(req);
    try { const s = token && (await sessions.resolveSession(token)); if (s) return sendPage(res, s.user); }
    catch { return next(); } // хранилище недоступно — отдаём приложение, оно объяснит само
    const back = req.originalUrl.startsWith("/index.html") ? "/" + req.originalUrl.slice("/index.html".length) : req.originalUrl;
    res.set("Cache-Control", "no-store").redirect(302, "/login.html?next=" + encodeURIComponent(back));
  };
  app.get("/", pageGuard); app.get("/index.html", pageGuard);
  app.use("/vendor", express.static(join(root, "public", "vendor"), { maxAge: "7d", immutable: false, etag: true }));
  const noCache = { etag: true, lastModified: true, setHeaders: (res) => res.set("Cache-Control", "no-cache") };
  app.use("/shared", express.static(join(root, "shared"), { extensions: ["js"], ...noCache }));
  app.use(express.static(join(root, "public"), noCache));
  app.use((req, res) => res.status(404).json({ error: "not_found" }));
  // Единая обработка ошибок: ошибки логики → их код; хранилище недоступно → 503; остальное → 500 без деталей.
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    if (res.headersSent) return;
    if (err instanceof UserError) { if (err.retryAfter) res.set("Retry-After", String(err.retryAfter)); return res.status(err.status).json({ error: err.code, message: err.message, ...(err.extra || {}) }); }
    // Причина почти всегда одна и та же, и молчать о ней — значит заставить человека гадать.
    if (err?.type === "entity.too.large") return res.status(413).json({ error: "too_large", message: "Отчёты в сумме слишком велики для одного анализа. Больше всего места занимает выгрузка Cerebro — уменьшите её или разнесите ниши POE по нескольким анализам" });
    if (err?.type === "entity.parse.failed" || err instanceof SyntaxError) return res.status(400).json({ error: "bad_json", message: "Некорректный JSON" });
    if (isStorageError(err)) { log("error", "storage unavailable", { code: err.code, message: err.message, path: req.path }); return res.status(503).json({ error: "storage_unavailable", message: "Хранилище недоступно — изменения не сохранены, повторите через несколько секунд" }); }
    log("error", "unhandled", { path: req.path, message: err?.message, code: err?.code });
    res.status(500).json({ error: "internal", message: "Внутренняя ошибка сервера" });
  });
  return app;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const cfg = configFromEnv();
  if (!cfg.mock && cfg.provider === "anthropic" && !cfg.apiKey) log("warn", "ANTHROPIC_API_KEY не задан — AI-анализ недоступен (MOCK_AI=1 для демо или AI_PROVIDER=openrouter)");
  if (!cfg.mock && cfg.provider === "openrouter" && !cfg.openrouterKey) log("warn", "OPENROUTER_API_KEY не задан — AI-анализ недоступен");
  // Живой ли ключ: мёртвый ключ OpenRouter лечится за минуту, но ищется часами — все задачи просто падают с «неверный API-ключ»
  // (прод 2026-10-20: на Railway лежал удалённый ключ, локально — рабочий; схема строилась на Google AI Studio и никто не замечал).
  if (!cfg.mock && cfg.openrouterKey) {
    fetch("https://openrouter.ai/api/v1/key", { headers: { Authorization: "Bearer " + cfg.openrouterKey } })
      .then(async (r) => { const d = r.ok ? await r.json().catch(() => null) : null;
        if (r.ok) log("info", "ключ OpenRouter принят", { label: d?.data?.label || null, freeTier: d?.data?.is_free_tier ?? null });
        else log("error", "ключ OpenRouter НЕ принят — все задачи через OpenRouter будут падать", { status: r.status, detail: (await r.text().catch(() => "")).slice(0, 120) }); })
      .catch((e) => log("warn", "ключ OpenRouter проверить не удалось", { detail: e?.message }));
  }
  let db;
  try {
    db = await connect(cfg);
    await migrate(db);
  } catch (e) { log("error", "storage init failed", { message: e.message, code: e.code }); process.exit(1); }
  const app = createApp(cfg, { db });
  try {
    const b = await app.locals.users.bootstrapAdmin(cfg);
    if (b.created) log("warn", b.restored ? "admin access restored from env" : "first admin created from env", { login: b.login });
    else if (b.reason === "no_env") log("warn", "в БД нет активного администратора и не заданы ADMIN_LOGIN/ADMIN_PASSWORD — войти некому");
    await app.locals.sessions.purgeExpired();
  } catch (e) { log("error", "bootstrap failed", { message: e.message }); process.exit(1); }
  setInterval(() => app.locals.sessions.purgeExpired().catch(() => {}), 24 * 60 * 60 * 1000).unref();
  // Суточный обход радара (spec 021, D9). Без этой строки таймер существует, но НИКОГДА не запускается,
  // и раздел молча остаётся пустым: «ещё не собирался» выглядело бы как «ничего не выделилось».
  // Запускается ТОЛЬКО здесь, в живом сервере: в тестах обход вызывается явно и в сеть не ходит.
  app.locals.ideas.start();
  const server = app.listen(cfg.port, () => log("info", "listening", { port: cfg.port, storage: db.kind, provider: cfg.mock ? "mock" : cfg.provider, model: cfg.mock ? "mock" : cfg.provider === "openrouter" ? cfg.openrouterModel : cfg.model, effort: cfg.effort }));
  server.keepAliveTimeout = 65_000;
  // Graceful shutdown: при SIGTERM (редеплой) не рвём активные AI-стримы — ждём их до DRAIN_SECONDS
  const DRAIN = Number(process.env.DRAIN_SECONDS) || 300;
  const shutdown = (sig) => {
    if (inflight.draining) return;
    inflight.draining = true;
    log("warn", "shutdown requested", { signal: sig, running: runningCount(), drainSeconds: DRAIN });
    server.close(() => log("info", "listener closed"));
    const t0 = Date.now();
    const tick = setInterval(async () => {
      if (runningCount() <= 0 || Date.now() - t0 > DRAIN * 1000) { clearInterval(tick); log("info", "exit", { running: runningCount(), waitedMs: Date.now() - t0 }); try { await db.close(); } catch {} process.exit(0); }
    }, 500);
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}
