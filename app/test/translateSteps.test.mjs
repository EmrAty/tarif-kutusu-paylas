// Tarif çevirisinde tek bir adımın asıl dilde kalması (24 Aralık 2026 telefon testi).
import test from "node:test";
import assert from "node:assert/strict";
import { setRoutes, invoke, resetDb, json, db } from "./helpers/fakeServices.mjs";

const { default: translate, untranslatedSteps, validateTranslation } = await import("../api/translate-recipe.js");
const { sameProseNumbers } = await import("../shared/recipeLocales.js");
const ANTHROPIC = "https://api.anthropic.com/v1/messages";

test("adımda sayı denetimi: anlam aynıysa kabul", () => {
  for (const [src, tr] of [
    ["1 su bardağı süt ekleyin.", "Add 1 glass (200 ml) of milk."],
    ["180 derecede 20 dakika pişirin.", "Bake for 20 minutes at 180 degrees."],
    ["1/2 çay kaşığı tuz ekleyin.", "Add ½ tsp salt."],
    ["1 1/2 su bardağı un, 2 yumurta", "1½ glasses (200 ml) flour, 2 eggs"],
    ["1,5 litre su", "1.5 liters of water"],
    ["İki dakika kavurun.", "Sauté for 2 minutes."],
    ["2 dakika kavurun.", "Sauté for two minutes."],
    ["Yarım bardak su", "0.5 glass of water"],
    ["10-12 dakika bekletin.", "Let rest for 10–12 minutes."],
    ["Bir kaseye alın.", "Transfer to a bowl."],
  ]) assert.ok(sameProseNumbers(src, tr), `${src} -> ${tr}`);
});

test("adımda sayı denetimi: değişen, eklenen ya da kaybolan sayı reddedilir", () => {
  for (const [src, tr] of [
    ["180 derecede 20 dakika pişirin.", "Bake at 200 degrees for 20 minutes."],
    ["180 derecede pişirin.", "Bake at 180 degrees (356 °F)."],
    ["10 dakika pişirin.", "Cook on low heat."],
    ["20 dakika bekletin.", "Let it rest."],
    ["Biraz su ekleyin.", "Add 100 g water."],
    ["1/2 kaşık", "1/4 spoon"],
    ["2 yumurta, 2 kaşık un", "2 eggs, flour"],
  ]) assert.ok(!sameProseNumbers(src, tr), `${src} -> ${tr}`);
});

const RECIPE = { id: "r1", title: "Kek", ingredients: [{ name: "Süt", amount: "1 su bardağı" }], instructions: ["Fırını 180 dereceye ısıtın.", "1 su bardağı süt ekleyin.", "Yarım saat dinlendirin."], assumptions: "" };
const EN = { title: "Cake", ingredients: [{ name: "Milk", amount: "1 glass (200 ml)" }], assumptions: "", servings_note: "" };
const FIRST = ["Preheat the oven to 180 degrees.", "Add 1 glass (200 ml) of milk.", "Let it rest for 30 minutes."];
const reply = (o) => json(200, { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(o) }], usage: { output_tokens: 1 } });
const run = (uid) => invoke(translate, { uid, body: { recipeId: "r1", scope: "personal", target: "en" } });
async function setup(uid, second) {
  await resetDb();
  db.set(`user:${uid}:recipes`, JSON.stringify([RECIPE]));
  const bodies = [];
  setRoutes([[ANTHROPIC, (_u, init) => {
    bodies.push(JSON.parse(init.body));
    return bodies.length === 1 ? reply({ ...EN, instructions: FIRST }) : second();
  }]]);
  return bodies;
}

test("reddedilen adım yalnız kendisi yeniden çevrilir ve sonuç saklanır", async () => {
  const bodies = await setup("TS1", () => reply({ title: "", ingredients: [], instructions: ["Let it rest for half an hour."], assumptions: "", servings_note: "" }));
  const r = await run("TS1");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.translation.instructions, [FIRST[0], FIRST[1], "Let it rest for half an hour."]);
  assert.equal(bodies.length, 2);
  const asked = bodies[1].messages[0].content[0].text;
  assert.ok(asked.includes("Yarım saat") && !asked.includes("Fırını"));
  const again = await run("TS1");
  assert.equal(again.body.cached, true);
  assert.deepEqual(again.body.translation, r.body.translation);
  assert.equal(bodies.length, 2);
});

test("ikinci deneme hata verirse ya da sayı yine yanlışsa ilk sonuç kullanılır", async () => {
  for (const second of [
    () => json(500, { error: "x" }),
    () => reply({ title: "", ingredients: [], instructions: ["Let it rest for 45 minutes."], assumptions: "", servings_note: "" }),
  ]) {
    const bodies = await setup("TS2", second);
    const r = await run("TS2");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.translation.instructions, [FIRST[0], FIRST[1], RECIPE.instructions[2]]);
    assert.equal(bodies.length, 2);
  }
});

test("modelin hiç çevirmediği adım da bulunur; tek kelimelik adım sayılmaz", () => {
  const payload = { title: "", ingredients: [], instructions: ["Sosu iyice karıştırın.", "Servis"], assumptions: "", servings_note: "" };
  const out = validateTranslation(payload, { ...payload });
  assert.deepEqual(untranslatedSteps(payload, out), [0]);
});
