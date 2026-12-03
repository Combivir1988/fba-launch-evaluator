// ОТКАЗ ЗАПАСНОЙ МОДЕЛИ НЕ ПОДМЕНЯЕТ СОБОЙ ПРИЧИНУ.
//
// ЖИВОЙ СЛУЧАЙ 2026-12-03, найден владельцем. Он нажал «Разобрать все собранные отзывы» и
// прочитал: «OpenRouter: ключ сервера отклонён — API key expired». Замер показал другое:
// ключ Google AI Studio (а это модель ПО УМОЛЧАНИЮ, и именно она была выбрана) живой и
// отвечает; протух ключ OpenRouter, то есть ЗАПАСНОГО пути. Выбранная модель упёрлась в
// бесплатный лимит — ошибку повторимую, — каскад дошёл до запасной, та отказала насмерть,
// и наверх ушёл ЕЁ отказ. Человека отправили чинить то, что помехой не было.
//
// Комментарий в коде («наверх идёт отказ выбранной модели») обещал верное поведение, а строка
// рядом делала обратное. Этот тест держит обещание кодом.
import test from "node:test";
import assert from "node:assert/strict";
import { openrouterJson } from "../server/openrouter.js";

const CFG = {
  openrouterKey: "k", googleKey: "g",
  openrouterModel: "aistudio/main",
  openrouterModels: ["aistudio/main", "aistudio/spare", "vendor/free-model:free"],
};

/** Подменённый HTTP: каждой модели — свой заранее назначенный ответ. */
function fetchBy(map) {
  return async (url, init) => {
    const body = JSON.parse(init.body);
    const r = map[body.model];
    if (!r) throw new Error("в пробе нет ответа для модели " + body.model);
    return { ok: r.status === 200, status: r.status, text: async () => r.text, json: async () => JSON.parse(r.text) };
  };
}

test("выбранная модель упёрлась в лимит, запасная — протухший ключ: наверх идёт ЛИМИТ", async () => {
  const fetchImpl = fetchBy({
    main: { status: 429, text: '{"error":{"message":"quota"}}' },
    spare: { status: 429, text: '{"error":{"message":"quota"}}' },
    "vendor/free-model:free": { status: 401, text: '{"error":{"message":"API key expired."}}' },
  });
  await assert.rejects(
    () => openrouterJson({ cfg: CFG, model: "aistudio/main", system: "s", user: "u", schema: { type: "object" }, fetchImpl }),
    (e) => {
      assert.equal(e.code, "rate_limited",
        "наверх ушёл отказ ЗАПАСНОЙ модели вместо причины: человека отправят чинить ключ, который ничему не мешал");
      assert.ok(!/ключ сервера отклонён/.test(e.message), "в сообщении не должно быть чужой беды: " + e.message);
      return true;
    });
});

test("насмерть отказала САМА выбранная модель — это и есть ответ, без подмены", async () => {
  const fetchImpl = fetchBy({
    main: { status: 401, text: '{"error":{"message":"API key expired."}}' },
  });
  await assert.rejects(
    () => openrouterJson({ cfg: CFG, model: "aistudio/main", system: "s", user: "u", schema: { type: "object" }, fetchImpl }),
    (e) => {
      assert.equal(e.code, "auth");
      assert.match(e.message, /ключ сервера отклонён/);
      return true;
    });
});

test("запасная модель ответила — ответ принят, и сказано, кто ответил на самом деле", async () => {
  const fetchImpl = fetchBy({
    main: { status: 429, text: '{"error":{"message":"quota"}}' },
    spare: { status: 200, text: JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }) },
  });
  const seen = [];
  const out = await openrouterJson({
    cfg: CFG, model: "aistudio/main", system: "s", user: "u", schema: { type: "object" },
    fetchImpl, onFallback: (x) => seen.push(x),
  });
  assert.deepEqual(out, { ok: true });
  assert.deepEqual(seen, [{ from: "aistudio/main", to: "aistudio/spare" }],
    "таблица не имеет права врать про то, какая модель отвечала");
});
