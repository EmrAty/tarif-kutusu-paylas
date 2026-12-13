// Satın alma ekranının saf (React'siz, eklentisiz) mantığı.
import { productIdFor, parseProductId, LIST_PRICES_TRY } from "../shared/plans.js";

// Google Play ürünleri "abonelik:temelPlan" kimliğiyle gelir.
export function indexProducts(products) {
  const index = {};
  for (const product of Array.isArray(products) ? products : []) {
    const base = product?.defaultOption?.id?.split(":")[0];
    const p = parseProductId(product?.identifier, base);
    if (p?.period) index[`${p.productId}:${p.period}`] = product;
  }
  return index;
}

export function productFor(index, plan, seats, period) {
  return index?.[`${productIdFor(plan, seats)}:${period}`] || null;
}

// Mağaza, bu kullanıcının hakkı varsa ücretsiz denemeyi varsayılan seçeneğe koyar.
export function trialDays(product) {
  const period = product?.defaultOption?.freePhase?.billingPeriod;
  if (!period || !Number.isFinite(period.value)) return 0;
  return { DAY: 1, WEEK: 7, MONTH: 30, YEAR: 365 }[period.unit] * period.value || 0;
}

export function listPrice(plan, seats, period) {
  const amount = LIST_PRICES_TRY[period]?.[plan === "individual" ? 1 : seats];
  return amount ? `₺${(amount / 100).toLocaleString("tr-TR", { minimumFractionDigits: 2 })}` : "";
}

// Denemesiz, tam dönem fiyatı (Play'in biçimlendirdiği metin).
export function fullPrice(product) {
  return product?.defaultOption?.fullPricePhase?.price?.formatted || product?.priceString || "";
}

// Yıllık ödemenin 12 aylık ödemeye göre kazancı: kaç ay bedavaya geldiği ve
// tutarı ("₺299,89"). Fiyat bilinmiyorsa ya da kazanç yoksa null.
export function yearlySaving(index, plan, seats) {
  const key = plan === "individual" ? 1 : seats;
  const product = (period) => productFor(index, plan, seats, period);
  const price = (period) => (index ? product(period)?.price : LIST_PRICES_TRY[period][key] / 100);
  const [month, year] = [price("monthly"), price("yearly")];
  if (!(month > 0) || !(year > 0) || year >= month * 12) return null;
  const amount = month * 12 - year;
  const currency = (index && product("yearly").currencyCode) || "TRY";
  return {
    // 149,99 × 12 − 1.499,99 tam 2 ay değil 1,999 ay eder; küçük pay bunun için.
    months: Math.floor(amount / month + 0.01),
    amount: new Intl.NumberFormat("tr-TR", { style: "currency", currency }).format(amount),
  };
}

// Plan değiştirirken deneme teklifi değil, düz temel plan alınır.
export function basePlanOption(product) {
  return (product?.subscriptionOptions || []).find((o) => o.isBasePlan) || null;
}

const monthly = (product, period) => product.price / (period === "yearly" ? 12 : 1);

// Plan değiştirme: birim süre fiyatı artıyorsa hemen geçerli olur ve yalnızca
// fark alınır; azalıyorsa (kişi azaltma, aylıktan yıllığa geçiş) dönem sonunda.
// Google Play "farkı al" yöntemini yalnızca birim fiyat artarken kabul eder.
export function planChange(current, index, next) {
  if (current?.source !== "own" || current.store !== "play_store" || !current.productId) return null;
  const oldProduct = index?.[`${current.productId}:${current.period}`];
  const newProduct = productFor(index, next.plan, next.seats, next.period);
  const upgrade = !!oldProduct && !!newProduct && monthly(newProduct, next.period) > monthly(oldProduct, current.period);
  return { oldProductIdentifier: current.productId, replacementMode: upgrade ? "CHARGE_PRORATED_PRICE" : "DEFERRED" };
}

export function isCurrentPlan(current, next) {
  return current?.source === "own" && current.productId === productIdFor(next.plan, next.seats) && current.period === next.period;
}

// RevenueCat hata kodları → ekranda gösterilecek durum.
export function purchaseErrorKind(error) {
  if (error?.kind) return error.kind;
  const code = String(error?.code ?? "");
  if (code === "1" || error?.userCancelled) return "cancelled";
  if (code === "20") return "pending";
  if (code === "6") return "alreadyOwned";
  if (["7", "13", "40"].includes(code)) return "otherAccount";
  if (["10", "32", "35"].includes(code)) return "network";
  return "failed";
}
