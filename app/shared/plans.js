// Plus abonelik planları - istemci ve sunucu aynı tanımı okur.
//
// Google Play'de "kişi başı" abonelik yok; her kişi sayısı ayrı bir abonelik
// ürünü, aylık/yıllık ise o ürünün temel planıdır (base plan):
//   tk_plus_individual           monthly | yearly
//   tk_plus_family_2 … _6        monthly | yearly
// Kimlikler Play Console'da oluşturulduktan sonra DEĞİŞTİRİLEMEZ.
// Yıllık temel planlarda 3 günlük ücretsiz deneme teklifi (offer) Play'de tanımlanır.

export const PLUS_ENTITLEMENT = "tarif_kutusu_plus"; // RevenueCat'teki hak kimliği
export const PERIODS = ["monthly", "yearly"];
export const MIN_FAMILY_SEATS = 2;
export const MAX_FAMILY_SEATS = 6; // aile reisi dahil

const INDIVIDUAL_ID = "tk_plus_individual";
const FAMILY_PREFIX = "tk_plus_family_";

export function productIdFor(plan, seats) {
  if (plan === "individual") return INDIVIDUAL_ID;
  if (plan === "family" && Number.isInteger(seats) && seats >= MIN_FAMILY_SEATS && seats <= MAX_FAMILY_SEATS) return `${FAMILY_PREFIX}${seats}`;
  return null;
}

export const ALL_PRODUCT_IDS = [
  INDIVIDUAL_ID,
  ...Array.from({ length: MAX_FAMILY_SEATS - MIN_FAMILY_SEATS + 1 }, (_, i) => `${FAMILY_PREFIX}${MIN_FAMILY_SEATS + i}`),
];

// "tk_plus_family_4" ya da "tk_plus_family_4:yearly" → { plan, seats, period }.
// Bizim ürünümüz değilse null.
export function parseProductId(id, basePlan) {
  if (typeof id !== "string") return null;
  const [product, inlineBase] = id.split(":");
  const base = inlineBase || basePlan;
  const period = PERIODS.includes(base) ? base : null;
  if (product === INDIVIDUAL_ID) return { productId: product, plan: "individual", seats: 1, period };
  if (!ALL_PRODUCT_IDS.includes(product)) return null;
  return { productId: product, plan: "family", seats: Number(product.slice(FAMILY_PREFIX.length)), period };
}

// Yalnızca mağazaya ulaşılamayan ortamda (web, eski APK) gösterilen TL liste
// fiyatları (kuruş). Uygulamada fiyat her zaman Google Play'den okunur.
export const LIST_PRICES_TRY = {
  monthly: { 1: 14999, 2: 24999, 3: 34999, 4: 44999, 5: 49999, 6: 54999 },
  yearly: { 1: 149999, 2: 249999, 3: 349999, 4: 449999, 5: 499999, 6: 549999 },
};
