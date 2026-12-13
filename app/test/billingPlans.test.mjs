// Satın alma ekranının saf mantığı: Play ürünlerini eşleme, deneme, plan değiştirme.
import test from "node:test";
import assert from "node:assert/strict";
import { indexProducts, productFor, trialDays, listPrice, fullPrice, planChange, isCurrentPlan, purchaseErrorKind, basePlanOption, yearlySaving } from "../src/billingPlans.js";
import { ALL_PRODUCT_IDS, LIST_PRICES_TRY, parseProductId } from "../shared/plans.js";
import { STRINGS_FOR_TEST } from "./helpers/i18nStrings.mjs";

function playProducts({ trial = true } = {}) {
  return ALL_PRODUCT_IDS.flatMap((id) =>
    ["monthly", "yearly"].map((period) => {
      const { seats } = parseProductId(id);
      const price = LIST_PRICES_TRY[period][seats] / 100;
      const full = { price: { formatted: `₺${price}` } };
      const base = { id: period, isBasePlan: true, fullPricePhase: full, freePhase: null };
      const offer = { id: `${period}:trial`, isBasePlan: false, fullPricePhase: full, freePhase: { billingPeriod: { unit: "DAY", value: 3 } } };
      const withTrial = trial && period === "yearly";
      return { identifier: `${id}:${period}`, price, priceString: "x", defaultOption: withTrial ? offer : base, subscriptionOptions: withTrial ? [base, offer] : [base] };
    })
  );
}
const index = indexProducts(playProducts());
const own = (productId, period) => ({ source: "own", store: "play_store", productId, period });

test("12 plan eşlenir; yabancı ürün ve bozuk yanıt yok sayılır", () => {
  assert.equal(Object.keys(index).length, 12);
  assert.equal(productFor(index, "family", 4, "yearly").price, 4499.99);
  assert.equal(productFor(index, "family", 7, "yearly"), null);
  assert.deepEqual(indexProducts(null), {});
  assert.deepEqual(indexProducts([{ identifier: "baska:monthly" }]), {});
});

test("liste fiyatları kararlaştırılan tabloyla aynı", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((n) => LIST_PRICES_TRY.monthly[n]), [14999, 24999, 34999, 44999, 49999, 54999]);
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((n) => LIST_PRICES_TRY.yearly[n]), [149999, 249999, 349999, 449999, 499999, 549999]);
  assert.equal(listPrice("individual", 1, "yearly"), "₺1.499,99");
  assert.equal(listPrice("family", 2, "monthly"), "₺249,99");
});

test("deneme yalnızca Play teklif ediyorsa gösterilir; fiyat denemesiz tam fiyattır", () => {
  assert.equal(trialDays(productFor(index, "individual", 1, "yearly")), 3);
  assert.equal(trialDays(productFor(index, "individual", 1, "monthly")), 0);
  assert.equal(trialDays(productFor(indexProducts(playProducts({ trial: false })), "individual", 1, "yearly")), 0);
  assert.equal(fullPrice(productFor(index, "individual", 1, "yearly")), "₺1499.99");
  assert.equal(basePlanOption(productFor(index, "individual", 1, "yearly")).id, "yearly");
});

test("yıllık indirim yüzdesi iki fiyattan hesaplanır; fiyat yoksa gösterilmez", () => {
  assert.deepEqual(yearlySaving(null, "individual", 1), { months: 2, amount: "₺299,89" });
  for (const seats of [2, 3, 4, 5, 6]) assert.equal(yearlySaving(null, "family", seats).months, 2);
  assert.equal(yearlySaving(index, "individual", 1).months, 2);
  assert.equal(yearlySaving({}, "family", 6), null);
});

test("plan değiştirme: artış hemen (fark alınır), azalış ve aylık→yıllık dönem sonunda", () => {
  const mode = (current, next) => planChange(current, index, next)?.replacementMode;
  assert.equal(mode(own("tk_plus_family_3", "monthly"), { plan: "family", seats: 4, period: "monthly" }), "CHARGE_PRORATED_PRICE");
  assert.equal(mode(own("tk_plus_family_4", "monthly"), { plan: "family", seats: 3, period: "monthly" }), "DEFERRED");
  assert.equal(mode(own("tk_plus_individual", "yearly"), { plan: "family", seats: 2, period: "yearly" }), "CHARGE_PRORATED_PRICE");
  assert.equal(mode(own("tk_plus_individual", "monthly"), { plan: "individual", seats: 1, period: "yearly" }), "DEFERRED");
  assert.equal(planChange(null, index, { plan: "individual", seats: 1, period: "yearly" }), null);
  assert.equal(planChange({ source: "family" }, index, { plan: "individual", seats: 1, period: "yearly" }), null);
  assert.equal(isCurrentPlan(own("tk_plus_family_3", "yearly"), { plan: "family", seats: 3, period: "yearly" }), true);
  assert.equal(isCurrentPlan(own("tk_plus_family_3", "yearly"), { plan: "family", seats: 3, period: "monthly" }), false);
});

test("satın alma hataları ayrışır ve her birinin iki dilde metni var", () => {
  const kinds = { 1: "cancelled", 20: "pending", 6: "alreadyOwned", 7: "otherAccount", 13: "otherAccount", 40: "otherAccount", 10: "network", 35: "network", 2: "failed" };
  for (const [code, kind] of Object.entries(kinds)) assert.equal(purchaseErrorKind({ code }), kind);
  assert.equal(purchaseErrorKind(new Error("x")), "failed");
  for (const kind of new Set(Object.values(kinds))) {
    if (kind !== "cancelled") assert.equal(STRINGS_FOR_TEST.filter((k) => k === `plusModal.error.${kind}`).length, 2, kind);
  }
});

test("yeni ekranların kullandığı bütün metin anahtarları TR ve EN'de var", async () => {
  const { readFile } = await import("node:fs/promises");
  const sources = await Promise.all(["src/PlusPlans.jsx", "src/App.jsx", "src/apiErrors.js"].map((f) => readFile(new URL(`../${f}`, import.meta.url), "utf8")));
  const used = new Set(sources.join("\n").match(/"(?:plusModal|families|account)\.[A-Za-z.]+"/g).map((k) => k.slice(1, -1)));
  for (const key of used) assert.equal(STRINGS_FOR_TEST.filter((k) => k === key).length, 2, key);
});
