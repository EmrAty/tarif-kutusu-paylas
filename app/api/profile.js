import { requireUser } from "./_lib/auth.js";
import crypto from "node:crypto";
import { getPlusDetails, updateProfile } from "./_lib/profile.js";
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
      res.status(200).json(await getPlusDetails(user.uid));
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
        res.status(200).json(await getPlusDetails(user.uid));
      } catch (e) {
        res.status(e.status || 502).json({ error: e.status ? e.message : "Abonelik bilgisi alınamadı.", ...(e.code ? { code: e.code } : {}) });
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
      res.status(200).json(await setPlus(user.uid, isPlus));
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
