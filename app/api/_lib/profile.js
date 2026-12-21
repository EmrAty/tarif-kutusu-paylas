import { redisGet } from "./redis.js";
import { mutateBucket } from "./versionedBucket.js";
import { subscriptionKey, parseRecord, isSubscriptionActive, coveringFamily, planFamilyState, plusTestMode, refreshIfStale } from "./subscription.js";
import { FREE_RECIPE_LIMIT, FREE_LIMIT_ERROR_CODE } from "../../shared/limits.js";

const MAX_FAMILIES = 2;

export function profileKey(uid) {
  return `user:${uid}:profile`;
}

// Okuma için profil: her zaman { isPlus: boolean, families: string[] } biçiminde
// döner (Grup 5). Eskiden kayıt neyse o dönüyordu: `families` alanı eksik bir
// kayıt `profile.families.includes` çağrılarında 500'e, "null" kaydı TypeError'a
// yol açıyordu. Kayıt yoksa varsayılan; alan eksik/yanlış türdeyse güvenli
// varsayılana tamamlanır (metin olmayan aile kimlikleri yok sayılır). JSON hiç
// çözülemiyorsa varsayılan DÖNMEZ, 502 fırlatılır (Free sanılıp aileleri
// kaybolmasın; yazma yolu parseProfile ile zaten aynı kuralı izliyor).
//
// `isPlus` burada HESAPLANMIŞ değerdir: kendi aboneliği ya da ailesinin planı
// (bkz. _lib/subscription.js). Profil kaydında saklanan `isPlus` yalnızca test
// ortamının bayrağıdır; test modu kapalıyken yok sayılır.
export async function getProfile(uid) {
  const [raw, sub] = await Promise.all([redisGet(profileKey(uid)), redisGet(subscriptionKey(uid))]);
  const profile = normalizeProfile(raw);
  const own = isSubscriptionActive(parseRecord(sub)) || (profile.isPlus && plusTestMode());
  return { ...profile, isPlus: own || (await coveringFamily(uid, profile.families)) !== null };
}

// İstemcinin Plus ekranı için ayrıntı: Plus nereden geliyor, hangi plan, ne zaman bitiyor.
export async function getPlusDetails(uid) {
  const [raw, sub] = await Promise.all([redisGet(profileKey(uid)), redisGet(subscriptionKey(uid))]);
  const profile = normalizeProfile(raw);
  const record = await refreshIfStale(uid, parseRecord(sub));
  const testMode = plusTestMode();
  let plus = { source: null };
  if (isSubscriptionActive(record)) {
    const { plan, seats, period, productId, expiresAt, willRenew, billingIssue, trial, store } = record;
    plus = { source: "own", plan, seats, period, productId, expiresAt, willRenew, billingIssue, trial, store };
    if (plan === "family") {
      const { familyId, everSet } = await planFamilyState(uid);
      plus = { ...plus, familyId, needsFamily: !familyId, firstSetup: !everSet };
    } else if (await coveringFamily(uid, profile.families)) {
      plus.alsoCovered = true; // aile zaten ödüyor: kendi aboneliğini iptal etmesi hatırlatılır
    }
  } else {
    const cover = await coveringFamily(uid, profile.families);
    if (cover) plus = { source: "family", familyId: cover.familyId, seats: cover.seats };
    else if (profile.isPlus && testMode) plus = { source: "test" };
  }
  return { isPlus: plus.source !== null, families: profile.families, categories: profile.categories, plus: { ...plus, ...(testMode ? { testMode: true } : {}) } };
}

export function normalizeProfile(raw) {
  if (raw == null) return { isPlus: false, families: [] };
  let value;
  try {
    value = JSON.parse(raw);
  } catch (e) {
    throw corruptProfile();
  }
  if (value == null) return { isPlus: false, families: [] };
  if (typeof value !== "object" || Array.isArray(value)) throw corruptProfile();
  const families = Array.isArray(value.families) ? value.families.filter((f) => typeof f === "string" && f) : [];
  return { ...value, isPlus: value.isPlus === true, families };
}

function corruptProfile() {
  const err = new Error("Profil okunamadı.");
  err.status = 502;
  err.code = "profile_unreadable";
  return err;
}

// Kayıt yoksa varsayılan profil; bozuk kayıt hata (varsayılanla EZİLMEZ —
// aile üyelikleri kaybolurdu).
export function parseProfile(raw) {
  if (raw == null) return { isPlus: false, families: [] };
  let value;
  try {
    value = JSON.parse(raw);
  } catch (e) {
    throw corruptProfile();
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw corruptProfile();
  const families = value.families == null ? [] : value.families;
  if (!Array.isArray(families) || !families.every((f) => typeof f === "string")) throw corruptProfile();
  return { ...value, isPlus: value.isPlus === true, families: [...families] };
}

// Profil değişiklikleri atomik karşılaştır-ve-yaz ile (Grup 1 motoru, sürüm +
// yedek): aynı anda katılma / ayrılma / Plus değişikliği birbirini ezemez.
// mutate(profile) yeni profili döndürür ya da değişiklik yoksa undefined.
export async function updateProfile(uid, mutate) {
  return mutateBucket(profileKey(uid), { parse: parseProfile, mutate });
}

export { MAX_FAMILIES, FREE_RECIPE_LIMIT, FREE_LIMIT_ERROR_CODE };

// Sunucu tarafı mesaj (bildirim gövdesi ve kodu tanımayan istemciler için).
export const FREE_LIMIT_MESSAGE = `Free hesaplarda en fazla ${FREE_RECIPE_LIMIT} tarif kaydedebilirsin. Daha fazla tarif kaydetmek için Plus'a geç.`;
