// /api/profile?admin=panel ve /panel sayfası: anahtarsız hiçbir şey okunmaz/yazılmaz,
// panel içeriği herkese açık dosyalarda bulunmaz.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { db, resetDb, invoke } from "./helpers/fakeServices.mjs";

const KEY = "test-admin-key-0123456789abcdef";
const { PANEL_CONTENT_KEY } = await import("../api/_lib/adminPanel.js");
const { default: handler } = await import("../api/profile.js");

const content = {
  updates: [{ id: "u01", title: "Deneme", status: "Canlıda" }],
  installs: [{ date: "2026-11-09", installs: 2, uninstalls: 0 }],
  reviews: [],
};
const call = (method, body, key = KEY) =>
  invoke(handler, { method, body, authorization: key ? `Bearer ${key}` : "", query: { admin: "panel" } });

test("anahtar yoksa ya da yanlışsa okuma ve yazma 401", async () => {
  resetDb();
  delete process.env.ADMIN_STATS_KEY;
  assert.equal((await call("GET")).status, 401);
  process.env.ADMIN_STATS_KEY = KEY;
  for (const k of ["", "yanlis-anahtar-0123456789abcd"]) {
    assert.equal((await call("GET", undefined, k)).status, 401);
    assert.equal((await call("POST", content, k)).status, 401);
  }
  assert.equal((await invoke(handler, { method: "GET", uid: "U1", query: { admin: "panel" } })).status, 401);
  assert.equal(db.has(PANEL_CONTENT_KEY), false);
});

test("içerik yazılır ve sayılarla birlikte okunur", async () => {
  resetDb();
  process.env.ADMIN_STATS_KEY = KEY;
  const empty = await call("GET");
  assert.equal(empty.status, 200);
  assert.equal(empty.body.content, null);
  assert.equal((await call("POST", content)).status, 200);
  const out = await call("GET");
  assert.deepEqual(out.body.content, content);
  assert.equal(out.body.stats.usage.users, 0);
});

test("bozuk ya da çok büyük içerik reddedilir, eskisi kalır", async () => {
  resetDb();
  process.env.ADMIN_STATS_KEY = KEY;
  await call("POST", content);
  assert.equal((await call("POST", { updates: [] })).status, 400);
  assert.equal((await call("POST", { ...content, reviews: ["x"] })).status, 400);
  assert.equal((await call("POST", { ...content, reviews: [{ text: "a".repeat(210_000) }] })).status, 413);
  assert.equal((await call("DELETE")).status, 405);
  assert.deepEqual((await call("GET")).body.content, content);
});

test("/panel sayfası içerik taşımaz ve arama motorlarına kapalı", () => {
  const html = fs.readFileSync(new URL("../public/panel/index.html", import.meta.url), "utf8");
  assert.match(html, /name="robots" content="noindex/);
  assert.equal(fs.existsSync(new URL("../public/panel/data.js", import.meta.url)), false);
  const vercel = JSON.parse(fs.readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
  assert.ok(vercel.rewrites.some((r) => r.source === "/panel" && r.destination === "/panel/index.html"));
});
