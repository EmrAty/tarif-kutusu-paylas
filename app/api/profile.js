import { requireUser } from "./_lib/auth.js";
import crypto from "node:crypto";
import { getPlusDetails, updateProfile } from "./_lib/profile.js";
import { redisGetJSON } from "./_lib/redis.js";
import { verifiedFamilyIds } from "./_lib/families.js";
import { isContentLanguage } from "../shared/recipeLocales.js";
import {
  cleanCategoryName,
  categoryKey,
  normalizeCustomCategories,
  validateNewCategory,
  cleanCategoryRef,
  legacyCategoryRef,
  isAcceptableRecipeCategory,
} from "../shared/categories.js";
import { syncSubscription, assertSyncAllowed, webhookUserIds, plusTestMode } from "./_lib/subscription.js";
import { adminStatsHandler } from "./_lib/adminStats.js";
import { adminPanelHandler } from "./_lib/adminPanel.js";

// GET                                  Plus durumu (bkz. _lib/subscription.js)
// POST { action: "syncSubscription" }  satın alma / geri yükleme sonrası: sunucu
//                                      durumu RevenueCat'ten KENDİSİ okur
// POST { isPlus }                      yalnızca test modunda (production'da asla)
// POST ?billing=webhook                RevenueCat bildirimi (kullanıcı token'ı yok,
//                                      Authorization = REVENUECAT_WEBHOOK_AUTH)
// Webhook ayrı dosya değil: Vercel Hobby planı 12 fonksiyonla sınırlı.

function sameSecret(a, b) {
  const digest = (v) => crypto.createHash("sha256").update(String(v)).digest();
  return crypto.timingSafeEqual(digest(a), digest(b));
}

// 200 dışındaki her yanıtta RevenueCat tekrar dener; eşitleme yarıda kalırsa
// bu yüzden bilerek 5xx dönülür. Tekrar gelen olay zararsızdır (durum yeniden okunur).
async function webhookHandler(req, res) {
  const expected = process.env.REVENUECAT_WEBHOOK_AUTH;
  if (!expected) {
    res.status(503).json({ error: "Webhook yapılandırılmadı." });
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }
  if (!sameSecret(req.headers.authorization || req.headers.Authorization || "", expected)) {
    res.status(401).json({ error: "Yetkisiz." });
    return;
  }
  const type = String(req.body?.event?.type || "").slice(0, 40);
  if (type === "TEST") {
    res.status(200).json({ ok: true });
    return;
  }
  const uids = webhookUserIds(req.body);
  const results = await Promise.allSettled(uids.map((uid) => syncSubscription(uid)));
  const failed = results.filter((r) => r.status === "rejected").length;
  console.log(JSON.stringify({ tag: "billing", step: "webhook", type, users: uids.length, failed }));
  res.status(failed ? 502 : 200).json({ ok: !failed });
}

export default async function handler(req, res) {
  // Yönetim paneli istatistikleri (ADMIN_STATS_KEY ile; kullanıcı token'ı burada geçmez).
  if (req.query?.admin === "stats") return adminStatsHandler(req, res);
  if (req.query?.billing === "webhook") return webhookHandler(req, res);
  if (req.query?.admin === "panel") return adminPanelHandler(req, res);
  let user;
  try {
    user = await requireUser(req);
  } catch (e) {
    res.status(e.status || 401).json({ error: e.message });
    return;
  }

  if (req.method === "GET") {
    // Grup 5 (B5): bozuk profil (getProfile 502 profile_unreadable fırlatır) ya
    // da Redis hatası yakalanmamış istisna olarak sızmasın; 502 + kod döner.
    try {
      const out = publicProfile(await getPlusDetails(user.uid));
      if (req.query && req.query.familyCategories === "1") out.familyCategories = await familyCategories(user.uid, out);
      res.status(200).json(out);
    } catch (e) {
      res.status(e.status || 502).json({ error: e.status ? e.message : "Profil okunamadı.", ...(e.code ? { code: e.code } : {}) });
    }
    return;
  }

  if (req.method === "POST") {
    const { isPlus, action } = req.body || {};
    if (action === "syncSubscription") {
      try {
        await assertSyncAllowed(user.uid);
        await syncSubscription(user.uid);
        res.status(200).json(publicProfile(await getPlusDetails(user.uid)));
      } catch (e) {
        res.status(e.status || 502).json({ error: e.status ? e.message : "Abonelik bilgisi alınamadı.", ...(e.code ? { code: e.code } : {}) });
      }
      return;
    }
    // Özel kategoriler: kullanıcının kendi listesi (bkz. shared/categories.js).
    if (action === "addCategory" || action === "removeCategory") {
      try {
        res.status(200).json(await changeCategories(user.uid, action, req.body || {}));
      } catch (e) {
        res.status(e.status || 502).json({ error: e.message || "Profil güncellenemedi.", ...(e.code ? { code: e.code } : {}) });
      }
      return;
    }
    if (typeof isPlus !== "boolean") {
      res.status(400).json({ error: "Geçersiz istek." });
      return;
    }
    if (!plusTestMode()) {
      res.status(403).json({ error: "Plus yalnızca uygulama içinden satın alınabilir.", code: "plus_purchase_required" });
      return;
    }
    try {
      res.status(200).json(publicProfile(await setPlus(user.uid, isPlus)));
    } catch (e) {
      res.status(e.status || 502).json({ error: e.message || "Profil güncellenemedi.", ...(e.code ? { code: e.code } : {}) });
    }
    return;
  }

  res.status(405).json({ error: "Method not allowed" });
}

async function setPlus(uid, isPlus) {
  // Grup 4 ürün kararı: Plus kapanınca kullanıcı ailelerinden ÇIKARILMAZ ve
  // sahipliği devredilmez; aileleri kilitlenir (içerik ve aile işlemleri
  // sunucuda kapalı, yalnızca üyeliğini görür ve ayrılabilir). Plus yeniden
  // açılınca aynı üyelik ve içerik olduğu gibi erişilebilir. Yalnızca bayrak
  // değişir (atomik); aile kayıtlarına dokunulmaz.
  await updateProfile(uid, (p) => (p.isPlus === isPlus ? undefined : { ...p, isPlus }));
  return getPlusDetails(uid);
}

const CATEGORY_ERRORS = {
  category_empty: "Kategori adı boş olamaz.",
  category_too_long: "Kategori adı çok uzun.",
  category_reserved: "Bu ad hazır kategorilerden biriyle aynı.",
  category_exists: "Bu adla bir kategorin zaten var.",
  category_limit: "Daha fazla kategori eklenemiyor.",
};

// Ekleme/kaldırma atomik (profil CAS): iki cihazdan aynı anda yapılan değişiklikler
// birbirini ezmez. Aynı ad zaten varsa ekleme değişiklik yapmaz (o kategori döner);
// kaldırma kimlikle yapılır, yoksa değişiklik yok (tekrar gönderilen istek hata
// vermez). Kaldırma yalnızca listeden çıkarır; tariflerin kategorisine dokunmaz
// (istemci yalnızca boş kategoride önerir). Kimlik sunucuda üretilir.
export async function changeCategories(uid, action, body = {}) {
  let rejected = null;
  let created = null;
  if (action === "removeCategory") {
    const id = typeof body.id === "string" ? body.id : "";
    const updated = await updateProfile(uid, (p) => {
      const current = normalizeCustomCategories(p.categories);
      const next = current.filter((c) => c.id !== id);
      return next.length === current.length ? undefined : { ...p, categories: next };
    });
    return publicProfile(updated.value);
  }
  const name = cleanCategoryName(body.name);
  if (!name) throw Object.assign(new Error(CATEGORY_ERRORS.category_empty), { status: 400, code: "category_empty" });
  const key = categoryKey(name);
  const lang = isContentLanguage(body.lang) ? body.lang : "tr";
  const updated = await updateProfile(uid, (p) => {
    rejected = null;
    const current = normalizeCustomCategories(p.categories);
    const existing = current.find((c) => categoryKey(c.name) === key);
    if (existing) {
      created = existing;
      return undefined;
    }
    const code = validateNewCategory(name, current);
    if (code) {
      rejected = code;
      return undefined;
    }
    created = { id: newCategoryId(), name, lang };
    return { ...p, categories: [...current, created] };
  });
  if (rejected) throw Object.assign(new Error(CATEGORY_ERRORS[rejected]), { status: 400, code: rejected });
  return { ...publicProfile(updated.value), created };
}

function newCategoryId() {
  return `c${crypto.randomBytes(8).toString("hex")}`;
}

export function publicProfile(profile) {
  return { ...profile, categories: normalizeCustomCategories(profile && profile.categories) };
}

// Paylaşım paneli için: üyesi olduğun (Plus ile erişilebilen) ailelerin tariflerinde
// BAŞKA üyelerin kullandığı özel kategoriler. Yalnızca aile tariflerinde zaten
// görünen bilgi döner (ad, kimlik, sahibin uid'i/adı, dil); tarif içeriği dönmez.
export async function familyCategories(uid, profile) {
  const ids = await verifiedFamilyIds(uid, profile);
  const out = [];
  await Promise.all(
    ids.map(async (familyId) => {
      const [rawList, rawMembers] = await Promise.all([
        redisGetJSON(`family:${familyId}:recipes`, []),
        redisGetJSON(`family:${familyId}:members`, {}),
      ]);
      const list = Array.isArray(rawList) ? rawList : [];
      // Bağsız (eski) tariflerde sahip, ekleyenin adının üye listesindeki tek eşleşmesi
      // (istemcideki categoryOf ile aynı kural; bkz. shared/categories.js legacyCategoryRef).
      const members =
        rawMembers && typeof rawMembers === "object" && !Array.isArray(rawMembers)
          ? Object.entries(rawMembers).map(([memberUid, m]) => ({ uid: memberUid, name: m && m.name }))
          : [];
      const siblings = list.filter((r) => r && r.categoryRef);
      const seen = new Set();
      for (const r of list) {
        const ref = cleanCategoryRef(r && r.categoryRef) || legacyCategoryRef(r, members, siblings);
        if (!ref || ref.uid === uid || !isAcceptableRecipeCategory(r.category)) continue;
        const k = `${ref.uid}:${ref.id}`;
        if (seen.has(k)) continue;
        seen.add(k);
        out.push({ familyId, name: r.category, ref });
      }
    })
  );
  return out;
}
