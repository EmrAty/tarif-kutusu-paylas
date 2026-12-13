// Google Play satın alma köprüsü (RevenueCat Capacitor eklentisi).
// Buradaki hiçbir sonuç Plus AÇMAZ: satın almadan sonra sunucu durumu
// RevenueCat'ten kendisi okur (POST /api/profile syncSubscription).
import { Capacitor } from "@capacitor/core";
import { Purchases } from "@revenuecat/purchases-capacitor";
import { ALL_PRODUCT_IDS } from "../shared/plans.js";
import { indexProducts, basePlanOption } from "./billingPlans.js";

// Herkese açık SDK anahtarı (gizli değil; gizli anahtar yalnızca Vercel'de).
const ANDROID_PUBLIC_KEY = "goog_HOrsgWbjOTRngyCeVhUkxcOWmaY";

// "ready"     satın alınabilir
// "outdated"  Android uygulaması ama eklentisiz eski sürüm (≤ v16)
// "web"       tarayıcı / henüz desteklenmeyen platform
export function billingAvailability() {
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== "android") return "web";
  return Capacitor.isPluginAvailable("Purchases") ? "ready" : "outdated";
}

let queue = Promise.resolve();
let configured = false;
let currentUid = null;

// Satın alma her zaman giriş yapmış Firebase hesabına yazılmalı: her işlemden
// önce SDK'nın doğru kullanıcıda olduğu garanti edilir (çağrılar sıraya girer).
function withUser(uid, action) {
  const run = queue.then(async () => {
    if (!uid) throw Object.assign(new Error("no user"), { kind: "failed" });
    if (!configured) {
      // Sayfa yenilense de native SDK ayakta kalır; ikinci kez kurulmaz.
      if ((await Purchases.isConfigured()).isConfigured) await Purchases.logIn({ appUserID: uid });
      else await Purchases.configure({ apiKey: ANDROID_PUBLIC_KEY, appUserID: uid });
      configured = true;
    } else if (currentUid !== uid) {
      await Purchases.logIn({ appUserID: uid });
    }
    currentUid = uid;
    return action();
  });
  queue = run.catch(() => {});
  return run;
}

// Uygulama açılınca: bekleyen ödeme (ör. sonradan onaylanan) RevenueCat'e
// iletilsin. Google 3 gün içinde onaylanmayan satın almayı iade eder; bu yüzden
// Plus penceresinin açılması beklenmez. Etkin abonelik varsa true döner.
export function startBilling(uid) {
  return withUser(uid, async () => {
    const { customerInfo } = await Purchases.getCustomerInfo();
    return (customerInfo?.activeSubscriptions || []).length > 0;
  });
}

export function loadPlanProducts(uid) {
  return withUser(uid, async () => {
    const { products } = await Purchases.getProducts({ productIdentifiers: ALL_PRODUCT_IDS, type: "SUBSCRIPTION" });
    return indexProducts(products);
  });
}

export function purchasePlan(uid, product, change) {
  return withUser(uid, async () => {
    const base = change ? basePlanOption(product) : null;
    if (base) await Purchases.purchaseSubscriptionOption({ subscriptionOption: base, storeProductChangeInfo: change });
    else await Purchases.purchaseStoreProduct({ product, ...(change ? { storeProductChangeInfo: change } : {}) });
  });
}

export function restorePlan(uid) {
  return withUser(uid, async () => {
    await Purchases.restorePurchases();
  });
}

export function manageSubscriptionUrl(productId) {
  const sku = productId ? `sku=${encodeURIComponent(productId)}&` : "";
  return `https://play.google.com/store/account/subscriptions?${sku}package=com.tarifkutusu.app`;
}
export const PLAY_STORE_URL = "https://play.google.com/store/apps/details?id=com.tarifkutusu.app";
export const PROMO_REDEEM_URL = "https://play.google.com/redeem";
