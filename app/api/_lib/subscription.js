import { redisGet, redisCommand, redisSet, redisPipeline } from "./redis.js";
import { mutateBucket } from "./versionedBucket.js";
import { PLUS_ENTITLEMENT, parseProductId } from "../../shared/plans.js";

// Plus aboneliği (Google Play + RevenueCat).
//
//   user:<uid>:subscription   RevenueCat'teki durumun son kopyası. YALNIZCA sunucu,
//                             yalnızca RevenueCat'ten okuduğu veriyle yazar;
//                             istemcinin "satın aldım" demesi hiçbir şey açmaz.
//   user:<uid>:plan-family    aile planının bağlı olduğu tek aile.
//
// Kullanıcı Plus'tır: kendi aboneliği etkinse YA DA üyesi olduğu bir ailenin
// reisi o aileye bağlı etkin bir aile planı ödüyorsa (kişi sınırı içinde). İkinci
// durum hiçbir yere yazılmaz, her okumada hesaplanır: reis iptal edince, aileden
// biri çıkınca ya da sahiplik değişince ayrıca düzeltilecek kopya bayrak kalmaz.

export const subscriptionKey = (uid) => `user:${uid}:subscription`;
export const planFamilyKey = (uid) => `user:${uid}:plan-family`;
// Silinen hesap için geç gelen webhook'lar kaydı yeniden oluşturamasın.
export const billingClosedKey = (uid) => `billing-closed:${uid}`;
export const BILLING_CLOSED_TTL = 400 * 24 * 3600;

const API_BASE = "https://api.revenuecat.com/v1/subscribers/";
const UID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const MINUTE = 60 * 1000;
// Yenilenecek abonelikte süre sonu ile yenileme bildirimi arasındaki kısa boşlukta
// ödeyen kullanıcı kilitlenmesin. İptal edilmiş ve test (sandbox) aboneliğinde yok.
export const RENEWAL_LEEWAY_MS = 6 * 60 * MINUTE;

let clock = () => Date.now();
export function __setBillingClockForTests(fn) {
  clock = fn || (() => Date.now());
}

// Profildeki eski `isPlus` test bayrağı. Production'da HİÇBİR ZAMAN geçerli değil.
export function plusTestMode() {
  return process.env.PLUS_TEST_MODE === "1" && process.env.VERCEL_ENV !== "production";
}

function billingError(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

const time = (value) => {
  const ms = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : null;
};

export function isSubscriptionActive(record, now = clock()) {
  if (!record || (record.plan !== "individual" && record.plan !== "family")) return false;
  if (record.expiresAt === null && record.lifetime === true) return true;
  if (!Number.isFinite(record.expiresAt)) return false;
  const leeway = record.willRenew && !record.sandbox ? RENEWAL_LEEWAY_MS : 0;
  return record.expiresAt + leeway > now;
}

// GET /v1/subscribers yanıtı → saklanan kayıt. Hiç abonelik yoksa { plan: null }.
export function parseSubscriber(body, now = clock()) {
  const subscriber = body?.subscriber;
  if (!subscriber || typeof subscriber !== "object") throw billingError(502, "billing_unreadable", "Abonelik bilgisi okunamadı.");
  const subscriptions = subscriber.subscriptions && typeof subscriber.subscriptions === "object" ? subscriber.subscriptions : {};
  const candidates = [];
  for (const [id, s] of Object.entries(subscriptions)) {
    // RevenueCat Test Store gerçek ödeme değildir.
    if (!s || s.refunded_at || (s.store === "test_store" && !plusTestMode())) continue;
    const product = parseProductId(id, s.product_plan_identifier);
    const expiresAt = Math.max(time(s.expires_date) ?? 0, time(s.grace_period_expires_date) ?? 0);
    if (!product || !expiresAt) continue;
    candidates.push({
      ...product,
      expiresAt,
      willRenew: !s.unsubscribe_detected_at && !s.billing_issues_detected_at,
      billingIssue: !!s.billing_issues_detected_at,
      trial: s.period_type === "trial",
      sandbox: s.is_sandbox === true,
      store: typeof s.store === "string" ? s.store : null,
    });
  }
  // RevenueCat panelinden elle verilen hak (ör. test kullanıcısına hediye).
  const granted = subscriber.entitlements?.[PLUS_ENTITLEMENT];
  if (granted && !parseProductId(granted.product_identifier)) {
    const source = subscriptions[granted.product_identifier];
    if (source?.store === "promotional" || String(granted.product_identifier).startsWith("rc_promo_")) {
      const expiresAt = time(granted.expires_date);
      candidates.push({
        productId: null, plan: "individual", seats: 1, period: null, expiresAt, lifetime: granted.expires_date === null,
        willRenew: false, billingIssue: false, trial: false, sandbox: false, store: "promotional",
      });
    }
  }
  // Etkin olanlar önce; eşitse en çok kişi, sonra en geç biten.
  const rank = (c) => [isSubscriptionActive(c, now) ? 1 : 0, isSubscriptionActive(c, now) ? c.seats : 0, c.expiresAt ?? Infinity];
  candidates.sort((a, b) => {
    const [ra, rb] = [rank(a), rank(b)];
    for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return rb[i] > ra[i] ? 1 : -1;
    return 0;
  });
  return candidates[0] || { plan: null };
}

export function parseRecord(raw) {
  if (raw == null) return null;
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch (e) {
    // Yalnızca bir kopya: bir sonraki eşitleme RevenueCat'ten yeniden yazar.
    return null;
  }
}

export async function readSubscription(uid) {
  return parseRecord(await redisGet(subscriptionKey(uid)));
}

function secretKey() {
  const key = process.env.REVENUECAT_SECRET_KEY;
  if (!key) throw billingError(503, "billing_not_configured", "Abonelik sistemi henüz yapılandırılmadı.");
  return key;
}

// RevenueCat'teki güncel durumu okur ve saklar. Aynı anda iki eşitleme olursa
// daha ÖNCE başlamış olan, sonra başlayanın yazdığı yeni durumu ezemez.
export async function syncSubscription(uid) {
  if (typeof uid !== "string" || !UID_RE.test(uid)) throw billingError(400, "invalid_user", "Geçersiz kullanıcı.");
  const key = secretKey();
  const [deleted, closed] = await Promise.all([redisGet(`deleted-account:${uid}`), redisGet(billingClosedKey(uid))]);
  if (deleted != null || closed != null) return null;
  const fetchedAt = clock();
  let body;
  try {
    const res = await fetch(`${API_BASE}${encodeURIComponent(uid)}`, {
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    body = await res.json();
  } catch (e) {
    console.error(JSON.stringify({ tag: "billing", step: "fetch", error: String(e.message).slice(0, 120) }));
    throw billingError(502, "billing_unavailable", "Abonelik bilgisi şu an alınamadı. Biraz sonra tekrar dene.");
  }
  const record = { ...parseSubscriber(body, fetchedAt), fetchedAt };
  const { value } = await mutateBucket(subscriptionKey(uid), {
    parse: parseRecord,
    mutate: (current) => (current && current.fetchedAt > fetchedAt ? undefined : record),
  });
  return value;
}

// Webhook kaçtıysa kendini onarma: kayıttaki süre dolmuş ama o andan beri
// RevenueCat'e sorulmamışsa bir kez daha sorulur.
export async function refreshIfStale(uid, record) {
  const now = clock();
  if (!record || !Number.isFinite(record.expiresAt) || record.expiresAt > now) return record;
  const checkedAfterEnd = record.fetchedAt > record.expiresAt + RENEWAL_LEEWAY_MS;
  if (checkedAfterEnd || now - record.fetchedAt < 5 * MINUTE) return record;
  return syncSubscription(uid).catch(() => record);
}

// Kullanıcının kendi "eşitle" isteği: 10 dakikada en çok 20.
export async function assertSyncAllowed(uid) {
  const key = `rl:billing-sync:${uid}:${Math.floor(clock() / (10 * MINUTE))}`;
  const [count] = await redisPipeline([["INCR", key], ["EXPIRE", key, "660"]]);
  if (count instanceof Error) throw billingError(502, "database_unavailable", "Veritabanına erişilemedi.");
  if (Number(count) > 20) throw billingError(429, "billing_rate_limited", "Çok fazla deneme yapıldı. Biraz bekleyip tekrar dene.");
}

// Webhook olayında adı geçen bizim kullanıcılarımız (RevenueCat'in anonim
// kimlikleri hariç). Olayın İÇERİĞİNE güvenilmez; yalnızca kimi yeniden
// okuyacağımızı söyler.
export function webhookUserIds(body) {
  const event = body?.event;
  if (!event || typeof event !== "object") return [];
  const list = (v) => (Array.isArray(v) ? v : []);
  const ids = [event.app_user_id, ...list(event.transferred_from), ...list(event.transferred_to)];
  return [...new Set(ids.filter((id) => typeof id === "string" && UID_RE.test(id)))].slice(0, 20);
}

// ---------------------------------------------------------------------------
// Aile planı
// ---------------------------------------------------------------------------

const asObject = (raw) => {
  const value = parseRecord(raw);
  return value || {};
};

// Aile planının kapsadığı üyeler: reis, sonra en eski katılanlar. Plan küçülürse
// en son katılanlar kapsam dışında kalır (aileden çıkarılmazlar).
export function coveredMembers(members, payerUid, seats) {
  const others = Object.entries(members)
    .filter(([uid]) => uid !== payerUid)
    .sort(([a, x], [b, y]) => (x?.joinedAt ?? Infinity) - (y?.joinedAt ?? Infinity) || a.localeCompare(b))
    .map(([uid]) => uid);
  return [payerUid, ...others].slice(0, seats);
}

// states: [{ id, meta, members }] → Map(aile id → { payerUid, seats, expiresAt, covered }).
// Plan yalnızca ödeyen hâlâ ailenin reisi ve üyesiyken geçerlidir.
export async function activeFamilyPlans(states) {
  const plans = new Map();
  const usable = states.filter((s) => s.meta && !s.meta.deleting && s.meta.ownerUid && s.members?.[s.meta.ownerUid]);
  if (!usable.length) return plans;
  const owners = [...new Set(usable.map((s) => s.meta.ownerUid))];
  const raw = await redisCommand(["MGET", ...owners.flatMap((uid) => [subscriptionKey(uid), planFamilyKey(uid)])]);
  if (!Array.isArray(raw) || raw.length !== owners.length * 2) throw billingError(502, "database_unavailable", "Veritabanına erişilemedi.");
  for (const { id, meta, members } of usable) {
    const i = owners.indexOf(meta.ownerUid) * 2;
    const record = parseRecord(raw[i]);
    if (raw[i + 1] !== id || record?.plan !== "family" || !isSubscriptionActive(record)) continue;
    plans.set(id, {
      payerUid: meta.ownerUid,
      seats: record.seats,
      expiresAt: record.expiresAt,
      covered: coveredMembers(members, meta.ownerUid, record.seats),
    });
  }
  return plans;
}

export async function readFamilyStates(ids) {
  if (!ids.length) return [];
  const raw = await redisCommand(["MGET", ...ids.flatMap((id) => [`family:${id}:meta`, `family:${id}:members`])]);
  if (!Array.isArray(raw) || raw.length !== ids.length * 2) throw billingError(502, "database_unavailable", "Veritabanına erişilemedi.");
  return ids.map((id, i) => ({ id, meta: parseRecord(raw[i * 2]), members: asObject(raw[i * 2 + 1]) }));
}

// Kullanıcının Plus'ını ödeyen aile (kendi aboneliği yokken bakılır).
export async function coveringFamily(uid, familyIds) {
  const states = await readFamilyStates(familyIds);
  const plans = await activeFamilyPlans(states.filter((s) => s.members[uid]));
  for (const [id, plan] of plans) if (plan.covered.includes(uid)) return { familyId: id, ...plan };
  return null;
}

export async function setPlanFamily(uid, familyId) {
  await redisSet(planFamilyKey(uid), familyId);
}

// Planın bağlı olduğu aile hâlâ bu kullanıcının reisi olduğu bir aile mi?
// { familyId, everSet }: familyId null ise aile kurulmalı/seçilmeli.
export async function planFamilyState(uid) {
  const id = await redisGet(planFamilyKey(uid));
  if (!id) return { familyId: null, everSet: false };
  const [state] = await readFamilyStates([id]);
  const valid = state.meta && !state.meta.deleting && state.meta.ownerUid === uid && state.members[uid];
  return { familyId: valid ? id : null, everSet: true };
}

// Hesap silinirken: geç webhook'lara karşı işaret + RevenueCat'teki müşteri
// kaydının silinmesi (en iyi çaba). Google'daki aboneliği İPTAL ETMEZ - bunu
// yalnızca kullanıcı Google Play'den yapabilir; arayüz silmeden önce uyarır.
export async function closeBilling(uid) {
  // Hiç aboneliği olmamış hesapta iz bırakılmaz.
  if ((await redisGet(subscriptionKey(uid))) == null) return;
  await redisSet(billingClosedKey(uid), "1", BILLING_CLOSED_TTL);
  const key = process.env.REVENUECAT_SECRET_KEY;
  if (!key) return;
  try {
    const res = await fetch(`${API_BASE}${encodeURIComponent(uid)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
  } catch (e) {
    console.error(JSON.stringify({ tag: "billing", step: "delete", error: String(e.message).slice(0, 120) }));
  }
}
