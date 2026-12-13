// Plus aboneliği: RevenueCat eşitlemesi, webhook, bireysel ve aile planı, kişi
// sınırı. Test modu KAPALI: profildeki isPlus bayrağı burada hiçbir şey açmaz.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { setRoutes, invoke, resetDb, json, db, calls } from "./helpers/fakeServices.mjs";

process.env.PLUS_TEST_MODE = "0";
process.env.REVENUECAT_SECRET_KEY = "rc-secret";
process.env.REVENUECAT_WEBHOOK_AUTH = "hook-secret";
{
  const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  process.env.FIREBASE_SERVICE_ACCOUNT_KEY = JSON.stringify({ client_email: "t@t.test", project_id: "tarif-kutusu", private_key: privateKey.export({ format: "pem", type: "pkcs8" }) });
}

const { default: families } = await import("../api/families.js");
const { default: profileHandler } = await import("../api/profile.js");
const { default: dataHandler } = await import("../api/data.js");
const { getProfile } = await import("../api/_lib/profile.js");
const { deleteAccount } = await import("../api/_lib/accountDeletion.js");
const { parseSubscriber, syncSubscription, isSubscriptionActive, coveredMembers, __setBillingClockForTests, RENEWAL_LEEWAY_MS } = await import("../api/_lib/subscription.js");
const { parseProductId, productIdFor, ALL_PRODUCT_IDS, LIST_PRICES_TRY } = await import("../shared/plans.js");

const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();
let store; // uid -> { subscriptions, entitlements } : RevenueCat'in "gerçeği"
let rcDown;

function reset() {
  resetDb();
  __setBillingClockForTests(null);
  store = {};
  rcDown = false;
  setRoutes([
    ["https://api.revenuecat.com/v1/subscribers/", (url, init) => {
      assert.equal(init.headers.Authorization, "Bearer rc-secret");
      if (rcDown) return json(500, {});
      const uid = decodeURIComponent(url.split("/").pop());
      if (init.method === "DELETE") {
        delete store[uid];
        return json(200, { deleted: true });
      }
      return json(200, { subscriber: store[uid] || { subscriptions: {}, entitlements: {} } });
    }],
    ["https://oauth2.googleapis.com/token", () => json(200, { access_token: "x", expires_in: 3600 })],
    ["https://", () => json(200, {})],
  ]);
}

const subscription = (over = {}) => ({
  expires_date: iso(Date.now() + 30 * DAY), grace_period_expires_date: null, unsubscribe_detected_at: null, billing_issues_detected_at: null,
  refunded_at: null, is_sandbox: false, period_type: "normal", store: "play_store", product_plan_identifier: "monthly", ...over,
});
const buy = (uid, product, over) => (store[uid] = { subscriptions: { [product]: subscription(over) }, entitlements: {} });
const sync = (uid) => invoke(profileHandler, { uid, body: { action: "syncSubscription" } });
const post = (uid, body) => invoke(families, { uid, body });
const list = (uid) => invoke(families, { method: "GET", uid });
const isPlus = async (uid) => (await getProfile(uid)).isPlus;
const details = async (uid) => (await invoke(profileHandler, { method: "GET", uid })).body.plus;
const hook = (event, authorization = "hook-secret") => invoke(profileHandler, { authorization, query: { billing: "webhook" }, body: { event } });

async function familyPlanOf(uid, seats) {
  buy(uid, `tk_plus_family_${seats}`);
  assert.equal((await sync(uid)).status, 200);
  const r = await post(uid, { action: "setupPlan", name: "Bizim Ev", memberName: uid });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}
let joined = 1000;
async function join(uid, code, famId) {
  const r = await post(uid, { action: "join", code, memberName: uid });
  if (r.status === 200) {
    const key = `family:${famId}:members`;
    const m = JSON.parse(db.get(key));
    m[uid].joinedAt = Date.now() + (joined += 1000);
    db.set(key, JSON.stringify(m));
  }
  return r;
}

test("plan kimlikleri: 6 ürün, gidiş-dönüş çevrim, yabancı ürün tanınmaz; liste fiyatları eksiksiz", () => {
  assert.equal(ALL_PRODUCT_IDS.length, 6);
  for (const id of ALL_PRODUCT_IDS) {
    const p = parseProductId(`${id}:yearly`);
    assert.equal(productIdFor(p.plan, p.seats), id);
    assert.equal(p.period, "yearly");
    assert.equal(LIST_PRICES_TRY.yearly[p.seats] > LIST_PRICES_TRY.monthly[p.seats], true);
  }
  for (const bad of ["tk_plus_family_7", "tk_plus_family_1", "tk_plus_family_x", "other", null]) assert.equal(parseProductId(bad), null);
});

test("bedava Plus kapalı: POST isPlus 403; profildeki eski bayrak Plus vermez", async () => {
  reset();
  const r = await invoke(profileHandler, { uid: "A", body: { isPlus: true } });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, "plus_purchase_required");
  db.set("user:A:profile", JSON.stringify({ isPlus: true, families: [] }));
  assert.equal(await isPlus("A"), false);
});

test("test modu production'da açılamaz", async () => {
  reset();
  process.env.PLUS_TEST_MODE = "1";
  process.env.VERCEL_ENV = "production";
  try {
    assert.equal((await invoke(profileHandler, { uid: "A", body: { isPlus: true } })).status, 403);
  } finally {
    process.env.PLUS_TEST_MODE = "0";
    delete process.env.VERCEL_ENV;
  }
});

test("satın alma: eşitleme RevenueCat'ten okur; abonelik yoksa istemci Plus açamaz", async () => {
  reset();
  assert.equal((await sync("A")).body.isPlus, false);
  buy("A", "tk_plus_individual", { period_type: "trial", product_plan_identifier: "yearly" });
  const r = await sync("A");
  assert.equal(r.body.isPlus, true);
  assert.equal(r.body.plus.plan, "individual");
  assert.equal(r.body.plus.period, "yearly");
  assert.equal(r.body.plus.trial, true);
  assert.equal(await isPlus("A"), true);
});

test("RevenueCat'e ulaşılamazsa 502; kayıtlı abonelik bozulmaz", async () => {
  reset();
  buy("A", "tk_plus_individual");
  await sync("A");
  rcDown = true;
  assert.equal((await sync("A")).status, 502);
  assert.equal(await isPlus("A"), true);
});

test("ayrıştırma: iptal dönem sonuna kadar etkin; iade ve Test Store geçersiz; ek süre sayılır; en büyük plan seçilir", () => {
  const now = Date.now();
  const parse = (subs, entitlements = {}) => parseSubscriber({ subscriber: { subscriptions: subs, entitlements } }, now);
  const cancelled = parse({ tk_plus_individual: subscription({ unsubscribe_detected_at: iso(now - 1) }) });
  assert.equal(cancelled.willRenew, false);
  assert.equal(isSubscriptionActive(cancelled, now), true);
  assert.equal(isSubscriptionActive(cancelled, cancelled.expiresAt + 1), false);
  assert.equal(parse({ tk_plus_individual: subscription({ refunded_at: iso(now) }) }).plan, null);
  assert.equal(parse({ tk_plus_individual: subscription({ store: "test_store" }) }).plan, null);
  const grace = parse({ tk_plus_individual: subscription({ expires_date: iso(now - DAY), grace_period_expires_date: iso(now + DAY), billing_issues_detected_at: iso(now - DAY) }) });
  assert.equal(isSubscriptionActive(grace, now), true);
  const both = parse({ tk_plus_individual: subscription({ expires_date: iso(now + 300 * DAY) }), tk_plus_family_3: subscription() });
  assert.equal(both.seats, 3);
  const stale = parse({ tk_plus_family_6: subscription({ expires_date: iso(now - 9 * DAY) }), tk_plus_individual: subscription() });
  assert.equal(stale.plan, "individual");
  const gift = parse({ rc_promo_x: subscription({ store: "promotional" }) }, { tarif_kutusu_plus: { product_identifier: "rc_promo_x", expires_date: iso(now + DAY) } });
  assert.equal(gift.plan, "individual");
  assert.throws(() => parseSubscriber({}), /okunamadı/);
});

test("yenileme payı: yenilenecek abonelikte 6 saat; sandbox'ta yok", () => {
  const now = Date.now();
  const rec = { plan: "individual", expiresAt: now - 1000, willRenew: true, sandbox: false };
  assert.equal(isSubscriptionActive(rec, now), true);
  assert.equal(isSubscriptionActive(rec, now + RENEWAL_LEEWAY_MS), false);
  assert.equal(isSubscriptionActive({ ...rec, sandbox: true }, now), false);
});

test("webhook: yanlış anahtar 401, anahtar tanımsızsa 503; içerik değil RevenueCat durumu esas", async () => {
  reset();
  assert.equal((await hook({ type: "INITIAL_PURCHASE", app_user_id: "A" }, "wrong")).status, 401);
  // Abonelik gerçekte yok: olay "satın alındı" dese de Plus açılmaz.
  assert.equal((await hook({ type: "INITIAL_PURCHASE", app_user_id: "A", product_id: "tk_plus_family_6" })).status, 200);
  assert.equal(await isPlus("A"), false);
  buy("A", "tk_plus_individual");
  await hook({ type: "INITIAL_PURCHASE", app_user_id: "A" });
  assert.equal(await isPlus("A"), true);
  calls.length = 0;
  assert.equal((await hook({ type: "TEST", app_user_id: "X" })).status, 200);
  assert.equal((await hook({ type: "RENEWAL", app_user_id: "$RCAnonymousID:abc" })).status, 200);
  assert.equal(calls.length, 0);
  delete process.env.REVENUECAT_WEBHOOK_AUTH;
  try {
    assert.equal((await hook({ type: "TEST" }, "")).status, 503);
  } finally {
    process.env.REVENUECAT_WEBHOOK_AUTH = "hook-secret";
  }
});

test("webhook: eşitleme başarısızsa 502 (RevenueCat tekrar dener); TRANSFER iki hesabı da günceller", async () => {
  reset();
  buy("A", "tk_plus_individual");
  await sync("A");
  store.B = store.A;
  delete store.A;
  rcDown = true;
  assert.equal((await hook({ type: "TRANSFER", transferred_from: ["A"], transferred_to: ["B"] })).status, 502);
  rcDown = false;
  assert.equal((await hook({ type: "TRANSFER", transferred_from: ["A"], transferred_to: ["B"] })).status, 200);
  assert.equal(await isPlus("A"), false);
  assert.equal(await isPlus("B"), true);
});

test("eşzamanlı eşitleme: önce başlayan eski yanıt yeni durumu ezmez", async () => {
  reset();
  buy("A", "tk_plus_individual");
  __setBillingClockForTests(() => 2_000);
  await syncSubscription("A");
  store = {};
  __setBillingClockForTests(() => 1_000);
  await syncSubscription("A");
  assert.equal(JSON.parse(db.get("user:A:subscription")).plan, "individual");
});

test("kaçan webhook: süresi dolmuş kayıt uygulama açılınca yeniden sorulur", async () => {
  reset();
  buy("A", "tk_plus_individual", { expires_date: iso(Date.now() + DAY) });
  await sync("A");
  buy("A", "tk_plus_individual", { expires_date: iso(Date.now() + 31 * DAY) });
  __setBillingClockForTests(() => Date.now() + 2 * DAY);
  assert.equal(await isPlus("A"), false);
  assert.equal((await details("A")).source, "own");
  assert.equal(await isPlus("A"), true);
});

test("bireysel plan: aile kurar; Plus'sız kişi katılamaz, kendi Plus'ı olan katılır", async () => {
  reset();
  buy("A", "tk_plus_individual");
  await sync("A");
  const fam = (await post("A", { action: "create", name: "Ev" })).body;
  assert.equal(fam.plan, undefined);
  assert.equal((await join("B", fam.inviteCode, fam.id)).status, 403);
  buy("B", "tk_plus_individual");
  await sync("B");
  assert.equal((await join("B", fam.inviteCode, fam.id)).status, 200);
});

test("aile planı: aile hazır kurulur (tekrar çağrı aynı aile); üye ödemeden katılır, Plus'ı açılır", async () => {
  reset();
  buy("A", "tk_plus_family_3");
  const before = (await sync("A")).body.plus;
  assert.deepEqual([before.needsFamily, before.firstSetup], [true, true]);
  const fam = await familyPlanOf("A", 3);
  assert.deepEqual(fam.plan, { seats: 3, mine: true });
  assert.equal(fam.name, "Bizim Ev");
  assert.equal((await post("A", { action: "setupPlan" })).body.id, fam.id);
  assert.equal((await details("A")).needsFamily, false);
  assert.equal((await join("B", fam.inviteCode, fam.id)).status, 200);
  assert.equal(await isPlus("B"), true);
  assert.deepEqual(await details("B"), { source: "family", familyId: fam.id, seats: 3 });
  const read = await invoke(dataHandler, { method: "GET", uid: "B", query: { bucket: "recipes", scope: "family", familyId: fam.id } });
  assert.equal(read.status, 200);
});

test("kişi sınırı: dolu aileye katılınamaz; son yeri aynı anda iki kişi alamaz", async () => {
  reset();
  const fam = await familyPlanOf("A", 2);
  const results = await Promise.all([join("B", fam.inviteCode, fam.id), join("C", fam.inviteCode, fam.id)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.equal(results.find((r) => r.status === 409).body.code, "family_full");
  assert.equal(Object.keys(JSON.parse(db.get(`family:${fam.id}:members`))).length, 2);
});

test("reis iptal edip süre bitince üyelerin Plus'ı kapanır, aile ve üyelik durur; yenileyince geri gelir", async () => {
  reset();
  const fam = await familyPlanOf("A", 4);
  await join("B", fam.inviteCode, fam.id);
  buy("A", "tk_plus_family_4", { expires_date: iso(Date.now() - DAY), unsubscribe_detected_at: iso(Date.now() - 2 * DAY) });
  await hook({ type: "EXPIRATION", app_user_id: "A" });
  assert.equal(await isPlus("B"), false);
  assert.equal((await list("B")).body.families[0].membership, "locked");
  buy("A", "tk_plus_family_4");
  await hook({ type: "RENEWAL", app_user_id: "A" });
  assert.equal(await isPlus("B"), true);
  assert.equal((await list("B")).body.families[0].membership, "verified");
});

test("plan küçülürse en son katılan kapsam dışı kalır ama aileden çıkarılmaz", async () => {
  reset();
  const fam = await familyPlanOf("A", 3);
  await join("B", fam.inviteCode, fam.id);
  await join("C", fam.inviteCode, fam.id);
  buy("A", "tk_plus_family_2");
  await sync("A");
  assert.equal(await isPlus("B"), true);
  assert.equal(await isPlus("C"), false);
  const mine = (await list("A")).body.families[0];
  assert.deepEqual(mine.members.filter((m) => m.overSeats).map((m) => m.uid), ["C"]);
  assert.deepEqual(coveredMembers({ P: { joinedAt: 9 }, X: { joinedAt: 2 }, Y: { joinedAt: 1 } }, "P", 2), ["P", "Y"]);
});

test("plan tek aileyi kapsar: reisin ikinci ailesine katılan kendi Plus'ını ister", async () => {
  reset();
  await familyPlanOf("A", 6);
  const second = (await post("A", { action: "create", name: "İkinci" })).body;
  assert.equal(second.plan, undefined);
  assert.equal((await join("B", second.inviteCode, second.id)).status, 403);
});

test("var olan aile: tek ailenin reisiyse plan ona bağlanır; iki ailenin reisiyse seçtirir", async () => {
  reset();
  buy("A", "tk_plus_individual");
  await sync("A");
  const one = (await post("A", { action: "create", name: "Bir" })).body;
  const two = (await post("A", { action: "create", name: "İki" })).body;
  buy("A", "tk_plus_family_4");
  await sync("A");
  const ask = await post("A", { action: "setupPlan" });
  assert.deepEqual([ask.status, ask.body.code], [409, "choose_family"]);
  assert.equal((await post("A", { action: "setupPlan", familyId: "baska" })).status, 403);
  assert.equal((await post("A", { action: "setupPlan", familyId: two.id })).body.plan.seats, 4);
  // Planı başka ailesine taşıyınca eskisi kapsam dışı kalır.
  await post("A", { action: "setupPlan", familyId: one.id });
  const fams = (await list("A")).body.families;
  assert.deepEqual(fams.map((f) => !!f.plan), [true, false]);
});

test("aile planı olmayan setupPlan yapamaz", async () => {
  reset();
  buy("A", "tk_plus_individual");
  await sync("A");
  assert.equal((await post("A", { action: "setupPlan" })).body.code, "no_family_plan");
});

test("ödeyen reis: sahiplik devredilemez; ayrılma açık onay ister, sonra üyelerin Plus'ı kapanır", async () => {
  reset();
  const fam = await familyPlanOf("A", 3);
  await join("B", fam.inviteCode, fam.id);
  assert.equal((await post("A", { action: "transfer", familyId: fam.id, memberUid: "B" })).body.code, "plan_owner");
  assert.equal((await post("A", { action: "leave", familyId: fam.id })).body.code, "plan_owner_leave");
  assert.equal((await post("A", { action: "leave", familyId: fam.id, confirmPlanDetach: true })).status, 200);
  assert.equal(await isPlus("B"), false);
  const d = await details("A");
  assert.deepEqual([d.needsFamily, d.firstSetup], [true, false]);
  // Yeni kurduğu aile plana kendiliğinden bağlanır.
  assert.equal((await post("A", { action: "create", name: "Yeni" })).body.plan.seats, 3);
});

test("hesap silme: abonelik kaydı gider, RevenueCat kaydı silinir, geç webhook kaydı geri getirmez", async () => {
  reset();
  buy("A", "tk_plus_individual");
  await sync("A");
  await deleteAccount("A");
  assert.equal(calls.some((c) => c.init.method === "DELETE" && c.url.endsWith("/subscribers/A")), true);
  buy("A", "tk_plus_individual");
  db.delete("deleted-account:A"); // 24 saatlik işaret dolmuş olsun
  await hook({ type: "RENEWAL", app_user_id: "A" });
  assert.equal([...db.keys()].some((k) => k.startsWith("user:A:")), false);
});

test("eşitleme sınırı: 10 dakikada 20'den sonra 429", async () => {
  reset();
  for (let i = 0; i < 20; i++) assert.equal((await sync("A")).status, 200);
  assert.equal((await sync("A")).status, 429);
});
