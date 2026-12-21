import React, { useState, useEffect, useCallback, useMemo, useRef, useLayoutEffect, useSyncExternalStore } from "react";
import { fetchAllTitles } from "./titleTranslation.js";
import { createPortal, flushSync } from "react-dom";
import {
  ChefHat, Plus, Minus, Link2, ExternalLink, Trash2, Loader2, ArrowLeft, ArrowRight, AlertCircle,
  FileText, Pencil, Check, ChevronDown, Star, Search, ShoppingCart, Clock, Gauge, Undo2, X, Package, Download,
  Mail, LogOut, Users, Crown, Settings, UserCircle, Copy, Sparkles, LogIn, Bell, Info, Lock, RefreshCw, MoreHorizontal,
  Lightbulb, FolderPlus, QrCode, ScanLine, WifiOff,
} from "lucide-react";
import { auth, googleProvider, retireWebPush } from "./firebase.js";
import {
  onAuthStateChanged,
  signInWithPopup,
  signInWithCredential,
  GoogleAuthProvider,
  EmailAuthProvider,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInAnonymously,
  linkWithPopup,
  linkWithCredential,
  signOut,
} from "firebase/auth";
import { Capacitor } from "@capacitor/core";
import { App as CapacitorApp } from "@capacitor/app";
import { SplashScreen } from "@capacitor/splash-screen";
import { PushNotifications } from "@capacitor/push-notifications";
import { FirebaseAuthentication } from "@capacitor-firebase/authentication";
import ShareReceiver from "./capacitorShare.js";
import NativeSplash from "./capacitorSplash.js";
import { scaleIngredient, FRACTION_GLYPHS, scaleNutrition, perServingNutrition, baseServingsOf, maxServingsFor, MIN_SERVINGS } from "./servings.js";
import { CATEGORIES } from "../shared/recipeExtraction.js";
import { categoryOf, categoryOptions, categoryFields, cleanCategoryName, validateNewCategory, normalizeCustomCategories, legacyCategoryRef, CATEGORY_NAME_MAX } from "../shared/categories.js";
import { tipsOf, normalizeTips } from "../shared/recipeTips.js";
import { matchRecipes } from "./pantryMatch.js";
import { MAX_IMAGES, validateImageBatch } from "../shared/imageLimits.js";
import { compressImageFile } from "./imageCompress.js";
import { FREE_RECIPE_LIMIT, FREE_LIMIT_ERROR_CODE } from "../shared/limits.js";
import { lockedRecipeIds } from "./recipeLocks.js";
import { createFamilySync, sameData, FAMILY_POLL_MS, FAMILY_POLL_OPEN_MS } from "./familySync.js";
import { createBucketStore, createDataTransport, parseBucketValue, BUCKET_STATUS, NOT_LOADED, CONFLICT_EXHAUSTED } from "./syncedBuckets.js";
import { appUpdateGate, clientOutdatedError, reloadForUpdate, reloadDidNotHelp, CLIENT_OUTDATED } from "./updateRequired.js";
import { serverErrorKey, readErrorBody, classifyErrorResponse } from "./apiErrors.js";
import { contentLangOf, translationPayload } from "../shared/recipeLocales.js";
import { localizeRecipe, displayIngredient, contentFingerprint, localizeAmount, approxText } from "./recipeLocale.js";
import { presentRecipe, groupRuns, hasEstimatedAmounts } from "./ingredientPresentation.js";
import { servingsUnitOf } from "../shared/portionEstimate.js";
import { safeRecipeLink } from "../shared/safeLink.js";
import { amountFlagsAfterEdit } from "../shared/ingredientText.js";
import { normalizeSuggestion, normalizeSuggestions } from "../shared/pantrySuggestions.js";
import { saveRecipeToTargets, extractionSignature, savedRecipeId } from "./saveTargets.js";
import { familyCopyId } from "../shared/recipeIds.js";
import { transferRecipe, transferOptions } from "./recipeTransfer.js";
import { titleTargets, writeTitle } from "./recipeTitles.js";
import { groupCopies, copiesOf, groupIdOf } from "./recipeGroups.js";
import { saveTicket as saveGuestMergeTicket, clearTicket as clearGuestMergeTicket, syncGuestMerge } from "./guestMergeClient.js";
import { useLanguage, LANGUAGES, translate } from "./i18n.jsx";
import PlusPlans, { previousStep } from "./PlusPlans.jsx";
import { billingAvailability, startBilling, manageSubscriptionUrl, PROMO_REDEEM_URL } from "./billing.js";
import { createOfflineCache, createIdbStorage, isOfflineError } from "./offlineCache.js";
import { buildImportedRecipe, addSharedRecipeOnce, existingImports } from "./recipeShareClient.js";
import { buildShareUrl, readShareTokenFromLocation, SHARE_PARAM } from "./qr/qrLink.js";
import QrCodeView from "./qr/QrCodeView.jsx";
import QrScanner from "./qr/QrScanner.jsx";
import { QR_COLORS, QR_SHEET_CSS, QR_SHEET_EXIT_MS, QR_STYLES } from "./qr/qrTheme.js";

// ShareReceiver/NativeSplash sadece Android tarafında yazılmış özel native plugin'ler
// (bkz. app/android/.../ShareReceiverPlugin.java, NativeSplashPlugin.java) - iOS'ta
// hiç native karşılıkları yok. Capacitor.isNativePlatform() iOS'ta da true döndüğü
// için bu ikisine özel çağrılarda ayrıca "gerçekten Android mi" kontrolü gerekiyor;
// aksi hâlde iOS'ta bu plugin'lerin metodları "not implemented" ile reddedilirdi.
const isAndroidNative = Capacitor.getPlatform() === "android";

// Google, gömülü (embedded) WebView'lerde OAuth popup'ını User-Agent'a bakarak
// engelliyor ("disallowed_useragent") - TWA gerçek Chrome kullandığı için sorun
// değildi, ama Capacitor'ın kendi WebView'inde signInWithPopup hiç sonuçlanmadan
// asılı kalıyordu. Native Android'de bunun yerine cihazın kendi Google Sign-In
// arayüzü (@capacitor-firebase/authentication) kullanılıp dönen id token'la
// Firebase JS SDK'sında oturum açılıyor - auth nesnesi (onAuthStateChanged,
// authedFetch vb.) hiç değişmiyor, sadece kimlik bilgisini alma yöntemi farklı.
// Native tarafta ASIL hangi adımın patladığını görebilmek için (Google Sign-In
// arayüzünün kendisi mi, yoksa Firebase'e id token'ı teslim etme kısmı mı) tüm
// akış tek bir try/catch'te, hatanın orijinal mesajı korunarak fırlatılıyor.
async function nativeGoogleCredential() {
  let result;
  try {
    result = await FirebaseAuthentication.signInWithGoogle();
  } catch (e) {
    throw new Error(`Google Sign-In: ${e.message || e.code || JSON.stringify(e)}`);
  }
  const idToken = result?.credential?.idToken;
  if (!idToken) throw new Error(translate("errors.googleSignInCancelled"));
  return GoogleAuthProvider.credential(idToken);
}

async function googleSignIn() {
  if (Capacitor.isNativePlatform()) {
    const credential = await nativeGoogleCredential();
    return signInWithCredential(auth, credential);
  }
  return signInWithPopup(auth, googleProvider);
}

// Capacitor'ın düz Android WebView'i, tarayıcının Web Push API'sini (Service
// Worker + push aboneliği) arka planda güvenilir şekilde çalıştırmıyor — TWA
// gerçek Chrome olduğu için sorun değildi, ama WebView'de "canı çekti"
// bildirimleri sessizce hiç ulaşmıyordu. Bunun yerine native Android FCM
// (@capacitor/push-notifications) kullanılıp `/api/fcm-token`'a platformuyla
// kaydediliyor. Web push artık tamamen kapalı (yalnızca Android bildirim alır).
async function nativeFcmToken() {
  try {
    const current = await PushNotifications.checkPermissions();
    let status = current.receive;
    if (status === "prompt" || status === "prompt-with-rationale") {
      status = (await PushNotifications.requestPermissions()).receive;
    }
    if (status !== "granted") return null;
    return await new Promise((resolve) => {
      let settled = false;
      let regHandle;
      let errHandle;
      const finish = (token) => {
        if (settled) return;
        settled = true;
        regHandle?.then((h) => h.remove());
        errHandle?.then((h) => h.remove());
        resolve(token);
      };
      regHandle = PushNotifications.addListener("registration", (token) => finish(token.value));
      errHandle = PushNotifications.addListener("registrationError", () => finish(null));
      PushNotifications.register();
      setTimeout(() => finish(null), 10000);
    });
  } catch (e) {
    return null;
  }
}

// Bu Google hesabı daha önce (misafirden bağımsız) gerçek bir hesap olarak
// kullanılmışsa, Firebase "credential-already-in-use" hatasıyla bağlamayı
// reddediyor. Grup 5: artık o hesaba SESSİZCE geçilmiyor (misafir verisi
// erişilemez kalıyordu). `account_exists` hatası, onay sonrası çağrılacak
// `signIn` ile fırlatılır; AccountView kullanıcıya ne olacağını anlatır ve
// onaylarsa misafir verisini sunucuda yeni hesaba taşır (POST /api/account).
function accountExistsError(signIn) {
  return Object.assign(new Error("account_exists"), { code: "account_exists", signIn });
}

async function googleLink(user) {
  if (Capacitor.isNativePlatform()) {
    const credential = await nativeGoogleCredential();
    try {
      return await linkWithCredential(user, credential);
    } catch (e) {
      if (e.code === "auth/credential-already-in-use") {
        throw accountExistsError(() => signInWithCredential(auth, credential));
      }
      throw e;
    }
  }
  try {
    return await linkWithPopup(user, googleProvider);
  } catch (e) {
    if (e.code === "auth/credential-already-in-use") {
      const credential = GoogleAuthProvider.credentialFromError(e);
      if (credential) throw accountExistsError(() => signInWithCredential(auth, credential));
    }
    throw e;
  }
}

// Grup 5 (B1): misafir -> hesap taşıması dayanıklı bilet akışıyla (bkz.
// guestMergeClient.js, api/_lib/guestMerge.js). localStorage erişilemezse bile
// (gizli mod) çağrılar çökmez: okuma boş döner, bilet yazımı ise fırlatır ve
// hesaba geçilmez.
const guestMergeCall = (body) => authedFetch("/api/account", { method: "POST", body });
function safeLocalStorage() {
  try {
    return window.localStorage;
  } catch (e) {
    return {
      getItem: () => null,
      setItem: () => {
        throw new Error("storage_unavailable");
      },
      removeItem: () => {},
    };
  }
}

// Taşıma özetini (guestMergeClient.summarize) kullanıcının diline çevirir.
function guestMergeText(m, t) {
  if (m.status === "merging") return t("account.merging");
  if (m.status === "done") {
    let text = t("account.mergeDone", { recipes: m.recipes ?? 0, pantry: m.pantry ?? 0 });
    if (m.families > 0) text += ` ${t("guestMerge.doneFamilies", { count: m.families })}`;
    if (m.shoppingMerged) text += ` ${t("guestMerge.shoppingMerged")}`;
    if (m.skippedRecipes > 0) text += ` ${t("account.mergeSkipped", { count: m.skippedRecipes })}`;
    return text;
  }
  if (m.status === "deferred") {
    const date = Number.isFinite(m.startAfter) ? new Date(m.startAfter).toLocaleDateString() : "";
    return t("guestMerge.deferred", { date });
  }
  if (m.status === "blocked") return t(m.code === "guest_profile_unreadable" ? "guestMerge.profileUnreadable" : "guestMerge.blocked");
  if (m.status === "limit") return t("guestMerge.limit");
  if (m.code === "guest_already_merged") return t("guestMerge.alreadyMerged");
  return t("account.mergeFailedWith", { reason: m.error || t("account.mergeFailed") });
}

function GuestMergeBanner({ state, onRetry, onDismiss }) {
  const { t } = useLanguage();
  const busy = state.status === "merging";
  const canRetry = state.status === "failed" || state.status === "blocked";
  const tone = state.status === "done" || state.status === "deferred" || busy ? COLORS.forest : COLORS.danger;
  return (
    <div
      role="status"
      style={{
        width: "100%",
        background: "#EFE9D8",
        color: tone,
        padding: "10px 16px",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: "10px",
        fontSize: "13px",
        fontWeight: 600,
        flexWrap: "wrap",
        borderBottom: `1px solid ${COLORS.line}`,
      }}
    >
      {busy && <Loader2 size={14} className="animate-spin" />}
      <span>{guestMergeText(state, t)}</span>
      {canRetry && (
        <button
          type="button"
          onClick={() => onRetry()}
          style={{ padding: "4px 10px", borderRadius: "8px", border: `1px solid ${COLORS.forest}`, background: COLORS.panel, color: COLORS.ink, fontWeight: 700, cursor: "pointer" }}
        >
          {t("common.retry")}
        </button>
      )}
      {!busy && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label={t("guestMerge.dismiss")}
          style={{ padding: "4px 8px", borderRadius: "8px", border: "none", background: "transparent", color: COLORS.inkSoft, cursor: "pointer", fontWeight: 700 }}
        >
          ✕
        </button>
      )}
    </div>
  );
}

export const COLORS = {
  paper: "#F3EFE6",
  panel: "#FFFFFF",
  ink: "#2A2620",
  inkSoft: "#5C564A",
  forest: "#2F4A3D",
  forestDark: "#1E3129",
  mustard: "#C9911F",
  mustardDark: "#9C6F14",
  line: "#D8D0BE",
  danger: "#A23B2E",
};

export const SERIF = "Charter, 'Iowan Old Style', 'Georgia', 'Times New Roman', serif";
export const BODY = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const LABELSANS = "'Helvetica Neue Condensed', 'Arial Narrow', Arial, sans-serif";
const CARD_SHADOW = "0 1px 2px rgba(42,38,32,0.05), 0 8px 24px rgba(42,38,32,0.06)";
// Free hesapta limit üstündeki (kilitli) tarif kartlarının üstüne konan katman:
// kartın içeriği altta kalır, koyu yeşil örtü + ortada hardal kilit. Tüm
// listeler (kenar çubuğu, Favoriler, Elimde Bunlar Var) bunu kullanır.
// Kapsayan kartın position: relative + overflow: hidden olması gerekir.
const LOCKED_OVERLAY_OPACITY = 0.78;

function LockedOverlay({ size = 22 }) {
  return (
    <span aria-hidden="true" style={{ position: "absolute", inset: 0, pointerEvents: "none", borderRadius: "inherit" }}>
      <span style={{ position: "absolute", inset: 0, background: COLORS.forest, opacity: LOCKED_OVERLAY_OPACITY, borderRadius: "inherit" }} />
      <span style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center" }}>
        <Lock size={size} color={COLORS.mustard} strokeWidth={2.4} />
      </span>
    </span>
  );
}
const RESYNC_INTERVAL_MS = 8000; // internetsiz açılıştan sonra sunucuyu yeniden deneme aralığı
const SCREEN_EXIT_MS = 200; // mobil "ekran" kapanış animasyonunun süresi (gerçek view değişiminden önce)
// Mobilde/Capacitor'da tarif listesinin (Sidebar) üstünde kalmayıp onun yerine
// tam ekran açılan, kendi giriş/çıkış animasyonu + scroll-üste-sıfırlama olan view'lar.
// "edit": Tarifi Düzenle, Pişirme modu gibi ayrı ekran (mobilde liste gizlenir, geri → tarif).
const FULLSCREEN_VIEWS = ["detail", "add", "manual", "shopping", "pantry", "cook", "favorites", "edit", "qrImport"];

// "Elimde Bunlar Var" AI önerileri kategori döndürmüyor (bkz. suggest-recipes.js
// şeması); normal recipe şemasında kategori zorunlu olduğu için kaydederken bu
// varsayılan atanıyor.
const DEFAULT_PANTRY_CATEGORY = "Öğle Yemeği ve Akşam Yemeği";

const LEGACY_CATEGORY_MAP = {
  "Öğle Yemeği": "Öğle Yemeği ve Akşam Yemeği",
  "Akşam Yemeği": "Öğle Yemeği ve Akşam Yemeği",
  "Atıştırmalık & Soslar": "Atıştırmalıklar",
};

export function uid() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

const STORAGE_PREFIX = "tarif-kutusu:";

const PRIVACY_POLICY_URL = "https://tarifkutusu.app/privacy";
const TERMS_URL = "https://tarifkutusu.app/terms";

export function storageGet(key) {
  try {
    const value = window.localStorage.getItem(STORAGE_PREFIX + key);
    return value === null ? null : { value };
  } catch (e) {
    return null;
  }
}

function storageSet(key, value) {
  window.localStorage.setItem(STORAGE_PREFIX + key, value);
}

const MAX_FAMILIES = 2;
const PERSONAL = "personal";

function isFamilyRecipeScope(recipe) {
  return (recipe._scopes || [recipe._scope]).some((s) => s && s !== PERSONAL);
}

// handleSendNotification'ın döndürdüğü {sent, attempted, recipientCount, error}
// özetini kullanıcıya anlamlı bir Türkçe mesaja çeviriyor — "gönderildi" ile
// "kimseye ulaşmadı" arasındaki farkı görünür kılmak için (bkz. api/notify.js).
function notifyResultMessage(result, t) {
  if (!result) return t("notify.sent");
  if (result.recipientCount === 0) return t("notify.noOtherMembers");
  if (result.attempted === 0) return t("notify.noOneRegistered");
  if (result.sent === 0) return result.error ? t("notify.failedWithReason", { reason: result.error }) : t("notify.failed");
  if (result.sent < result.attempted) return t("notify.partial", { sent: result.sent, attempted: result.attempted });
  return t("notify.sent");
}

// Kişisel veriler ("personal") sadece o hesaba, aile verileri ("family:<id>")
// o ailenin tüm üyelerine ait — hangisi olduğu her istekte scope/familyId ile
// belirtiliyor. Kimlik doğrulaması Firebase ID token'ıyla yapılıyor.
// Sunucunun makine-okunur hata kodları → kullanıcının dilinde, ne yapması
// gerektiğini söyleyen mesaj (bkz. api/_lib/aiGuard.js, api/extract.js).
export function serverErrorMessage(code) {
  const key = serverErrorKey(code);
  return key ? translate(key, { max: MAX_IMAGES }) : null;
}

// /api/fetch-caption artık giriş istiyor (misafir hesap da giriş sayılır).
export async function fetchCaption(url) {
  const user = auth.currentUser;
  if (!user) throw new Error(translate("errors.sessionNotFound"));
  const token = await user.getIdToken();
  const res = await fetch("/api/fetch-caption?url=" + encodeURIComponent(url), {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.caption) throw new Error(serverErrorMessage(data.code) || translate("errors.captionFetchFailed"));
  return data;
}

export async function authedFetch(path, { method = "GET", body } = {}) {
  // Sunucu bu istemciyi eski bulduysa (426) hiçbir yazım isteği gönderilmez.
  if (method !== "GET" && appUpdateGate.isRequired()) throw clientOutdatedError(translate("errors.clientOutdated"));
  const user = auth.currentUser;
  if (!user) throw new Error(translate("errors.sessionNotFound"));
  const token = await user.getIdToken();
  const res = await fetch(path, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // Önce merkezi güncelleme kapısı (426 / client_outdated / client_update_required).
    if (classifyErrorResponse(res.status, data).outdated) {
      throw clientOutdatedError(translate("errors.clientOutdated"));
    }
    // Sunucunun Free tarif sınırı hatası istemcinin dilinde gösteriliyor.
    if (data.code === FREE_LIMIT_ERROR_CODE) {
      const err = new Error(translate("errors.freeLimit", { limit: FREE_RECIPE_LIMIT }));
      err.code = data.code;
      throw err;
    }
    const err = new Error(serverErrorMessage(data.code) || data.error || translate("errors.requestFailed"));
    if (data.code) err.code = data.code;
    throw err;
  }
  return data;
}

// Tarif / alışveriş listesi / kiler verisi: sürümlü, çakışma güvenli depo
// (bkz. src/syncedBuckets.js ve api/_lib/versionedBucket.js). Okuma hatası
// asla "boş" sayılmaz; değişiklikler niyet (updater) olarak gönderilir.
// Ağ hatası (internet yok, fetch hiç yanıt almadı) `network_error` kodunu taşır:
// çevrimdışı görüntüleme bunu yetki hatasından ayırır (bkz. src/offlineCache.js).
const networkError = (cause) => Object.assign(new Error(translate("offline.needsNetwork")), { code: "network_error", cause });
async function dataRequest(method, { query, body }) {
  const user = auth.currentUser;
  if (!user) throw new Error(translate("errors.sessionNotFound"));
  const token = await user.getIdToken();
  const url = method === "GET" ? `/api/data?${new URLSearchParams(query).toString()}` : "/api/data";
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw networkError(e);
  }
  const data = await res.json().catch(() => null);
  return { status: res.status, body: data };
}

// Eski kategori adları okunurken yenisine çevrilir (bir sonraki yazımda kalıcı olur).
function normalizeBucket(bucket, data) {
  if (bucket !== "recipes" || !data.some((r) => r && r.category && LEGACY_CATEGORY_MAP[r.category])) return data;
  return data.map((r) => (r && r.category && LEGACY_CATEGORY_MAP[r.category] ? { ...r, category: LEGACY_CATEGORY_MAP[r.category] } : r));
}

// Çevrimdışı görüntüleme (bkz. src/offlineCache.js, docs/qr-ve-cevrimdisi.md):
// sunucunun onayladığı tarif listeleri hesap bazında cihaza (IndexedDB) yazılır.
// Kopya yalnızca gösterilir; dataStore'a hiç girmez, üzerine yazım yapılamaz.
const offlineCache = createOfflineCache({ storage: createIdbStorage() });
let offlineCacheUid = null; // dataStore'un şu anki oturumu (reset ile birlikte değişir)

const dataStore = createBucketStore({
  transport: createDataTransport(dataRequest),
  normalize: normalizeBucket,
  updateGate: appUpdateGate,
  onAccept: (bucket, scope, data, version) => {
    if (bucket === "recipes" && offlineCacheUid) offlineCache.saveBucket(offlineCacheUid, scope, version, data);
  },
});

// Kamerayla QR okuma için kamera izni ilk kez bu Android sürümünde (versionCode)
// var; daha eski APK'da kamera açılmaz, yalnızca görselden okuma sunulur.
const QR_CAMERA_MIN_ANDROID_BUILD = 17;

function useBucket(bucket, scopeKey) {
  const state = useSyncExternalStore(dataStore.subscribe, dataStore.getState);
  useEffect(() => {
    // Ekran her açıldığında tazelenir; hata olursa son bilinen veri korunur.
    if (scopeKey) dataStore.refresh(bucket, scopeKey);
  }, [bucket, scopeKey]);
  return state[`${bucket}|${scopeKey}`] || null;
}

const isSettled = (snap) => !!snap && (snap.status === BUCKET_STATUS.READY || snap.status === BUCKET_STATUS.ERROR);

// Kayıt hatasının kullanıcıya gösterilecek metni.
function saveErrorMessage(e, t) {
  if (e?.code === NOT_LOADED && isOfflineError(e.cause)) return t("offline.readOnly");
  if (e?.code === "network_error") return t("offline.readOnly");
  if (e?.code === NOT_LOADED) return t("errors.dataNotLoaded");
  if (e?.code === CONFLICT_EXHAUSTED) return t("errors.saveConflict");
  if (e?.code === CLIENT_OUTDATED) return t("errors.clientOutdated");
  const key = serverErrorKey(e?.code);
  if (key) return t(key);
  return t("errors.saveFailed");
}

async function fetchFamilies(memberName) {
  const qs = memberName ? `?name=${encodeURIComponent(memberName)}` : "";
  return authedFetch(`/api/families${qs}`);
}

async function createFamily(name, memberName) {
  return authedFetch("/api/families", { method: "POST", body: { action: "create", name, memberName } });
}

async function joinFamily(code, memberName) {
  return authedFetch("/api/families", { method: "POST", body: { action: "join", code, memberName } });
}

// confirmDeleteFamily: ailenin son üyesi ayrılıyor ve aile silinecek (kullanıcı onayladı).
async function leaveFamily(familyId, newOwnerUid, { confirmDeleteFamily = false, confirmPlanDetach = false } = {}) {
  return authedFetch("/api/families", {
    method: "POST",
    body: { action: "leave", familyId, ...(newOwnerUid ? { newOwnerUid } : {}), ...(confirmDeleteFamily ? { confirmDeleteFamily: true } : {}), ...(confirmPlanDetach ? { confirmPlanDetach: true } : {}) },
  });
}

// Aile planını bir aileye bağlar (familyId verilmezse sunucu seçer / kurar).
async function setupFamilyPlan({ familyId, name, memberName } = {}) {
  return authedFetch("/api/families", {
    method: "POST",
    body: { action: "setupPlan", memberName, ...(familyId ? { familyId } : {}), ...(name ? { name } : {}) },
  });
}

// Grup 4: yalnızca aile sahibi (sunucu doğrular).
async function removeFamilyMember(familyId, memberUid) {
  return authedFetch("/api/families", { method: "POST", body: { action: "remove", familyId, memberUid } });
}

async function transferFamilyOwnership(familyId, memberUid) {
  return authedFetch("/api/families", { method: "POST", body: { action: "transfer", familyId, memberUid } });
}

async function rotateFamilyCode(familyId) {
  return authedFetch("/api/families", { method: "POST", body: { action: "rotateCode", familyId } });
}

// Yeni kodlar 10 karakter: okunması/söylenmesi kolay olsun diye "ABCDE-FGHJK".
// Eski 6 karakterli kodlar olduğu gibi gösterilir. Sunucu tireyi yok sayar.
export function formatInviteCode(code) {
  if (typeof code !== "string") return "";
  return code.length === 10 ? `${code.slice(0, 5)}-${code.slice(5)}` : code;
}

async function deleteFamily(familyId) {
  return authedFetch("/api/families", { method: "POST", body: { action: "delete", familyId } });
}

async function syncSubscriptionOnServer() {
  return authedFetch("/api/profile", { method: "POST", body: { action: "syncSubscription" } });
}

// Yalnızca sunucu test modundayken çalışır (production'da 403).
async function setPlusFlag(isPlus) {
  return authedFetch("/api/profile", { method: "POST", body: { isPlus } });
}

async function fetchLegacyData() {
  return authedFetch("/api/legacy");
}

// Push kaydı (bkz. api/_lib/fcm.js): YALNIZCA native uygulamada yapılır ve
// platform açıkça gönderilir. Bildirimler yalnızca Android'e gider; web
// (Chrome) push kapalı — web istemcisi izin istemez, token kaydetmez.
// installationId: bu kurulumu tanır; token yenilenince sunucu aynı kurulumun
// eski token'ını kaldırır.
function pushPlatform() {
  return Capacitor.getPlatform();
}

function pushInstallationId() {
  try {
    const existing = storageGet("push-installation-id");
    if (existing && /^[A-Za-z0-9_-]{8,64}$/.test(existing.value)) return existing.value;
    const id = (window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`).replace(/[^A-Za-z0-9_-]/g, "");
    storageSet("push-installation-id", id);
    return id;
  } catch (e) {
    return null;
  }
}

// Bu cihazda en son hangi hesaba hangi token kaydedildi (çıkışta silmek için).
let lastPushRegistration = null;

// Sahiplik doğrulaması: token başka bir hesapta kayıtlıysa (ör. bu cihazda
// önceki hesaptan çıkış kaydı silinemedi) sunucu bu cihaza sessiz bir
// "push_verify" mesajı gönderir; içindeki kodu yalnızca bu cihaz alabilir.
// Kod, ancak bu oturum gerçekten doğrulama beklerken geri gönderilir.
let pendingPushVerification = null; // { uid, token, until }
let bufferedVerifyNonce = null; // { nonce, at } — yanıt gelmeden ulaşan mesaj

async function submitPushVerification(nonce) {
  const pending = pendingPushVerification;
  if (!pending || pending.until < Date.now() || pending.uid !== auth.currentUser?.uid) return;
  try {
    await authedFetch("/api/fcm-token", { method: "POST", body: { action: "verify", token: pending.token, nonce } });
    if (pendingPushVerification === pending) pendingPushVerification = null;
    lastPushRegistration = { uid: pending.uid, token: pending.token, installationId: pushInstallationId() };
  } catch (e) {
    // Yanlış/eski kod (ör. başka bir oturumun isteğine ait): bekleyen
    // doğrulama SÜRER — asıl kod gelince yine denenir. Süre dolarsa bir
    // sonraki açılışta kayıt yeniden başlar.
  }
}

function handlePushVerifyMessage(data) {
  if (!data || data.type !== "push_verify" || typeof data.nonce !== "string") return false;
  if (pendingPushVerification) submitPushVerification(data.nonce);
  else bufferedVerifyNonce = { nonce: data.nonce, at: Date.now() };
  return true;
}

async function registerFcmToken(token) {
  const installationId = pushInstallationId();
  const uid = auth.currentUser?.uid || null;
  const body = { token, platform: pushPlatform(), ...(installationId ? { installationId } : {}) };
  const result = await authedFetch("/api/fcm-token", { method: "POST", body });
  if (result?.status === "verification_required") {
    pendingPushVerification = { uid, token, until: Date.now() + 4 * 60 * 1000 };
    const buffered = bufferedVerifyNonce;
    bufferedVerifyNonce = null;
    if (buffered && Date.now() - buffered.at < 2 * 60 * 1000) submitPushVerification(buffered.nonce);
    return;
  }
  lastPushRegistration = { uid, token, installationId };
}

// Çıkıştan ÖNCE çağrılır (oturum hâlâ geçerliyken): bu cihaz eski hesaptan
// ayrılır, eski hesap artık bu cihaza bildirim gönderemez. Hata/zaman aşımı
// çıkışı engellemez; bir sonraki hesap aynı token'ı kaydettiğinde sunucu
// sahipliği zaten taşır.
async function unregisterPushForSignOut() {
  // Web'de push kaydı yok (kapalı); eski web kaydı girişte temizlenir.
  if (!Capacitor.isNativePlatform()) return;
  const installationId = pushInstallationId();
  const reg = lastPushRegistration && lastPushRegistration.uid === auth.currentUser?.uid ? lastPushRegistration : null;
  if (!installationId && !reg) return;
  const body = { ...(reg ? { token: reg.token } : {}), ...(installationId ? { installationId } : {}) };
  await Promise.race([
    authedFetch("/api/fcm-token", { method: "POST", body: { action: "unregister", ...body } }).catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, 3000)),
  ]);
  lastPushRegistration = null;
}

// Web push kapatılmadan önce bu tarayıcıda kurulmuş push'u söker: tarayıcıdaki
// aboneliği ve firebase-messaging-sw.js kaydını kaldırır, sunucudaki bu
// kurulumun "web" kaydını bu hesaptan siler. Sunucu web kayıtlarını zaten
// hiç hedeflemez; bu yalnızca temizlik. Yeni bir kurulum kimliği üretmez.
async function retireWebPushForAccount(uid) {
  await retireWebPush();
  if (!uid) return;
  const doneKey = `web-push-retired:${uid}`;
  if (storageGet(doneKey)) return;
  const existing = storageGet("push-installation-id");
  const installationId = existing && /^[A-Za-z0-9_-]{8,64}$/.test(existing.value) ? existing.value : null;
  try {
    if (installationId) {
      await authedFetch("/api/fcm-token", { method: "POST", body: { action: "unregister", installationId } });
    }
    storageSet(doneKey, "1");
  } catch (e) {
    // bir sonraki girişte yeniden denenir
  }
}

async function sendFamilyNotification(familyId, recipeId, recipeTitle, senderName) {
  return authedFetch("/api/notify", { method: "POST", body: { familyId, recipeId, recipeTitle, senderName } });
}

async function suggestFromPantry(items) {
  return authedFetch("/api/suggest-recipes", { method: "POST", body: { items } });
}

const LEGACY_BUCKET_MAP = { recipes: "recipes", shoppingList: "shopping-list", pantryItems: "pantry-items" };

// Aile hesapları eklenmeden önceki tek paylaşımlı listeyi ("recipes" vb. sabit
// anahtarlar) seçilen bir hedefe (kişisel ya da bir aile) aktarır — hedefte o
// veri türü zaten doluysa üzerine yazmaz, sessizce atlar.
const LEGACY_RESULT_BUCKETS = ["recipes", "shopping-list", "pantry-items"];

// İçe aktarma sonucu: her veri türü için ne olduğu ayrı ayrı (hiçbir şey
// sessizce "aktarıldı" ya da "yok" diye özetlenmez).
function LegacyImportResult({ results }) {
  const { t } = useLanguage();
  if (!results) return null;
  const nothing = LEGACY_RESULT_BUCKETS.every((b) => results[b] === "missing" || results[b] === "empty");
  if (nothing) return <div style={{ fontSize: "12px", color: COLORS.inkSoft, marginTop: "8px" }}>{t("families.legacyNotEligible")}</div>;
  return (
    <ul style={{ fontSize: "12px", margin: "8px 0 0", paddingLeft: "18px", color: COLORS.inkSoft }}>
      {LEGACY_RESULT_BUCKETS.map((b) => (
        <li key={b} style={{ color: results[b] === "invalid" ? COLORS.danger : results[b] === "imported" ? COLORS.forest : COLORS.inkSoft }}>
          {t(`legacyImport.bucket.${b}`)}: {t(`legacyImport.result.${results[b]}`)}
        </li>
      ))}
    </ul>
  );
}

async function importLegacyInto(scopeKey) {
  const legacy = await fetchLegacyData();
  // Sonuç kodları: imported | skipped_not_empty | missing | empty | invalid
  // (invalid: biçim tanınmadı, hiçbir şey aktarılmadı, eski veri yerinde).
  const results = {};
  for (const [legacyKey, bucket] of Object.entries(LEGACY_BUCKET_MAP)) {
    const legacyValue = legacy[legacyKey];
    const state = legacy.status?.[legacyKey]?.state;
    if (!legacyValue) {
      results[bucket] = state === "invalid" ? "invalid" : state === "empty" ? "empty" : "missing";
      continue;
    }
    // Hedef okunamazsa hata: "okunamadı" hiçbir zaman "boş" sayılıp üzerine yazılmaz.
    await dataStore.refresh(bucket, scopeKey);
    const current = dataStore.get(bucket, scopeKey);
    if (!current || current.status !== BUCKET_STATUS.READY) throw new Error(translate("errors.dataNotLoaded"));
    if (current.version > 0) {
      results[bucket] = "skipped_not_empty";
      continue;
    }
    const legacyData = parseBucketValue(bucket, legacyValue);
    // Hedef boşsa aktarılır; arada biri hedefe yazdıysa (çakışma sonrası güncel
    // veri boş değil) aktarım atlanır, mevcut veri ezilmez.
    const saved = await dataStore.mutate(bucket, scopeKey, (cur) => {
      const empty = Array.isArray(cur) ? cur.length === 0 : Object.keys(cur || {}).length === 0;
      return empty ? legacyData : undefined;
    });
    results[bucket] = saved === legacyData ? "imported" : "skipped_not_empty";
  }
  return results;
}


// Tarif çıkarma tamamen sunucuda (api/extract.js → api/_lib/extractRecipe.js):
// model, system prompt, JSON şeması ve token sınırı orada. İstemci yalnızca
// tarif girdilerini gönderiyor; görseller seçilirken zaten küçültülmüş JPEG.
async function extractRecipe({ link, caption, notes, images, language }) {
  const imagePayload = (images || []).map((img) => ({ mediaType: img.mediaType, data: img.base64 }));
  const imageError = validateImageBatch(imagePayload);
  if (imageError) throw new Error(serverErrorMessage(imageError.code));

  const endpoint = import.meta.env.VITE_EXTRACT_API_URL || "/api/extract";
  const idToken = await auth.currentUser.getIdToken();
  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` },
      body: JSON.stringify({ link, caption, notes, images: imagePayload, language }),
    });
  } catch (e) {
    throw new Error(translate("errors.apiRequestFailed"));
  }
  const data = await readErrorBody(response);
  if (!response.ok) {
    // extract doğrudan fetch kullandığı için merkezi kapı burada ayrıca
    // çağrılıyor: eski/uyumsuz istemci (client_update_required) Yenile
    // penceresine düşer; ardından normal hata akışı sürer.
    const { code } = classifyErrorResponse(response.status, data);
    // Vercel gövde sınırını aşan istek fonksiyona hiç ulaşmadan 413 döner.
    const effectiveCode = response.status === 413 && !code ? "images_total_too_large" : code;
    const err = new Error(serverErrorMessage(effectiveCode) || translate("errors.apiRequestFailed"));
    err.status = response.status;
    if (effectiveCode) err.code = effectiveCode;
    throw err;
  }
  if (!data.recipe || typeof data.recipe !== "object") throw new Error(translate("errors.parseFailed"));
  // Porsiyon hesabı ve content_lang sunucuda uygulandı.
  return data.recipe;
}

function mapAuthError(code, t) {
  switch (code) {
    case "auth/invalid-email":
      return t("auth.errorInvalidEmail");
    case "auth/user-not-found":
    case "auth/wrong-password":
    case "auth/invalid-credential":
      return t("auth.errorWrongCredentials");
    case "auth/email-already-in-use":
      return t("auth.errorEmailInUse");
    case "auth/weak-password":
      return t("auth.errorWeakPassword");
    case "auth/popup-closed-by-user":
    case "auth/cancelled-popup-request":
      return "";
    default:
      return t("common.genericError");
  }
}

// Tek güncelleme sistemi, iki seviye:
//   updateAvailable: /version.json'da yeni paket var -> kapatılabilir bant
//   updateRequired : sunucu bu istemcinin yazımını 426 ile reddetti ->
//                    kapatılamayan "Yenile" penceresi, yazımlar engelli
// İkisi de aynı reloadApp'i kullanır; yenileme yalnızca kullanıcı dokununca.
function reloadApp() {
  reloadForUpdate({ version: __APP_VERSION__ });
}

function useUpdateAvailable() {
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const updateRequired = useSyncExternalStore(appUpdateGate.subscribe, appUpdateGate.isRequired);

  useEffect(() => {
    let cancelled = false;

    const check = async () => {
      try {
        const res = await fetch(`/version.json?t=${Date.now()}`, { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled && data.version && data.version !== __APP_VERSION__) {
          setUpdateAvailable(true);
        }
      } catch (e) {
        // sürüm kontrolü başarısız olursa sessizce geç, bir sonraki denemede tekrar bakılır
      }
    };

    check();
    const intervalId = setInterval(check, 5 * 60 * 1000);
    const onVisible = () => {
      if (document.visibilityState === "visible") check();
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      cancelled = true;
      clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  return { updateAvailable, updateRequired };
}

function UpdateRequiredModal({ onReload }) {
  const { t } = useLanguage();
  // Yenilemeden sonra yine aynı (eski) paket geldiyse: kendiliğinden tekrar
  // yenilemiyoruz, kullanıcıya uygulamayı kapatıp açmasını söylüyoruz.
  const reloadFailed = reloadDidNotHelp({ version: __APP_VERSION__ });
  return createPortal(
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="update-required-title"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 10000,
        background: "rgba(20, 32, 24, 0.72)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: "360px",
          background: COLORS.paper,
          color: COLORS.ink,
          borderRadius: "16px",
          padding: "24px 20px 20px",
          textAlign: "center",
          fontFamily: BODY,
          boxShadow: "0 12px 40px rgba(0,0,0,0.25)",
        }}
      >
        <Download size={28} style={{ color: COLORS.forest }} />
        <h2 id="update-required-title" style={{ fontFamily: SERIF, fontSize: "20px", margin: "10px 0 8px", color: COLORS.forestDark }}>
          {t("updateRequired.title")}
        </h2>
        <p style={{ fontSize: "14px", lineHeight: 1.5, margin: "0 0 6px", color: COLORS.inkSoft }}>{t("updateRequired.body")}</p>
        {reloadFailed && (
          <p style={{ fontSize: "13px", lineHeight: 1.5, margin: "6px 0 0", color: "#A2462A" }}>{t("updateRequired.reloadDidNotHelp")}</p>
        )}
        <button
          autoFocus
          onClick={onReload}
          style={{
            marginTop: "16px",
            width: "100%",
            minHeight: "44px",
            borderRadius: "9999px",
            border: "none",
            background: COLORS.forest,
            color: "#F8F5EC",
            fontSize: "15px",
            fontWeight: 700,
            cursor: "pointer",
          }}
        >
          {t("updateRequired.button")}
        </button>
      </div>
    </div>,
    document.body
  );
}

function UpdateBanner({ onUpdate }) {
  const { t } = useLanguage();
  return (
    <div
      style={{
        width: "100%",
        background: COLORS.mustard,
        color: COLORS.forestDark,
        padding: "10px 16px",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: "12px",
        fontSize: "13px",
        fontWeight: 600,
        flexWrap: "wrap",
      }}
    >
      <span>{t("update.available")}</span>
      <button
        onClick={onUpdate}
        style={{
          display: "flex",
          alignItems: "center",
          gap: "6px",
          background: COLORS.forestDark,
          color: "#F8F5EC",
          border: "none",
          borderRadius: "9999px",
          padding: "6px 14px",
          fontSize: "13px",
          fontWeight: 700,
          cursor: "pointer",
        }}
      >
        <Download size={14} />
        {t("update.button")}
      </button>
    </div>
  );
}

export default function TarifKutusu() {
  const { t, categoryLabel, language } = useLanguage();
  // Tüm sürümlü kovaların (tarif/alışveriş/kiler) durumu: idle | loading | ready | error.
  const storeState = useSyncExternalStore(dataStore.subscribe, dataStore.getState);
  const personalRecipesSnap = storeState[`recipes|${PERSONAL}`] || null;
  // Kişisel liste için yükleme denemesi bitti mi (başarılı ya da hatalı).
  const loaded = isSettled(personalRecipesSnap);
  const [view, setView] = useState("list");
  const [activeId, setActiveId] = useState(null);
  const [pendingRecipeId, setPendingRecipeId] = useState(null);
  // Uygulama ön plandayken gelen "canı çekti" bildirimi: Android bu durumda
  // sistem bildirimi göstermez, bu yüzden uygulama içi bant gösterilir.
  const [craveBanner, setCraveBanner] = useState(null); // { body, recipeId, familyId }
  const craveBannerTimerRef = useRef(null);
  const [link, setLink] = useState("");
  const [caption, setCaption] = useState("");
  const [notes, setNotes] = useState("");
  const [images, setImages] = useState([]);
  const [category, setCategory] = useState(null); // kategori tanımlayıcısı (shared/categories.js) | null
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [undoState, setUndoState] = useState(null); // { recipe, index }
  const undoTimerRef = React.useRef(null);
  const [personName, setPersonName] = useState("");
  const [nameLoaded, setNameLoaded] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [authChecked, setAuthChecked] = useState(false);
  const [authUser, setAuthUser] = useState(null);
  const [isPlus, setIsPlus] = useState(false);
  const [families, setFamilies] = useState([]); // [{ id, name, inviteCode, members:[{uid,email,isAnonymous}] }]
  const [unverifiedFamilies, setUnverifiedFamilies] = useState([]); // erişilemeyen: [{ id, name, membership: "unverified" | "deleting", ownerUid? }]
  // Plus kapalıyken üyesi olunan aileler (Grup 4: membership "locked"). Tam
  // verileri yüklenmez; listede yalnızca sunucunun verdiği kilitli kart
  // özetleri görünür (lockedSummaries). Plus açılınca families listesine geçerler.
  const [lockedFamilies, setLockedFamilies] = useState([]);
  const [lockedSummaries, setLockedSummaries] = useState({}); // { [familyId]: [{ id, title, category, createdAt, addedBy, isFavorite }] }
  // Uzun ömürlü native dinleyiciler (resume/bildirim) güncel aile listesini
  // yeniden abone olmadan okuyabilsin diye.
  const familiesRef = useRef(families);
  familiesRef.current = families;
  // Bildirimle açılacak tarif bir aile listesindeyse o listenin kimliği
  // (paylaşım paneli job'u aile tarifine "familyId" ekliyor).
  const pendingRecipeScopeRef = useRef(PERSONAL);
  const [familiesLoaded, setFamiliesLoaded] = useState(false);
  // Tarif kilidi için Plus durumu (null = henüz bilinmiyor). Aile listesi
  // isteğinden bağımsız: /api/profile'dan ayrıca alınır ve hesap başına bu
  // cihazda son bilinen değer saklanır — aile isteği başarısız olsa ya da
  // takılsa bile Free hesabın fazla tarifleri açılmaz. Hiç bilinmiyorsa
  // (ilk açılış) kilit gösterilmez; Plus kullanıcıda yanlış kilit görünmesin.
  const [plusStatus, setPlusStatus] = useState(null);
  // Plus ayrıntısı (/api/profile → plus): kaynak, plan, bitiş tarihi. null = bilinmiyor.
  const [plusInfo, setPlusInfo] = useState(null);
  // Kullanıcının kendi kategorileri (profil; bkz. shared/categories.js) ve
  // "Yeni Kategori Oluştur" penceresi ({ onCreated } | null).
  const [customCategories, setCustomCategories] = useState([]);
  const [categoryModal, setCategoryModal] = useState(null);
  // Basılı tutma menüsünden "Aileye taşı veya kopyala" penceresi. Başlık açılışta
  // sabitlenir (taşınınca kişisel kayıt kalkar, pencere sonucu göstermeye devam eder).
  const [transferModal, setTransferModal] = useState(null); // { id, title } | null
  const [menuOpen, setMenuOpen] = useState(false);
  const [modalView, setModalView] = useState(null); // "account" | "families" | "plus" | "settings" | null
  // Free tarif sınırı dolunca yeni tarif eklemeye çalışınca açılan uyarı.
  const [limitModalOpen, setLimitModalOpen] = useState(false);
  // modalView'ın (Aileler/Plus/Ayarlar/Hesabım) kapanışı da diğer "tam ekran"
  // view'larla aynı ortak çıkış animasyonunu (detail-screen-exit) kullanıyor —
  // true iken ModalSheet hâlâ render'da ama çıkış animasyonu oynuyor, animasyon
  // bitince gerçek modalView(null) burada uygulanıyor (aşağıdaki effect).
  const [modalClosing, setModalClosing] = useState(false);
  const modalClosingRef = React.useRef(false);
  const [manualPrefill, setManualPrefill] = useState(null);
  // QR paylaşımı (bkz. aşağıdaki "QR ile tarif paylaşımı" bölümü).
  const [shareQrFor, setShareQrFor] = useState(null); // { title, source } | null
  // İnternet yok açıklaması: başlıktaki simgeye basılı tutunca açılan pencere. null | "open" | "closing"
  const [offlineInfo, setOfflineInfo] = useState(null);
  const offlineInfoTimer = useRef(null);
  const closeOfflineInfo = useCallback(() => {
    setOfflineInfo((v) => (v ? "closing" : v));
    clearTimeout(offlineInfoTimer.current);
    offlineInfoTimer.current = setTimeout(() => setOfflineInfo(null), QR_SHEET_EXIT_MS);
  }, []);
  const [qrScanOpen, setQrScanOpen] = useState(false);
  // QR pencereleri kapanırken önce animasyon oynar, sonra kaldırılır (bkz. qr/qrTheme.js).
  const [shareQrClosing, setShareQrClosing] = useState(false);
  const [qrScanClosing, setQrScanClosing] = useState(false);
  const qrCloseTimers = useRef({});
  const closeShareQr = useCallback(() => {
    setShareQrClosing(true);
    clearTimeout(qrCloseTimers.current.share);
    qrCloseTimers.current.share = setTimeout(() => {
      setShareQrFor(null);
      setShareQrClosing(false);
    }, QR_SHEET_EXIT_MS);
  }, []);
  const closeQrScan = useCallback(() => {
    setQrScanClosing(true);
    clearTimeout(qrCloseTimers.current.scan);
    qrCloseTimers.current.scan = setTimeout(() => {
      setQrScanOpen(false);
      setQrScanClosing(false);
    }, QR_SHEET_EXIT_MS);
  }, []);
  const openQrScan = useCallback(() => {
    clearTimeout(qrCloseTimers.current.scan);
    setQrScanClosing(false);
    setQrScanOpen(true);
  }, []);
  const openShareQr = useCallback((value) => {
    clearTimeout(qrCloseTimers.current.share);
    setShareQrClosing(false);
    setShareQrFor(value);
  }, []);
  const [qrImport, setQrImport] = useState(null); // { token, status, data, title, category, error, busy, existing }
  const [pendingShareToken, setPendingShareToken] = useState(null);
  const { updateAvailable, updateRequired } = useUpdateAvailable();
  const listScrollYRef = React.useRef(0);
  const prevViewRef = React.useRef(view);
  // Hangi "tam ekran" view'ın (bkz. FULLSCREEN_VIEWS) şu an kapanış animasyonunu
  // oynattığı — null iken kapanış yok. Aynı anda tek bir fullscreen view render
  // olduğu için (view === closingScreen) kontrolü hepsi için tek bir ortak sınıf verir.
  const [closingScreen, setClosingScreen] = useState(null);
  const closingScreenRef = React.useRef(null);
  const closeBackTargetRef = React.useRef("list");
  // "Alışveriş Listesi" özel durum: ana ekrandan mı (→ geri: list) yoksa bir
  // tarif detayından "Alışveriş Listesine Ekle" ile mi (→ geri: o detay) açıldı.
  const [shoppingReturnView, setShoppingReturnView] = useState("list");

  useEffect(() => {
    // Mobilde ana bölümler (detay/Yeni Tarif Çıkar/Tarifini Kendin Oluştur/
    // Alışveriş Listesi/Elimde Bunlar Var) ayrı birer "ekran" gibi açılsın:
    // her birine girerken en üste kaydır, listeye dönünce listede bırakılan
    // konuma geri dön.
    const prevView = prevViewRef.current;
    if (FULLSCREEN_VIEWS.includes(view)) {
      window.scrollTo(0, 0);
    } else if (FULLSCREEN_VIEWS.includes(prevView) && view === "list") {
      window.scrollTo(0, listScrollYRef.current);
    }
    prevViewRef.current = view;
  }, [view]);

  // "Elimde Bunlar Var" içindeki kategori seçim modalı açıkken Header ←
  // butonu/Android backButton önce SADECE bu modalı kapatsın, "pantry"
  // ekranından çıkmasın. PantryFinder açık/kapalı durumu ve kendi kapatma
  // fonksiyonunu bu ref'lere yazıyor (state yerine ref: iki bileşen arasında
  // ekstra re-render/senkronizasyon olmadan anlık okunabiliyor).
  const pantryModalOpenRef = React.useRef(false);
  const pantryModalCloseRef = React.useRef(() => {});

  // Ayarlar içindeki "Dil Seç" modalı açıkken Header ←/Android backButton önce
  // SADECE bu modalı kapatsın, Ayarlar'ı kapatmasın - pantryModalOpenRef ile
  // birebir aynı desen (bkz. yukarıdaki yorum).
  const languageModalOpenRef = React.useRef(false);
  const languageModalCloseRef = React.useRef(() => {});
  // Plus penceresi adım adım: Android geri tuşu önce bir önceki adıma döner.
  // İlk adımda null; o zaman pencere her zamanki gibi kapanır.
  const plusBackRef = React.useRef(null);

  // Herhangi bir "tam ekran" view'dan geri dönüşün ortak yolu: Header'daki ←
  // butonu ve Android backButton'ı ikisi de bunu çağırıyor. FULLSCREEN_VIEWS
  // içindeyken önce kısa bir "kapanış" animasyonu oynatıp (mobilde,
  // reduced-motion kapalıyken), animasyon bitince gerçek view geçişini yapıyor
  // ki yukarıdaki scroll restore effect'i doğru zamanda tetiklensin. Diğer
  // view'lardan (edit/favorites/...) dönüş her zaman anında, değişmedi.
  const closeActiveScreen = useCallback(() => {
    if (pantryModalOpenRef.current) {
      pantryModalCloseRef.current();
      return;
    }
    if (!FULLSCREEN_VIEWS.includes(view)) {
      setView("list");
      return;
    }
    if (closingScreenRef.current) return;
    const backTarget = view === "shopping" ? shoppingReturnView : view === "cook" || view === "edit" ? "detail" : "list";
    const reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const isMobileWidth = window.innerWidth < 768;
    if (reduceMotion || !isMobileWidth) {
      setView(backTarget);
      return;
    }
    closeBackTargetRef.current = backTarget;
    closingScreenRef.current = view;
    setClosingScreen(view);
  }, [view, shoppingReturnView]);

  useEffect(() => {
    if (!closingScreen) return;
    const timer = setTimeout(() => {
      closingScreenRef.current = null;
      setClosingScreen(null);
      setView(closeBackTargetRef.current);
    }, SCREEN_EXIT_MS);
    return () => clearTimeout(timer);
  }, [closingScreen]);


  // ModalSheet (Aileler/Plus/Ayarlar/Hesabım) kapanışı: X butonu, arka plana
  // tıklama ve Android backButton'ın hepsi bunu çağırıyor. Aynı closeActiveScreen
  // deseni — önce çıkış animasyonunu oynat, animasyon bitince modalView'ı null'a çek.
  const closeModal = useCallback(() => {
    if (!modalView || modalClosingRef.current) return;
    const reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduceMotion) {
      setModalView(null);
      return;
    }
    modalClosingRef.current = true;
    setModalClosing(true);
  }, [modalView]);

  useEffect(() => {
    if (!modalClosing) return;
    const timer = setTimeout(() => {
      modalClosingRef.current = false;
      setModalClosing(false);
      setModalView(null);
    }, SCREEN_EXIT_MS);
    return () => clearTimeout(timer);
  }, [modalClosing]);

  useEffect(() => {
    // Misafir girişi artık Firebase'in anonim oturum açma yöntemiyle yapılıyor:
    // gerçek bir hesapla aynı şekilde kalıcı bir uid alıyor (bir daha sorulmuyor),
    // istenirse sonradan Google/e-posta hesabına bağlanıp verisi korunabiliyor.
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setAuthUser(user);
      setAuthChecked(true);
    });
    return unsubscribe;
  }, []);

  const handleGuestEntry = () => signInAnonymously(auth);

  const handleSignOut = async () => {
    await unregisterPushForSignOut();
    // Bu cihazdaki çevrimdışı tarif kopyası çıkışta silinir (sonraki hesap görmesin).
    offlineCacheUid = null;
    await offlineCache.purgeExcept(null).catch(() => {});
    await signOut(auth);
  };

  // Hesap sunucuda silindikten sonra: bu hesaba ait cihazdaki kayıtlar
  // (Plus önbelleği, görünen isim, paylaşım paneli aile ipucu) temizlenip oturum
  // kapatılıyor; sayfa yeniden yüklenince bellekte de hesaptan iz kalmıyor.
  // Dil tercihi cihaz ayarı olduğu için korunuyor.
  const handleAccountDeleted = async () => {
    try {
      if (authUser) window.localStorage.removeItem(`${STORAGE_PREFIX}plus-status:${authUser.uid}`);
      window.localStorage.removeItem(`${STORAGE_PREFIX}person-name`);
      window.localStorage.removeItem(`${STORAGE_PREFIX}share-panel-has-families`);
    } catch (e) {
      // depolama yoksa temizlenecek bir şey de yok
    }
    offlineCacheUid = null;
    await offlineCache.purgeExcept(null).catch(() => {});
    await signOut(auth).catch(() => {});
    window.location.replace("/");
  };

  const showAuthGate = authChecked && !authUser;

  const plusStatusKey = authUser ? `plus-status:${authUser.uid}` : null;
  const rememberPlusStatus = useCallback(
    (value) => {
      setPlusStatus(value);
      if (!plusStatusKey) return;
      try {
        storageSet(plusStatusKey, value ? "1" : "0");
      } catch (e) {
        // depolama yoksa yalnızca bu oturumda geçerli
      }
    },
    [plusStatusKey]
  );

  // Plus bilgisi iki kaynaktan gelir (açılıştaki /api/profile ve her aile
  // yenilemesi). Açılıştaki istek, kendisi başladıktan SONRA uygulanmış daha
  // yeni bir değeri geri almasın diye her uygulama bir sayaç artırır.
  const plusEpochRef = useRef(0);
  const applyPlusStatus = useCallback(
    (value) => {
      plusEpochRef.current++;
      rememberPlusStatus(value);
    },
    [rememberPlusStatus]
  );

  useEffect(() => {
    setPlusInfo(null);
    if (!plusStatusKey) {
      setPlusStatus(null);
      return;
    }
    const cached = storageGet(plusStatusKey)?.value;
    setPlusStatus(cached === "1" ? true : cached === "0" ? false : null);
    let cancelled = false;
    const epoch = plusEpochRef.current;
    setCustomCategories([]);
    profileOkRef.current = false;
    authedFetch("/api/profile")
      .then((data) => {
        if (cancelled) return;
        setPlusInfo((prev) => prev || data.plus || null);
        setCustomCategories(normalizeCustomCategories(data.categories));
        if (epoch === plusEpochRef.current) applyPlusStatus(!!data.isPlus);
        profileOkRef.current = true;
      })
      .catch(() => {
        // alınamazsa son bilinen değer kullanılmaya devam eder; bağlantı dönünce
        // yeniden denenir (bkz. reloadProfile ve "yeniden bağlanma" effect'i)
      });
    return () => {
      cancelled = true;
    };
  }, [plusStatusKey, applyPlusStatus]);
  const profileOkRef = useRef(false);
  const reloadProfile = useCallback(async () => {
    if (!plusStatusKey) return;
    const epoch = plusEpochRef.current;
    const data = await authedFetch("/api/profile");
    setPlusInfo(data.plus || null);
    setCustomCategories(normalizeCustomCategories(data.categories));
    if (epoch === plusEpochRef.current) applyPlusStatus(!!data.isPlus);
    profileOkRef.current = true;
  }, [plusStatusKey, applyPlusStatus]);

  // Aile durumu (üyelik, aile reisi, yönetim yetkisi, davet kodu, Plus/kilit)
  // canlı yenilenir: açılışta, Aileler ekranı açılınca, uygulama arka plandan
  // dönünce ve uygulama açıkken aralıklarla (bkz. src/familySync.js). Sıra
  // korumalı: geç gelen eski yanıt yeni durumu geri almaz; hata boş liste
  // sayılmaz. İçerik değişmediyse state referansı korunur.
  const applyFamiliesRef = useRef(null);
  applyFamiliesRef.current = (split) => {
    setIsPlus(split.isPlus);
    applyPlusStatus(split.isPlus);
    // Çevrimdışı kopya: yalnızca sunucunun doğruladığı (üye + Plus) ailelerinki kalır.
    if (offlineCacheUid) offlineCache.retainFamilies(offlineCacheUid, split.families.map((f) => ({ id: f.id, name: f.name })), { isPlus: !!split.isPlus }).catch(() => {});
    // Üyeliği sunucuda doğrulanamayan aile (profilde var, üye listesinde yok)
    // veri yüklemeye ve hedef listelerine girmez; yalnızca Aileler ekranında
    // "tekrar katıl / ayrıl" kartı olarak görünür.
    setFamilies((prev) => (sameData(prev, split.families) ? prev : split.families));
    setLockedFamilies((prev) => (sameData(prev, split.locked) ? prev : split.locked));
    setUnverifiedFamilies((prev) => (sameData(prev, split.unverified) ? prev : split.unverified));
  };
  const familySyncRef = useRef(null);
  if (!familySyncRef.current) {
    familySyncRef.current = createFamilySync({
      request: (name) => fetchFamilies(name),
      apply: (split) => applyFamiliesRef.current(split),
      isVisible: () => typeof document === "undefined" || document.visibilityState !== "hidden",
    });
  }
  const familySync = familySyncRef.current;
  const personNameRef = useRef(personName);
  personNameRef.current = personName;

  // Aile/Plus bilgisi sunucudan alınamadı mı (ağ hatası)? Öyleyse yeniden bağlanma
  // effect'i başarılı olana dek tekrar dener.
  const [familiesSyncFailed, setFamiliesSyncFailed] = useState(false);
  const loadFamiliesState = useCallback(async () => {
    const result = await familySync.load({ name: personNameRef.current });
    if (result.status === "applied") setFamiliesSyncFailed(false);
    else if (result.status === "error") setFamiliesSyncFailed(true);
    // Daha yeni bir istek yoldaysa "yüklendi" kararını o verir.
    if (result.status !== "stale" && result.status !== "skipped") setFamiliesLoaded(true);
    return result;
  }, [familySync]);

  // Kullanıcının kendi aile / Plus işlemi: yoldaki yenilemeler geçersiz olur,
  // işlem sürerken arka plan yenilemesi yapılmaz, bitince güncel durum alınır.
  const runFamilyChange = useCallback(
    async (action) => {
      const end = familySync.beginChange();
      try {
        return await action();
      } catch (e) {
        // Sunucu reddettiyse (ör. sahiplik bu arada devredildi) ekrandaki
        // bilgi muhtemelen eski: işlem bitince güncel durum alınır.
        end();
        loadFamiliesState();
        throw e;
      } finally {
        end();
      }
    },
    [familySync, loadFamiliesState]
  );

  // Hesap değişince önceki hesabın aile durumu ekrandan kalkar, zamanlayıcı
  // durur, yoldaki yanıtlar atılır. (Aşağıdaki yükleme effect'inden ÖNCE.)
  const familyAccountUid = authUser ? authUser.uid : null;
  useEffect(() => {
    familySync.setAccount(familyAccountUid);
    setFamilies([]);
    setLockedFamilies([]);
    setUnverifiedFamilies([]);
    setLockedSummaries({});
    setIsPlus(false);
    setFamiliesLoaded(false);
    return () => familySync.setAccount(null);
  }, [familyAccountUid, familySync]);

  // Açılışta ve görünen ad değişince (ad sunucudaki üye kaydına da yazılır).
  useEffect(() => {
    if (familyAccountUid) loadFamiliesState();
  }, [familyAccountUid, personName, loadFamiliesState]);

  // ---------- Plus aboneliği ----------
  const accountUidRef = useRef(null);
  accountUidRef.current = familyAccountUid;
  const applyPlusDetails = useCallback(
    (uid, data) => {
      if (accountUidRef.current !== uid || !data) return data; // bu arada hesap değişti
      setPlusInfo(data.plus || null);
      applyPlusStatus(!!data.isPlus);
      return data;
    },
    [applyPlusStatus]
  );
  const syncPlus = useCallback(
    () => runFamilyChange(async () => applyPlusDetails(familyAccountUid, await syncSubscriptionOnServer())),
    [runFamilyChange, applyPlusDetails, familyAccountUid]
  );
  const refreshPlusInfo = useCallback(async () => {
    const uid = accountUidRef.current;
    if (uid) applyPlusDetails(uid, await authedFetch("/api/profile").catch(() => null));
  }, [applyPlusDetails]);

  // Aile planı: aile hazır kurulur / bağlanır, uygulama o ailede açılır.
  const attachFamilyPlan = useCallback(
    async (familyId) => {
      const name = personNameRef.current;
      await runFamilyChange(() =>
        setupFamilyPlan({
          familyId,
          memberName: name,
          name: name ? translate("families.defaultPlanName", { name }) : translate("families.defaultPlanNameEmpty"),
        })
      );
      await Promise.all([loadFamiliesState(), refreshPlusInfo()]);
    },
    [runFamilyChange, loadFamiliesState, refreshPlusInfo]
  );
  const planSetupTriedRef = useRef(null);
  const handlePlusPurchased = useCallback(
    async (plus) => {
      if (plus.plan !== "family") {
        await loadFamiliesState();
        return;
      }
      planSetupTriedRef.current = accountUidRef.current;
      // Bağlanamazsa (iki ailenin reisi / yer yok) Aileler ekranı nedenini gösterir.
      if (plus.needsFamily) await attachFamilyPlan().catch(() => loadFamiliesState());
      else await loadFamiliesState();
      setModalView("families");
    },
    [attachFamilyPlan, loadFamiliesState]
  );
  // Satın aldıktan hemen sonra uygulama kapandıysa aile bir sonraki açılışta
  // kurulur. Yalnızca plan hiçbir aileye bağlanmamışken ve hesap başına bir kez.
  useEffect(() => {
    if (!plusInfo?.firstSetup || !plusInfo.needsFamily || modalView === "plus" || planSetupTriedRef.current === familyAccountUid) return;
    planSetupTriedRef.current = familyAccountUid;
    attachFamilyPlan().catch(() => {});
  }, [plusInfo, modalView, familyAccountUid, attachFamilyPlan]);
  // Bekleyen ödemeler (bkz. billing.js startBilling): Play'de etkin abonelik var
  // ama sunucu bilmiyorsa bir kez eşitlenir.
  const billingUid = authUser && !authUser.isAnonymous ? authUser.uid : null;
  const plusSource = plusInfo ? plusInfo.source || "none" : null;
  const billingStartedRef = useRef(null);
  useEffect(() => {
    if (!billingUid || !plusSource || billingStartedRef.current === billingUid || billingAvailability() !== "ready") return;
    billingStartedRef.current = billingUid;
    startBilling(billingUid)
      .then((active) => (active && plusSource !== "own" ? syncPlus() : null))
      .then((data) => (data?.isPlus ? loadFamiliesState() : null))
      .catch(() => {});
  }, [billingUid, plusSource, syncPlus, loadFamiliesState]);
  // Plus / Aileler / Hesabım ekranı açılınca plan bilgisi güncellenir.
  useEffect(() => {
    if (modalView === "plus" || modalView === "families" || modalView === "account") refreshPlusInfo();
  }, [modalView, refreshPlusInfo]);

  const familiesModalOpen = modalView === "families";
  const hasAnyFamily = families.length + lockedFamilies.length + unverifiedFamilies.length > 0;

  // Aileler ekranı açılınca hemen güncel bilgi.
  useEffect(() => {
    if (familiesModalOpen && familyAccountUid) loadFamiliesState();
  }, [familiesModalOpen, familyAccountUid, loadFamiliesState]);

  // Uygulama açıkken aralıklı yenileme (yalnızca ailesi olan kullanıcıda ya
  // da Aileler ekranı açıkken; uygulama görünür değilken istek atılmaz).
  useEffect(() => {
    if (!familyAccountUid) return undefined;
    familySync.setPolling(familiesModalOpen ? FAMILY_POLL_OPEN_MS : hasAnyFamily ? FAMILY_POLL_MS : 0);
    return () => familySync.stopPolling();
  }, [familyAccountUid, familiesModalOpen, hasAnyFamily, familySync]);

  // Arka plandan dönüş: web'de görünürlük, Android'de ayrıca "resume".
  useEffect(() => {
    if (!familyAccountUid) return undefined;
    const refresh = () => familySync.load({ background: true }).then((r) => {
      if (r.status === "applied" || r.status === "error") setFamiliesLoaded(true);
    });
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    let cancelled = false;
    let handle = null;
    if (Capacitor.isNativePlatform()) {
      CapacitorApp.addListener("resume", refresh).then((h) => (cancelled ? h.remove() : (handle = h)));
    }
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      if (handle) handle.remove();
    };
  }, [familyAccountUid, familySync]);

  useEffect(() => {
    // Bildirimler (tarif hazır/başarısız, aile "canı çekti") yalnızca Android
    // uygulamasına gider: giriş yapılınca YALNIZCA native uygulamada izin
    // istenip FCM token'ı kaydedilir (bkz. nativeFcmToken). Web'de bildirim
    // izni istenmez, token kaydedilmez; eskiden kurulmuş web push sökülür.
    if (!authUser) return;
    if (!Capacitor.isNativePlatform()) {
      retireWebPushForAccount(authUser.uid).catch(() => {});
      return;
    }
    let cancelled = false;
    // Sahiplik doğrulama mesajı (sessiz, data-only) kayıttan ÖNCE dinlenir:
    // sunucu mesajı kayıt yanıtından önce gönderebilir.
    const removers = [];
    PushNotifications.addListener("pushNotificationReceived", (n) => handlePushVerifyMessage(n?.data)).then((h) =>
      cancelled ? h.remove() : removers.push(() => h.remove())
    );
    (async () => {
      const token = await nativeFcmToken();
      if (token && !cancelled) {
        try {
          await registerFcmToken(token);
        } catch (e) {
          // kaydedilemezse sessizce geç, bir sonraki oturumda tekrar denenir
        }
      }
    })();
    return () => {
      cancelled = true;
      removers.forEach((remove) => remove());
    };
  }, [authUser]);

  // Sunucudan gelen sent/attempted/recipientCount bilgisini (bkz. api/notify.js)
  // birden fazla aileye kaydedilmiş bir tarif için topluyor, çağıran taraf
  // (RecipeDetail/Sidebar) bunu "gönderildi" ile "kimseye ulaşmadı" arasında
  // ayrım yapıp kullanıcıya göstermek için kullanıyor.
  const handleSendNotification = useCallback(async (recipe) => {
    const familyScopes = (recipe._scopes || [recipe._scope]).filter((s) => s && s !== PERSONAL);
    if (!familyScopes.length) return { sent: 0, attempted: 0, recipientCount: 0 };
    const results = await Promise.all(
      familyScopes.map((familyId) =>
        sendFamilyNotification(familyId, recipe.id, recipe.title || "bir yemek", personName)
      )
    );
    return results.reduce(
      (acc, r) => ({
        sent: acc.sent + (r?.sent || 0),
        attempted: acc.attempted + (r?.attempted || 0),
        recipientCount: acc.recipientCount + (r?.recipientCount || 0),
        error: acc.error || r?.error || null,
      }),
      { sent: 0, attempted: 0, recipientCount: 0, error: null }
    );
  }, [personName]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = storageGet("person-name");
        if (!cancelled && res && res.value) setPersonName(res.value);
      } catch (e) {
        // henüz isim girilmemiş
      } finally {
        if (!cancelled) setNameLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSaveName = async () => {
    const trimmed = nameDraft.trim();
    if (!trimmed) return;
    setPersonName(trimmed);
    try {
      storageSet("person-name", trimmed);
    } catch (e) {
      // yazma başarısız olsa da yerel görünüm güncel kalsın
    }
  };

  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);

      // ?openRecipe= : eskiden gösterilmiş bir web bildirimine tıklanınca
      // (firebase-messaging-sw.js) doğrudan o tarife gitmek için. Web push
      // artık kapalı; bağlantı geriye uyum için okunmaya devam ediyor.
      // QR paylaşım bağlantısı tarayıcıda/uygulamada açıldıysa (?recipeShare=…).
      const shareToken = readShareTokenFromLocation(window.location);
      if (shareToken) {
        const url = new URL(window.location.href);
        url.searchParams.delete(SHARE_PARAM);
        window.history.replaceState({}, "", url);
        setPendingShareToken(shareToken);
        return;
      }

      const openRecipeId = params.get("openRecipe");
      if (openRecipeId) {
        setPendingRecipeId(openRecipeId);
        const url = new URL(window.location.href);
        url.searchParams.delete("openRecipe");
        window.history.replaceState({}, "", url);
      }

      const directLink = params.get("link");
      if (directLink && directLink.trim()) {
        setLink(directLink.trim());
        setView("add");
        return;
      }

      // Android paylaşım hedefi (manifest.json share_target) buraya
      // ?title=&text=&url= ile GET yapıyor; TikTok/YouTube linkini ayıklıyoruz.
      const combined = [params.get("url"), params.get("text"), params.get("title")]
        .filter(Boolean)
        .join(" ");
      if (combined) {
        const found = combined.match(/https?:\/\/[^\s]+/g) || [];
        const sharedLink =
          found.find((u) => /tiktok\.com|youtu\.be|youtube\.com|instagram\.com/i.test(u)) || found[0];
        if (sharedLink) {
          setLink(sharedLink);
          setView("add");
        }
      }
    } catch (e) {
      // URL okunamazsa sessizce geç
    }
  }, []);

  // --- Capacitor native kabuğuna özel entegrasyonlar (Android + iOS) ---
  // Aşağıdaki useEffect'ler web'de/Vercel'deki normal tarayıcı sürümünde hiç
  // çalışmaz (Capacitor.isNativePlatform() orada false döner). İkisi (splash,
  // bildirime tıklama) hem Android hem iOS'ta çalışır; ShareReceiver ve donanım
  // backButton'ı ise (isAndroidNative) sadece Android'de - iOS'ta ne özel bir
  // paylaşım plugin'i ne de donanım geri tuşu var.

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    // Eskiden React mount olur olmaz (boş deps ile) kapanıyordu — ama mount,
    // Firebase'in oturum durumunu (authChecked) henüz belirlemeden önce olduğu
    // için splash görseli erken kapanıp arkasından kısa süreliğine krem renkli
    // "yükleniyor" ekranı (bkz. aşağıdaki !authChecked dalı) görünüyordu.
    // Artık authChecked true olana kadar (yani gösterilecek ilk gerçek ekran
    // - giriş ekranı ya da ana liste - belli olana kadar) bekleniyor.
    if (!authChecked) return;
    SplashScreen.hide();
    // NativeSplash yalnızca Android'in kendi tam ekran splash overlay'i için var
    // (bkz. isAndroidNative tanımı, üstteki importlar) - iOS'ta bu plugin hiç
    // bulunmuyor, SplashScreen.hide() tek başına yeterli (@capacitor/splash-screen
    // her iki platformda da destekleniyor).
    if (isAndroidNative) NativeSplash.hide().catch(() => {});
  }, [authChecked]);

  useEffect(() => {
    // Android'in paylaşım menüsünden ("Tarif Kutusu") ACTION_SEND ile gelen
    // TikTok/Instagram/YouTube linkini, yukarıdaki web share_target akışıyla
    // aynı mantıkla (regex ile URL ayıklama) "Yeni Tarif Çıkar" ekranına aktarır.
    // Uygulama kapalıyken paylaşılırsa getInitialShare, açıkken paylaşılırsa
    // "shareReceived" olayı bu veriyi taşır. ShareReceiver, sadece Android'de
    // yazılmış özel bir native plugin (bkz. isAndroidNative) - bu turda iOS için
    // bir Share Extension yazılmadı, o yüzden iOS'ta bu efekt hiç çalışmıyor.
    if (!isAndroidNative) return;
    const applyShared = (data) => {
      if (!data) return;
      const combined = [data.text, data.title].filter(Boolean).join(" ");
      const found = combined.match(/https?:\/\/[^\s]+/g) || [];
      const sharedLink =
        found.find((u) => /tiktok\.com|youtu\.be|youtube\.com|instagram\.com/i.test(u)) || found[0];
      if (sharedLink) {
        setLink(sharedLink);
        setView("add");
      }
    };
    ShareReceiver.getInitialShare().then(applyShared).catch(() => {});
    let listenerHandle;
    ShareReceiver.addListener("shareReceived", applyShared).then((h) => {
      listenerHandle = h;
    });
    return () => {
      if (listenerHandle) listenerHandle.remove();
    };
  }, []);

  useEffect(() => {
    // "Canı çekti" bildirimine tıklanınca (uygulama kapalıyken/arka plandayken/
    // açıkken hepsinde) doğrudan o tarifi açar - data payload'ındaki recipeId,
    // api/notify.js'in sendFcmMessage'a geçtiği aynı id (bkz. aşağıdaki
    // pendingRecipeId + recipes effect'i, gerçek navigasyonu o yapıyor).
    if (!Capacitor.isNativePlatform()) return;
    let listenerHandle;
    PushNotifications.addListener("pushNotificationActionPerformed", (action) => {
      const data = action?.notification?.data || {};
      if (data.recipeId) {
        pendingRecipeScopeRef.current = data.scope === "family" && data.familyId ? data.familyId : PERSONAL;
        setPendingRecipeId(data.recipeId);
      } else if (data.type === "recipe_failed" && data.link) {
        // Paylaşım panelinden başlatılan tarif oluşturulamadı: eski "Yeni Tarif
        // Çıkar" formunu linkle açıp elle (ekran görüntüsüyle vb.) denetsin.
        setLink(data.link);
        setView("add");
      }
    }).then((h) => {
      listenerHandle = h;
    });
    return () => {
      if (listenerHandle) listenerHandle.remove();
    };
  }, []);

  useEffect(() => {
    // Android donanım geri tuşu: önce açık modal, sonra drawer, sonra ekran
    // içi "geri" (Header'daki ok ile aynı davranış: her zaman listeye döner),
    // hiçbiri yoksa uygulamayı kapatmadan arka plana alır. iOS'ta donanım geri
    // tuşu diye bir şey yok - backButton olayı hiç ateşlenmez ama gereksiz bir
    // native listener kaydetmemek için burada da isAndroidNative kontrolü var.
    if (!isAndroidNative) return;
    let listenerHandle;
    CapacitorApp.addListener("backButton", () => {
      if (appUpdateGate.isRequired()) {
        // Güncelleme penceresi geri tuşuyla kapanmaz; uygulama arka plana alınır.
        CapacitorApp.minimizeApp();
      } else if (openRoundingSheet.close) {
        openRoundingSheet.close();
      } else if (offlineInfo) {
        closeOfflineInfo();
      } else if (qrScanOpen) {
        closeQrScan();
      } else if (shareQrFor) {
        closeShareQr();
      } else if (transferModal) {
        setTransferModal(null);
      } else if (categoryModal) {
        setCategoryModal(null);
      } else if (limitModalOpen) {
        setLimitModalOpen(false);
      } else if (languageModalOpenRef.current) {
        languageModalCloseRef.current();
      } else if (modalView === "plus" && plusBackRef.current) {
        plusBackRef.current();
      } else if (modalView) {
        closeModal();
      } else if (menuOpen) {
        setMenuOpen(false);
      } else if (view !== "list") {
        closeActiveScreen();
      } else {
        CapacitorApp.minimizeApp();
      }
    }).then((h) => {
      listenerHandle = h;
    });
    return () => {
      if (listenerHandle) listenerHandle.remove();
    };
  }, [view, menuOpen, modalView, limitModalOpen, categoryModal, transferModal, qrScanOpen, shareQrFor, closeActiveScreen, closeModal, closeQrScan, closeShareQr, offlineInfo, closeOfflineInfo]);

  // Yalnızca başarıyla yüklenmiş tarif kovaları (gösterim = onaylı veri +
  // bekleyen değişiklikler). Yüklenemeyen kova burada hiç yer almaz; boş liste
  // olarak gösterilmez ve üzerine yazılmaz.
  const recipeBuckets = useMemo(() => {
    const out = {};
    Object.values(storeState).forEach((snap) => {
      if (snap.bucket === "recipes" && snap.data) out[snap.scope] = snap.data;
    });
    return out;
  }, [storeState]);
  const [saveTargets, setSaveTargets] = useState([PERSONAL]);

  // Sunucudan tazeleme (resume, bildirim, "tekrar dene"). Hata olursa eldeki
  // doğru liste korunur (stale), hiç yüklenmemişse kova "error" durumunda kalır.
  const refreshRecipeBucket = useCallback((scopeKey) => {
    if (!auth.currentUser) return Promise.resolve();
    return dataStore.refresh("recipes", scopeKey);
  }, []);
  const loadRecipeBucket = refreshRecipeBucket;

  // Grup 5 (B1): misafir -> hesap taşıması. Her açılışta ve oturum değişince
  // (hangi cihaz olursa olsun): cihazda bilet varsa talep edilir, sunucudaki yarım
  // taşımalar sürdürülür. Sonuç Hesabım dışında da (üst bant) görünür.
  const [guestMerge, setGuestMerge] = useState(null); // { uid, status, recipes, ... } | null
  const guestMergeRunRef = useRef(0);
  const runGuestMergeSync = useCallback(async () => {
    const user = auth.currentUser;
    if (!user || user.isAnonymous) return null;
    const run = ++guestMergeRunRef.current;
    const summary = await syncGuestMerge({ user, storage: safeLocalStorage(), call: guestMergeCall }).catch(() => null);
    if (run !== guestMergeRunRef.current || auth.currentUser?.uid !== user.uid) return null;
    if (summary) setGuestMerge({ ...summary, uid: user.uid, dismissed: false });
    if (summary && (summary.status === "done" || summary.status === "merging")) {
      await Promise.all([
        loadRecipeBucket(PERSONAL),
        dataStore.refresh("shopping-list", PERSONAL),
        dataStore.refresh("pantry-items", PERSONAL),
        loadFamiliesState(),
      ]).catch(() => {});
    }
    return summary;
  }, [loadRecipeBucket, loadFamiliesState]);
  const guestMergeUid = authChecked && authUser && !authUser.isAnonymous ? authUser.uid : null;
  useEffect(() => {
    if (!guestMergeUid) return undefined;
    let cancelled = false;
    let timer;
    let attempts = 0;
    const tick = async () => {
      const summary = await runGuestMergeSync();
      // Başka bir istek taşımayı yürütüyorsa (kilit) birkaç kez yeniden bakılır.
      if (!cancelled && summary?.status === "merging" && attempts < 6) {
        attempts++;
        timer = setTimeout(tick, 4000 * attempts);
      }
    };
    tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [guestMergeUid, runGuestMergeSync]);
  const visibleGuestMerge = guestMerge && guestMerge.uid === guestMergeUid && !guestMerge.dismissed ? guestMerge : null;

  useEffect(() => {
    if (!Capacitor.isNativePlatform() || !authUser) return;
    let cancelled = false;
    const handles = [];
    const keep = (h) => (cancelled ? h.remove() : handles.push(h));
    // Job aile listesine de yazabildiği için (paylaşım panelinde aile seçilince)
    // dönüşte üyesi olunan ailelerin listeleri de tazeleniyor.
    CapacitorApp.addListener("resume", () => {
      refreshRecipeBucket(PERSONAL);
      familiesRef.current.forEach((f) => refreshRecipeBucket(f.id));
      jobAttentionLoaderRef.current?.();
    }).then(keep);
    PushNotifications.addListener("pushNotificationReceived", (notification) => {
      const data = notification?.data || {};
      if (data.type === "family_crave" && data.recipeId) {
        // Ön planda: sistem bildirimi yok → uygulama içi bant (8 sn).
        if (data.familyId) refreshRecipeBucket(data.familyId);
        setCraveBanner({ body: notification?.body || "", recipeId: data.recipeId, familyId: data.familyId || null });
        if (craveBannerTimerRef.current) clearTimeout(craveBannerTimerRef.current);
        craveBannerTimerRef.current = setTimeout(() => setCraveBanner(null), 8000);
        return;
      }
      if (data.type === "recipe_failed" && data.saveFailed) {
        jobAttentionLoaderRef.current?.();
        return;
      }
      if (data.type !== "recipe_ready") return;
      refreshRecipeBucket(data.scope === "family" && data.familyId ? data.familyId : PERSONAL);
      // Birden fazla yere kaydedilen tarif: diğer aile listeleri de tazelenir;
      // kısmi kayıt olduysa "Tekrar dene" bandı için uyarılar yeniden okunur.
      String(data.familyIds || "")
        .split(",")
        .filter((id) => id && id !== data.familyId)
        .forEach((id) => refreshRecipeBucket(id));
      jobAttentionLoaderRef.current?.();
    }).then(keep);
    return () => {
      cancelled = true;
      handles.forEach((h) => h.remove());
    };
  }, [authUser, refreshRecipeBucket]);

  // Oturum (uid) değişince önceki hesabın verisi ve bekleyen yazımları atılır.
  const authUid = authUser ? authUser.uid : null;
  useEffect(() => {
    dataStore.reset();
    offlineCacheUid = authUid;
    if (!authUid) return;
    dataStore.load("recipes", PERSONAL);
  }, [authUid]);

  // Çevrimdışı kopya: oturum belli olunca başka hesapların kopyası silinir (oturum
  // yoksa hepsi), bu hesabınki okunur. Gösterim yalnızca kişisel liste ağ/sunucu
  // hatasıyla yüklenemediğinde (bkz. offlineView).
  const [offlineSnap, setOfflineSnap] = useState(null);
  const personalLoadFailed = personalRecipesSnap?.status === BUCKET_STATUS.ERROR;
  const personalLoadError = personalLoadFailed ? personalRecipesSnap.error : null;
  useEffect(() => {
    setOfflineSnap(null);
    if (!authChecked) return undefined;
    let cancelled = false;
    offlineCache
      .purgeExcept(authUid)
      .catch(() => {})
      .then(() => (authUid ? offlineCache.read(authUid) : null))
      .then((snap) => {
        if (!cancelled) setOfflineSnap(snap);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [authChecked, authUid]);
  // Oturum içinde bağlantı koptuysa en güncel kopya yeniden okunur; hesap sunucuda
  // silinmiş/geçersizse (401) bu cihazdaki kopyası da silinir.
  useEffect(() => {
    if (!personalLoadError || !authUid) return undefined;
    if (personalLoadError.status === 401) {
      offlineCache.purge(authUid).catch(() => {});
      setOfflineSnap(null);
      return undefined;
    }
    let cancelled = false;
    offlineCache
      .read(authUid)
      .then((snap) => {
        if (!cancelled) setOfflineSnap(snap);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [personalLoadError, authUid]);
  const offlineError = personalLoadError && isOfflineError(personalLoadError) ? personalLoadError : null;
  const offlineView = offlineError && offlineSnap && offlineSnap.buckets && offlineSnap.buckets.personal ? offlineSnap : null;
  // Gösterim için: çevrimdışıyken sunucudan yüklenemeyen listelerin yerine cihazdaki
  // son onaylı kopya. Yazma yolları (mutateRecipes → dataStore) bunu hiç görmez.
  const viewBuckets = useMemo(() => {
    if (!offlineView) return recipeBuckets;
    const out = { ...recipeBuckets };
    Object.entries(offlineView.buckets).forEach(([scope, entry]) => {
      if (!out[scope]) out[scope] = entry.data;
    });
    return out;
  }, [recipeBuckets, offlineView]);
  // Çevrimdışı açılışta aile listesi sunucudan alınamaz: son doğrulanan aileler gösterilir.
  const viewFamilies = useMemo(
    () => (offlineView && families.length === 0 && Array.isArray(offlineView.meta?.families) ? offlineView.meta.families : families),
    [offlineView, families]
  );

  // Yeniden bağlanma: uygulama internetsiz açıldıysa (ya da aile/Plus bilgisi
  // alınamadıysa) liste, aileler, Plus ve profil sunucudan BAŞARILI olana dek
  // yeniden istenir: "online" olayında, uygulama öne gelince ve bu durum sürdükçe
  // aralıklarla. Eskiden yalnız "online" anında BİR kez deneniyordu; ağ o an
  // henüz hazır değilse Plus/aile bilgisi uygulama kapanana dek boş kalıyor ve
  // "Aileye taşı veya kopyala" düğmeleri kayboluyordu (26 Kasım, telefonda).
  const resyncNeeded = !!offlineError || familiesSyncFailed;
  const resync = useCallback(async () => {
    dataStore.refresh("recipes", PERSONAL);
    familiesRef.current.forEach((f) => dataStore.refresh("recipes", f.id));
    await loadFamiliesState();
    if (!profileOkRef.current) reloadProfile().catch(() => {});
  }, [loadFamiliesState, reloadProfile]);
  useEffect(() => {
    if (!authUid) return undefined;
    window.addEventListener("online", resync);
    return () => window.removeEventListener("online", resync);
  }, [authUid, resync]);
  useEffect(() => {
    if (!authUid || !resyncNeeded) return undefined;
    const onVisible = () => {
      if (document.visibilityState === "visible") resync();
    };
    document.addEventListener("visibilitychange", onVisible);
    const timer = setInterval(() => {
      if (document.visibilityState !== "hidden") resync();
    }, RESYNC_INTERVAL_MS);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [authUid, resyncNeeded, resync]);

  useEffect(() => {
    if (!familiesLoaded) return;
    families.forEach((f) => dataStore.ensureLoaded("recipes", f.id));
  }, [familiesLoaded, families]);

  // Erişimi biten aile (üyelikten çıkarıldı, aile silindi, kilitlendi ya da
  // üyelik doğrulanamıyor): o ailenin tarif / alışveriş / kiler verisi
  // bellekten atılır; yalnızca sunucunun yeni yanıtıyla olur (hata listeyi
  // boşaltmaz). Erişim geri gelirse yukarıdaki effect yeniden yükler.
  const prevFamilyIdsRef = useRef([]);
  useEffect(() => {
    const ids = families.map((f) => f.id);
    prevFamilyIdsRef.current.forEach((id) => {
      if (!ids.includes(id)) dataStore.dropScope(id);
    });
    prevFamilyIdsRef.current = ids;
  }, [families]);

  // Kilitli aileler (Plus kapalı): bellekteki tam veri atılır, yalnızca kart
  // özeti istenir. Sunucu da tam veriyi zaten vermez (403 family_locked).
  useEffect(() => {
    let cancelled = false;
    lockedFamilies.forEach((f) => dataStore.dropScope(f.id));
    const ids = new Set(lockedFamilies.map((f) => f.id));
    setLockedSummaries((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => ids.has(id))));
    lockedFamilies.forEach((f) => {
      const qs = new URLSearchParams({ bucket: "recipes", scope: "family", familyId: f.id, summary: "1" }).toString();
      authedFetch(`/api/data?${qs}`)
        .then((data) => {
          if (!cancelled && Array.isArray(data?.summary)) setLockedSummaries((prev) => ({ ...prev, [f.id]: data.summary }));
        })
        .catch(() => {});
    });
    return () => {
      cancelled = true;
    };
  }, [lockedFamilies]);

  // Yüklenemeyen tarif kovaları (ilk yükleme hatası) ve tazelenemeyenler.
  const recipeLoadProblems = useMemo(() => {
    const scopes = [PERSONAL, ...families.map((f) => f.id)];
    const failed = [];
    const stale = [];
    scopes.forEach((scope) => {
      const snap = storeState[`recipes|${scope}`];
      if (!snap) return;
      if (snap.status === BUCKET_STATUS.ERROR) failed.push(scope);
      else if (snap.stale) stale.push(scope);
    });
    return { failed, stale };
  }, [storeState, families]);
  const retryRecipeLoads = useCallback(() => {
    [...recipeLoadProblems.failed, ...recipeLoadProblems.stale].forEach((scope) => dataStore.refresh("recipes", scope));
  }, [recipeLoadProblems]);

  const familyNameById = useMemo(() => {
    const map = {};
    [...viewFamilies, ...lockedFamilies].forEach((f) => {
      map[f.id] = f.name;
    });
    return map;
  }, [viewFamilies, lockedFamilies]);

  // Aynı tarif birden fazla yere (kişisel + bir ya da iki aile) kaydedilebiliyor —
  // her yerde AYNI id'yle saklanıyor. Burada id'ye göre tekilleştirip, o tarifin
  // ait olduğu tüm yerleri "_scopes" dizisinde topluyoruz ki "Yemekler" listesinde
  // aynı yemek birden fazla kez görünmesin.
  const recipes = useMemo(() => {
    const byId = new Map();
    const addFrom = (scopeKey, list) => {
      list.forEach((r) => {
        const existing = byId.get(r.id);
        if (existing) {
          existing._scopes.push(scopeKey);
        } else {
          byId.set(r.id, { ...r, _scopes: [scopeKey] });
        }
      });
    };
    addFrom(PERSONAL, viewBuckets[PERSONAL] || []);
    viewFamilies.forEach((f) => addFrom(f.id, viewBuckets[f.id] || []));
    // Kilitli aile tarifleri yalnızca kart olarak (özet; malzeme/yapılış yok).
    // Aynı tarif erişilebilir bir listede de varsa o kopya kullanılır ve kilitli
    // ailenin kapsamı ona EKLENMEZ (değişiklikler kilitli aileye yazılmaya
    // çalışılmasın).
    lockedFamilies.forEach((f) => {
      (lockedSummaries[f.id] || []).forEach((r) => {
        if (r && r.id != null && !byId.has(r.id)) byId.set(r.id, { ...r, ingredients: [], instructions: [], _scopes: [f.id], _lockedFamily: true });
      });
    });
    return Array.from(byId.values());
  }, [viewBuckets, viewFamilies, lockedFamilies, lockedSummaries]);

  // Free hesapta sınırı aşan en yeni kişisel tarifler kilitli (bkz.
  // src/recipeLocks.js). Türetilmiş durum: Redis'e yazılmaz; Plus açılınca,
  // tarif silinince kendiliğinden yeniden hesaplanır. Yalnızca kişisel liste
  // sayılır; aile listeleri ayrı kapsam (Free hesap zaten ailede olamaz).
  const lockedIds = useMemo(
    () =>
      plusStatus === null
        ? new Set()
        : lockedRecipeIds(viewBuckets[PERSONAL] || [], { isPlus: plusStatus, limit: FREE_RECIPE_LIMIT }),
    [plusStatus, viewBuckets]
  );
  // Plus kapalıyken aile tariflerinin tamamı kilitli (Grup 4) — aynı yeşil
  // örtü ve kilit (LockedOverlay); kişisel sınır kilidiyle aynı yol.
  const lockedFamilyRecipeIds = useMemo(() => new Set(recipes.filter((r) => r._lockedFamily).map((r) => r.id)), [recipes]);
  const isRecipeLocked = useCallback(
    (recipeOrId) => {
      if (recipeOrId && typeof recipeOrId === "object" && recipeOrId._lockedFamily) return true;
      const id = typeof recipeOrId === "string" ? recipeOrId : recipeOrId?.id;
      return !!id && (lockedIds.has(id) || lockedFamilyRecipeIds.has(id));
    },
    [lockedIds, lockedFamilyRecipeIds]
  );

  // Özel kategoriler (bkz. shared/categories.js). Kendi listem profilde (sunucuda
  // atomik, kimlikli); tarif kategorisini ad + categoryRef olarak taşır. Seçiciler
  // kaydedilecek yerlere göre: sabitler + kendi kategorilerim + o yerlerin
  // tariflerinde geçen kategoriler (aile üyelerininkiler "Ad (Kişi)" görünür).
  // Bağsız (eski) aile tariflerinin kategori sahibi: ekleyenin adı o ailenin üye
  // listesinde tek eşleşmeyse o üye (bkz. shared/categories.js legacyCategoryRef).
  const legacyRefIndex = useMemo(() => {
    const map = new Map();
    families.forEach((f) => {
      const list = recipeBuckets[f.id] || [];
      map.set(f.id, { members: f.members || [], siblings: list.filter((r) => r && r.categoryRef) });
    });
    return map;
  }, [families, recipeBuckets]);
  const legacyRefOf = useCallback(
    (r) => {
      if (!r || r.categoryRef) return null;
      const scopes = r._scopes || [r._scope];
      if (scopes.includes(PERSONAL)) return null;
      for (const s of scopes) {
        const entry = legacyRefIndex.get(s);
        const ref = entry ? legacyCategoryRef(r, entry.members, entry.siblings) : null;
        if (ref) return ref;
      }
      return null;
    },
    [legacyRefIndex]
  );
  const categoryCtx = useMemo(
    () => ({ me: { uid: authUser?.uid || "", name: personName || "" }, mine: customCategories, legacyRefOf }),
    [authUser, personName, customCategories, legacyRefOf]
  );
  const categoryRequest = useCallback(
    async (action, body) => {
      try {
        const profile = await authedFetch("/api/profile", { method: "POST", body: { action, ...body } });
        setCustomCategories(normalizeCustomCategories(profile && profile.categories));
        return profile;
      } catch (e) {
        if (e && typeof e.code === "string" && e.code.startsWith("category_")) throw new Error(t(`categories.error.${e.code}`, { max: CATEGORY_NAME_MAX }));
        throw e;
      }
    },
    [t]
  );
  const describeCategory = useCallback((r) => categoryOf(r, categoryCtx), [categoryCtx]);
  const categoryOptionsFor = useCallback(
    // Kova kayıtları hangi listeden geldiklerini (_scopes) taşısın: bağsız aile tarifinin
    // kategori sahibi listeye göre çözülür (legacyRefOf).
    (scopes) => categoryOptions(categoryCtx, (scopes && scopes.length ? scopes : [PERSONAL]).flatMap((s) => (recipeBuckets[s] || []).map((r) => ({ ...r, _scopes: [s] })))),
    [categoryCtx, recipeBuckets]
  );
  const memberNameByUid = useMemo(() => {
    const map = {};
    families.forEach((f) => (f.members || []).forEach((m) => m && m.uid && m.name && (map[m.uid] = m.name)));
    return map;
  }, [families]);
  // Özel kategori adlarının gösterim çevirisi (asıl ad ve kimlik değişmez). Sunucu
  // önbellekli; burada yalnızca bu oturumun belleği. Kişi adı çeviriye gitmez.
  const [categoryTranslations, setCategoryTranslations] = useState({}); // dil -> { "<dil>\n<ad>": çeviri }
  const categoryLabelOf = useCallback(
    (desc) => {
      if (!desc) return "";
      if (desc.fixed) return categoryLabel(desc.name);
      const tr = desc.lang !== language ? (categoryTranslations[language] || {})[`${desc.lang}\n${desc.name}`] : null;
      const base = tr || desc.name;
      if (desc.ref && desc.ref.uid !== categoryCtx.me.uid) {
        return `${base} (${memberNameByUid[desc.ref.uid] || desc.ref.by || t("categories.someone")})`;
      }
      return base;
    },
    [categoryLabel, categoryTranslations, language, categoryCtx, memberNameByUid, t]
  );
  const categoriesAskedRef = useRef({});
  useEffect(() => {
    if (!authUser) return;
    const asked = categoriesAskedRef.current[language] || (categoriesAskedRef.current[language] = new Set());
    const needed = new Set();
    customCategories.forEach((c) => c.lang !== language && needed.add(`${c.lang}\n${c.name}`));
    recipes.forEach((r) => {
      // Bağlı ya da bağsız her özel kategori (sabitler i18n'den çevrilir).
      const d = r ? categoryOf(r, categoryCtx) : null;
      if (d && !d.fixed && d.lang !== language) needed.add(`${d.lang}\n${d.name}`);
    });
    const fresh = [...needed].filter((k) => !asked.has(k));
    if (!fresh.length) return;
    const timer = setTimeout(async () => {
      fresh.forEach((k) => asked.add(k));
      try {
        const data = await authedFetch("/api/translate-recipe", { method: "POST", body: { mode: "categories", target: language } });
        setCategoryTranslations((prev) => ({ ...prev, [language]: { ...(prev[language] || {}), ...((data && data.categories) || {}) } }));
      } catch (e) {
        // adlar asıl hâliyle kalır
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [authUser, language, customCategories, recipes, categoryCtx]);
  const requestCreateCategory = useCallback((onCreated) => setCategoryModal({ onCreated: onCreated || null }), []);
  const categoriesContext = useMemo(
    () => ({
      optionsFor: categoryOptionsFor,
      sectionsOf: (list) => categoryOptions(categoryCtx, list),
      labelOf: categoryLabelOf,
      describe: describeCategory,
      requestCreate: requestCreateCategory,
    }),
    [categoryOptionsFor, categoryCtx, categoryLabelOf, describeCategory, requestCreateCategory]
  );
  // "Aileye taşı veya kopyala": Plus + en az bir aile. Seçenekler tarifin GRUBUNDAN
  // hesaplanır (bkz. recipeTransfer.js transferOptions): aile kopyası seçiliyken ya da
  // kopyalamadan sonra da "Taşımayı tamamla"/diğer ailelere kopyala görünür kalır.
  const transferInfoFor = useCallback(
    (r) => {
      if (!r || !isPlus || !families.length) return null;
      return transferOptions({
        record: r,
        copies: copiesOf(r, recipes, PERSONAL),
        families,
        personalKey: PERSONAL,
        familyHasCopy: (familyId, copyId) => (recipeBuckets[familyId] || []).some((x) => x && x.id === copyId),
        isLocked: isRecipeLocked,
      });
    },
    [isPlus, families, recipes, recipeBuckets, isRecipeLocked]
  );
  const canTransferRecipe = useCallback((r) => !!transferInfoFor(r), [transferInfoFor]);
  // Basılı tutma menüsünden: liste ekranının üstünde küçük pencere (tarif kimliği).
  const categoryRecipeCount = useCallback(
    (cat) => recipes.filter((r) => r && describeCategory(r)?.key === `u:${categoryCtx.me.uid}:${cat.id}`).length,
    [recipes, describeCategory, categoryCtx]
  );

  // Bildirime tıklanınca (native pushNotificationActionPerformed ya da web
  // ?openRecipe= query param) hedef tarif henüz yüklenmemiş olabilir - ailenin
  // tarif bucket'ı ayrı bir istekle geliyor. Bu yüzden tarifin recipes'e girip
  // girmediğini, her recipes güncellendiğinde tekrar kontrol ediyoruz.
  useEffect(() => {
    if (!pendingRecipeId) return;
    const recipe = recipes.find((r) => r.id === pendingRecipeId);
    if (recipe) {
      // Kilitli tarif bildirimden de açılmaz.
      if (!isRecipeLocked(recipe)) {
        setActiveId(recipe.id);
        setView("detail");
      }
      setPendingRecipeId(null);
    }
  }, [pendingRecipeId, recipes, isRecipeLocked]);

  // Bildirimdeki tarif eldeki listede yoksa (uygulama arka planda açık kalmış,
  // tarif sonradan sunucuda oluşmuş) listeyi bir kez sunucudan tazele.
  const pendingRefreshRef = useRef(null);
  useEffect(() => {
    if (!pendingRecipeId || !loaded) return;
    if (recipes.some((r) => r.id === pendingRecipeId)) return;
    if (pendingRefreshRef.current === pendingRecipeId) return;
    pendingRefreshRef.current = pendingRecipeId;
    refreshRecipeBucket(pendingRecipeScopeRef.current);
  }, [pendingRecipeId, loaded, recipes, refreshRecipeBucket]);

  // Tarif listesine niyet olarak değişiklik: updater sunucunun güncel listesine
  // uygulanır (çakışmada yeniden), başarısız olursa yalnızca bu değişiklik
  // görünümden geri alınır ve hata çağırana iletilir.
  const mutateRecipes = useCallback((scopeKey, updater) => dataStore.mutate("recipes", scopeKey, updater), []);

  // Yeni tarifi seçilen yerlere yazar. Kişisel liste önce: Free sınırına
  // takılırsa tarif ailelere de yazılmamış olur.
  // Her hedef ayrı denenir (bkz. saveTargets.js). Hiçbir yere yazılamadıysa ilk
  // hata fırlatılır (form açık kalır); bazı yerlere yazıldıysa kalanlar için
  // "Tekrar dene" bandı açılır ve true döner (çağıran tarif ekranına geçer).
  const [partialSave, setPartialSave] = useState(null); // { recipe, saved: [scopeKey], failed: [scopeKey], limit }
  const saveNewRecipe = useCallback(
    async (recipe, targets, options) => {
      const { saved, failed } = await saveRecipeToTargets(recipe, targets, mutateRecipes, PERSONAL, options);
      if (!failed.length) {
        setPartialSave(null);
        return saved;
      }
      if (!saved.length) throw failed[0].error;
      const limit = failed.some((f) => f.error?.code === FREE_LIMIT_ERROR_CODE);
      if (limit) setLimitModalOpen(true);
      setPartialSave({ recipe, saved, failed: failed.map((f) => f.scopeKey), limit });
      return saved;
    },
    [mutateRecipes]
  );

  // Aynı tarif nesnesi (aynı id, kullanıcının verdiği ad) yalnızca başarısız
  // yerlere yeniden yazılır: AI'a gidilmez, başarılı yerde kopya oluşmaz.
  const retryPartialSave = async () => {
    if (!partialSave) return;
    const { recipe, failed, saved } = partialSave;
    setPartialSave({ ...partialSave, retrying: true });
    const result = await saveRecipeToTargets(recipe, failed, mutateRecipes, PERSONAL);
    if (!result.failed.length) {
      setPartialSave(null);
      return;
    }
    const limit = result.failed.some((f) => f.error?.code === FREE_LIMIT_ERROR_CODE);
    if (limit) setLimitModalOpen(true);
    setPartialSave({ recipe, saved: [...saved, ...result.saved], failed: result.failed.map((f) => f.scopeKey), limit });
  };

  // Paylaşım panelinden başlayan ve bazı (ya da hiçbir) yere yazılamayan job'lar
  // (sunucu tarifi saklar). "Tekrar dene" AI'sız aynı tarifi yazar.
  const [jobAttention, setJobAttention] = useState([]); // [{ id, recipeTitle, targets: [{scope, familyId, status, code}] }]
  const loadJobAttention = useCallback(async () => {
    if (!auth.currentUser) return;
    try {
      const data = await authedFetch("/api/recipe-jobs?attention=1");
      setJobAttention(Array.isArray(data?.jobs) ? data.jobs : []);
    } catch (e) {
      // Uyarı listesi yalnızca kolaylık; alınamazsa bant gösterilmez.
    }
  }, []);
  // Native dinleyiciler (resume / bildirim) bu fonksiyondan önce tanımlı; ref ile çağırır.
  const jobAttentionLoaderRef = useRef(null);
  jobAttentionLoaderRef.current = loadJobAttention;
  const jobTargetKey = (t) => (t.scope === "family" ? t.familyId : PERSONAL);
  const retryJobAttention = async (job) => {
    setJobAttention((prev) => prev.map((j) => (j.id === job.id ? { ...j, retrying: true } : j)));
    try {
      const data = await authedFetch("/api/recipe-jobs", { method: "POST", body: { action: "retry", jobId: job.id } });
      const next = data?.job;
      (next?.targets || []).filter((t) => t.status === "saved").forEach((t) => refreshRecipeBucket(jobTargetKey(t)));
      const stillFailed = (next?.targets || []).filter((t) => t.status !== "saved");
      if (stillFailed.some((t) => t.code === FREE_LIMIT_ERROR_CODE)) setLimitModalOpen(true);
      setJobAttention((prev) =>
        stillFailed.length ? prev.map((j) => (j.id === job.id ? { ...next, retrying: false } : j)) : prev.filter((j) => j.id !== job.id)
      );
    } catch (e) {
      setJobAttention((prev) => prev.map((j) => (j.id === job.id ? { ...j, retrying: false } : j)));
      showSaveError(e);
    }
  };
  const dismissJobAttention = (job) => {
    setJobAttention((prev) => prev.filter((j) => j.id !== job.id));
    authedFetch("/api/recipe-jobs", { method: "POST", body: { action: "dismiss", jobId: job.id } }).catch(() => {});
  };
  useEffect(() => {
    if (!authUid) {
      setJobAttention([]);
      return;
    }
    loadJobAttention();
  }, [authUid, loadJobAttention]);

  // Kişisel tarifi aileye/ailelere taşı ya da kopyala (bkz. recipeTransfer.js).
  // Kayıtlı nesne (görünüm/çeviri değil) kullanılır; aile yetkisi sunucuda.
  // Kayıttan sonra açılan kopya: kişisele yazıldıysa o, değilse ilk aile kopyası
  // (her aile kopyası kendi kimliğiyle bağımsız; bkz. shared/recipeIds.js).
  const openedRecipeId = (recipe, saved) => {
    const list = saved && saved.length ? saved : [PERSONAL];
    return savedRecipeId(recipe, list.includes(PERSONAL) ? PERSONAL : list[0], PERSONAL);
  };

  const placeName = (scopeKey) => (scopeKey === PERSONAL ? t("saveTarget.personal") : familyNameById[scopeKey] || t("common.family"));

  // Kişisel kaydı kaldırmadan önce aile kopyası sunucudan TAZE okunur: kopya gerçekten
  // var ve bu hesap o aileye (Plus + üyelik) hâlâ erişebiliyor mu. Önbellek kullanılmaz.
  const verifyFamilyCopy = useCallback(async (familyId, copyId) => {
    const { status, body } = await dataRequest("GET", { query: { bucket: "recipes", scope: "family", familyId } });
    if (status !== 200 || !body) return false;
    let list;
    try {
      list = JSON.parse(body.value || "[]");
    } catch {
      return false;
    }
    dataStore.refresh("recipes", familyId);
    return Array.isArray(list) && list.some((r) => r && r.id === copyId);
  }, []);
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  // info: transferOptions sonucu (kaynak kopya, asıl kimlik, taşınabilir mi).
  const handleTransfer = async (info, familyIds, mode) => {
    if (!info) throw new Error(t("transfer.notPersonal"));
    if (mode === "move" && !info.canMove) throw new Error(t("transfer.notPersonal"));
    const raw = (recipeBuckets[info.sourceScope] || []).find((r) => r.id === info.sourceId);
    if (!raw) throw new Error(t("transfer.notPersonal"));
    // d2254df döneminden kalan bağsız (categoryRef'siz) özel kategoride bağ, kopyaya
    // sahibinin kategorisi olarak yazılır: diğer üyeler "Çorbalar (Emre)" görsün.
    const desc = describeCategory(raw);
    const recipe = !raw.categoryRef && desc && desc.ref && desc.mine ? { ...raw, categoryRef: { ...desc.ref } } : raw;
    const id = info.sourceId;
    // Taşınırken açık ekran bu tarifse, kişisel kayıt kalkmadan ÖNCE aile kopyasına geçer
    // (yoksa "açık tarif kayboldu" koruması listeye döner). Liste penceresinden yapılan
    // taşıma açık ekrana dokunmaz. Kaldırma başarısız olursa kişisele geri döner.
    const wasActive = activeIdRef.current === id;
    const out = await transferRecipe({
      recipe,
      baseId: info.baseId,
      familyIds,
      mode,
      mutate: mutateRecipes,
      verify: verifyFamilyCopy,
      personalKey: PERSONAL,
      // flushSync: kova değişikliği eşzamanlı çizildiği için geçiş ondan önce kesinleşmeli.
      beforeRemove: (familyId) => wasActive && flushSync(() => setActiveId(familyCopyId(info.baseId, familyId))),
    });
    if (mode === "move" && !out.removedFromPersonal && wasActive) setActiveId(id);
    return out;
  };

  // Ortak tarif adı (bkz. src/recipeTitles.js): yazılabilen bütün kopyalara uygulanır;
  // kilitli ya da yazılamayan kopyalar bantta gösterilir, yalnızca onlar yeniden denenir.
  const [renameIssue, setRenameIssue] = useState(null); // { groupId, title, failed: [{id, scopeKey}], locked: [scopeKey], retrying }
  const applyTitle = async (record, title, { skipIds = [] } = {}) => {
    const { targets, locked } = titleTargets(record, recipes, { personalKey: PERSONAL, isLocked: isRecipeLocked });
    const todo = targets.filter((x) => !skipIds.includes(x.id));
    const { failed } = await writeTitle(todo, title, mutateRecipes);
    const groupId = groupIdOf(record, PERSONAL);
    setRenameIssue(failed.length || locked.length ? { groupId, title, failed: failed.map(({ id, scopeKey }) => ({ id, scopeKey })), locked } : null);
    return failed;
  };
  const retryRename = async () => {
    if (!renameIssue || !renameIssue.failed.length) return;
    const issue = renameIssue;
    setRenameIssue({ ...issue, retrying: true });
    const { failed } = await writeTitle(issue.failed, issue.title, mutateRecipes);
    setRenameIssue(failed.length || issue.locked.length ? { ...issue, retrying: false, failed: failed.map(({ id, scopeKey }) => ({ id, scopeKey })), retried: true } : null);
  };

  // Kayıt hatası: Free sınırıysa uyarı penceresi (true döner), değilse genel
  // "kaydedilemedi" hatası fırlatır.
  const handleSaveFailure = (e) => {
    if (e?.code === FREE_LIMIT_ERROR_CODE) {
      setLimitModalOpen(true);
      return true;
    }
    throw new Error(saveErrorMessage(e, t));
  };

  // Bir tarifin kayıtlı olduğu TÜM yerlere aynı değişikliği uygular (favori,
  // kategori, isim, düzenleme) — sadece bir kopyasını güncelleyip diğerlerini
  // eski hâlde bırakmamak için.
  const applyToAllScopes = useCallback(
    async (id, updater) => {
      const recipe = recipes.find((r) => r.id === id);
      if (!recipe) return;
      // updater yalnızca o tarife uygulanır; tarif bu arada başka yerde
      // silindiyse liste değişmez (yeniden eklenmez).
      await Promise.all(
        recipe._scopes.map((scopeKey) =>
          mutateRecipes(scopeKey, (list) =>
            list.some((r) => r.id === id) ? list.map((r) => (r.id === id ? updater(r) : r)) : list
          )
        )
      );
    },
    [recipes, mutateRecipes]
  );

  const lastExtractionRef = useRef(null);
  // AI'ın çıkardığı, henüz kaydedilmemiş tarif: kullanıcı adını değiştirip
  // kayıt yerlerini seçer. Ad değişikliği AI'a yeniden gitmez.
  const [extractReview, setExtractReview] = useState(null); // { recipe, title } | null
  useEffect(() => {
    // Ekrandan çıkınca inceleme kapanır; aynı girdilerle tekrar çıkarma yine AI'a gitmez (lastExtractionRef).
    if (view !== "add") setExtractReview(null);
  }, [view]);

  // --- QR ile tarif paylaşımı (bkz. api/_lib/recipeSharesHandler.js, docs/qr-ve-cevrimdisi.md) ---
  // Gönderen: tarif detayından QR penceresi. Alıcı: menüden "QR ile tarif ekle" →
  // kamera (ya da görsel) → "qrImport" ekranı → normal kayıt yolu (AI yok).
  const [nativeBuild, setNativeBuild] = useState(null);
  useEffect(() => {
    if (!isAndroidNative) return;
    CapacitorApp.getInfo()
      .then((info) => setNativeBuild(Number(info?.build) || 0))
      .catch(() => setNativeBuild(0));
  }, []);
  const qrCameraAvailable = !isAndroidNative || nativeBuild === null || nativeBuild >= QR_CAMERA_MIN_ANDROID_BUILD;

  const shareSourceOf = (recipe) => {
    if (!recipe) return null;
    const scopes = recipe._scopes || [recipe._scope];
    if (scopes.includes(PERSONAL)) return { scope: "personal", recipeId: recipe.id };
    const familyId = scopes.find((s) => s && s !== PERSONAL);
    return familyId ? { scope: "family", familyId, recipeId: recipe.id } : null;
  };

  const startQrImport = useCallback((token) => {
    setQrScanOpen(false);
    setQrImport({ token, status: "loading" });
    setSaveTargets([PERSONAL]);
    setView("qrImport");
    authedFetch(`/api/data?resource=recipe-shares&token=${encodeURIComponent(token)}`)
      .then((data) => {
        if (!data || !data.recipe || typeof data.shareId !== "string") throw new Error("invalid");
        setQrImport((prev) =>
          prev && prev.token === token
            ? { token, status: "ready", data, title: data.recipe.title || "", category: data.recipe.category ? describeCategory({ category: data.recipe.category }) : null }
            : prev
        );
      })
      .catch((e) => {
        const error = e?.code === "share_unavailable" ? "share.importUnavailable" : e?.code === "rate_limited" ? "share.importRateLimited" : e?.code ? "share.importUnavailable" : "share.importNetwork";
        setQrImport((prev) => (prev && prev.token === token ? { token, status: "error", error } : prev));
      });
  }, [describeCategory]);
  // Web bağlantısıyla açılırsa (?recipeShare=…): oturum açıldıktan sonra aynı ekran.
  useEffect(() => {
    if (pendingShareToken && authUser) {
      const token = pendingShareToken;
      setPendingShareToken(null);
      startQrImport(token);
    }
  }, [pendingShareToken, authUser, startQrImport]);
  useEffect(() => {
    if (view !== "qrImport") setQrImport(null);
  }, [view]);

  const qrExisting = useMemo(() => {
    if (!qrImport || qrImport.status !== "ready") return {};
    return existingImports(viewBuckets, [PERSONAL, ...families.map((f) => f.id)], qrImport.data.shareId);
  }, [qrImport, viewBuckets, families]);

  const qrSavingRef = useRef(false);
  const handleConfirmQrImport = async () => {
    if (!qrImport || qrImport.status !== "ready" || qrSavingRef.current) return;
    const targets = saveTargets.filter((k) => !qrExisting[k]);
    if (!targets.length) return;
    if (!qrImport.category) {
      setQrImport((prev) => (prev ? { ...prev, saveError: t("share.needCategory") } : prev));
      return;
    }
    if (targets.includes(PERSONAL) && !isPlus && (recipeBuckets[PERSONAL] || []).length >= FREE_RECIPE_LIMIT) {
      setLimitModalOpen(true);
      return;
    }
    const { data } = qrImport;
    const recipe = buildImportedRecipe(data.recipe, {
      shareId: data.shareId,
      id: uid(),
      title: qrImport.title,
      categoryFields: categoryFields(qrImport.category),
      addedBy: personName || "",
    });
    qrSavingRef.current = true;
    setQrImport((prev) => (prev ? { ...prev, busy: true, saveError: "" } : prev));
    try {
      let saved = [];
      try {
        saved = await saveNewRecipe(recipe, targets, { addOnce: (r) => addSharedRecipeOnce(r, data.shareId) });
      } catch (e) {
        if (handleSaveFailure(e)) {
          setQrImport((prev) => (prev ? { ...prev, busy: false } : prev));
          return;
        }
      }
      setActiveId(openedRecipeId(recipe, saved));
      setView("detail");
    } catch (e) {
      setQrImport((prev) => (prev ? { ...prev, busy: false, saveError: e.message || t("common.genericError") } : prev));
    } finally {
      qrSavingRef.current = false;
    }
  };

  const handleConfirmExtract = async () => {
    if (!extractReview) return;
    setError("");
    if (saveTargets.includes(PERSONAL) && !isPlus && (recipeBuckets[PERSONAL] || []).length >= FREE_RECIPE_LIMIT) {
      setLimitModalOpen(true);
      return;
    }
    const title = extractReview.title.replace(/\s+/g, " ").trim() || extractReview.recipe.title;
    const recipe = { ...extractReview.recipe, title };
    setBusy(true);
    try {
      let saved = [];
      try {
        saved = await saveNewRecipe(recipe, saveTargets);
      } catch (e) {
        if (handleSaveFailure(e)) return;
      }
      lastExtractionRef.current = null;
      setExtractReview(null);
      setLink("");
      setCaption("");
      setNotes("");
      setImages([]);
      setCategory(null);
      setActiveId(openedRecipeId(recipe, saved));
      setView("detail");
    } catch (e) {
      setError(e.message || t("common.genericError"));
    } finally {
      setBusy(false);
    }
  };

  const handleExtract = async () => {
    setError("");
    if (!caption.trim() && !notes.trim() && images.length === 0) {
      setError(t("errors.needDescriptionOrImage"));
      return;
    }
    if (!category) {
      setError(t("errors.needCategory"));
      return;
    }
    if (saveTargets.includes(PERSONAL) && !isPlus && (recipeBuckets[PERSONAL] || []).length >= FREE_RECIPE_LIMIT) {
      setLimitModalOpen(true);
      return;
    }
    setBusy(true);
    try {
      // Kayıt başarısız olup aynı girdilerle tekrar denenirse AI'a yeniden
      // gidilmez: ilk çıkarılan tarif (aynı id) yeniden kaydedilir.
      const signature = extractionSignature({ link, caption, notes, images, category: category ? category.key : "", language });
      let recipe = lastExtractionRef.current?.signature === signature ? lastExtractionRef.current.recipe : null;
      if (!recipe) {
        const parsed = await extractRecipe({ link, caption, notes, images, language });
        recipe = {
          id: uid(),
          createdAt: Date.now(),
          ...categoryFields(category),
          isFavorite: false,
          addedBy: personName || "",
          ...parsed,
          link: safeRecipeLink(link),
        };
        lastExtractionRef.current = { signature, recipe };
      }
      // Kaydetmeden önce: ad ve kayıt yerleri (bkz. ExtractReview).
      setExtractReview({ recipe, title: recipe.title || "" });
    } catch (e) {
      setError(e.message || t("common.genericError"));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id) => {
    const recipe = recipes.find((r) => r.id === id);
    if (!recipe) return;
    const removalInfo = recipe._scopes.map((scopeKey) => {
      const list = recipeBuckets[scopeKey] || [];
      const index = list.findIndex((r) => r.id === id);
      return { scopeKey, index, item: list[index] };
    });
    setView("list");
    try {
      await Promise.all(
        removalInfo.map(({ scopeKey }) =>
          mutateRecipes(scopeKey, (list) => (list.some((r) => r.id === id) ? list.filter((r) => r.id !== id) : list))
        )
      );
    } catch (e) {
      // Silinemedi: tarif görünüme geri döner (yalnızca bu değişiklik).
      showSaveError(e);
      return;
    }

    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setUndoState({ title: recipe.title, removalInfo });
    undoTimerRef.current = setTimeout(() => setUndoState(null), 6000);
  };

  const handleUndoDelete = async () => {
    if (!undoState) return;
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    const { removalInfo } = undoState;
    setUndoState(null);
    try {
      await Promise.all(
        removalInfo.map(({ scopeKey, index, item }) => {
          if (!item) return null;
          return mutateRecipes(scopeKey, (list) => {
            if (list.some((r) => r.id === item.id)) return list;
            const at = Math.max(0, Math.min(index, list.length));
            return [...list.slice(0, at), item, ...list.slice(at)];
          });
        })
      );
    } catch (e) {
      showSaveError(e);
    }
  };

  // Tarif detayındaki küçük değişikliklerde (isim, favori, kategori) kayıt
  // başarısızsa değişiklik geri alınır ve kısa bir hata gösterilir.
  const [saveErrorToast, setSaveErrorToast] = useState("");
  const saveErrorTimerRef = useRef(null);
  const showSaveError = (e) => {
    setSaveErrorToast(saveErrorMessage(e, t));
    if (saveErrorTimerRef.current) clearTimeout(saveErrorTimerRef.current);
    saveErrorTimerRef.current = setTimeout(() => setSaveErrorToast(""), 4000);
  };

  // Ad bütün kopyalarda ortak (kişisel + yazılabilen aile kopyaları).
  const handleRename = async (id, newTitle) => {
    const trimmed = newTitle.trim();
    const record = recipes.find((r) => r.id === id);
    if (!trimmed || !record) return;
    await applyTitle(record, trimmed);
  };

  // Niyet, kullanıcının gördüğü duruma göre sabitlenir ("favori yap" /
  // "favoriden çıkar"); çakışmada yeniden uygulanırken ters çevrilmez.
  const handleToggleFavorite = async (id) => {
    const recipe = recipes.find((r) => r.id === id);
    if (!recipe) return;
    const nextFavorite = !recipe.isFavorite;
    await applyToAllScopes(id, (r) => ({ ...r, isFavorite: nextFavorite })).catch(showSaveError);
  };

  const handleChangeCategory = async (id, desc) => {
    await applyToAllScopes(id, (r) => ({ ...r, ...categoryFields(desc) })).catch(showSaveError);
  };

  const manualSavingRef = useRef(false);
  const handleManualSave = async (data) => {
    // Aynı anda ikinci kayıt başlamaz (editördeki kilidin yanında ikinci güvence):
    // her çağrı yeni kimlik ürettiği için çift basış iki ayrı tarif yazıyordu.
    if (manualSavingRef.current) return;
    manualSavingRef.current = true;
    // Elle yazılan tarifin içerik dili: yazıldığı sıradaki uygulama dili.
    const recipe = { id: uid(), createdAt: Date.now(), isFavorite: false, addedBy: personName || "", content_lang: language, ...data };
    let saved = [];
    try {
      saved = await saveNewRecipe(recipe, saveTargets);
    } catch (e) {
      if (handleSaveFailure(e)) return;
    } finally {
      manualSavingRef.current = false;
    }
    setManualPrefill(null);
    setActiveId(openedRecipeId(recipe, saved));
    setView("detail");
  };

  // İçerik yalnızca bu kopyaya; ad değiştiyse diğer kopyalara da (ortak ad).
  const handleEditSave = async (id, data) => {
    const record = recipes.find((r) => r.id === id);
    try {
      await applyToAllScopes(id, (r) => ({ ...r, ...data }));
    } catch (e) {
      throw new Error(saveErrorMessage(e, t));
    }
    if (record && data.title && data.title !== record.title) await applyTitle(record, data.title, { skipIds: [id] });
    setView("detail");
  };

  // "Elimde Bunlar Var" ekranındaki AI tarif önerilerinden birini normal
  // (TikTok'tan çıkarılmış tarifle aynı şemada) kişisel tarife dönüştürüp
  // kaydeder. Kullanıcıyı "Elimde Bunlar Var" ekranından çıkarmaz — çağıran
  // taraf (PantryFinder) view/activeId'ye dokunmuyor.
  const handleSavePantrySuggestion = async (suggestion, category) => {
    if (!isPlus && (recipeBuckets[PERSONAL] || []).length >= FREE_RECIPE_LIMIT) {
      setLimitModalOpen(true);
      throw new Error(t("errors.freeLimit", { limit: FREE_RECIPE_LIMIT }));
    }
    // Savunma: sunucu zaten normalize ediyor, ama kayıt kalıcı — kişisel listeye
    // yalnız metin dizisi instructions ve {name, amount} metin satırları girer.
    const clean = normalizeSuggestion(suggestion);
    if (!clean) throw new Error(t("pantry.saveError"));
    const n = clean.nutrition || {};
    const recipe = {
      id: uid(),
      createdAt: Date.now(),
      title: clean.title,
      ...(category ? categoryFields(category) : { category: DEFAULT_PANTRY_CATEGORY }),
      link: "",
      ingredients: clean.ingredients.map((i) => ({ name: i.name, amount: i.amount })),
      instructions: clean.instructions,
      nutrition: {
        calories: n.calories,
        protein_g: n.protein_g,
        carbs_g: n.carbs_g,
        fat_g: n.fat_g,
      },
      isFavorite: false,
      addedBy: personName || "",
      source: "pantry-ai",
      content_lang: "tr", // api/suggest-recipes.js önerileri Türkçe üretir
    };
    try {
      await saveNewRecipe(recipe, [PERSONAL]);
    } catch (e) {
      if (handleSaveFailure(e)) throw new Error(t("errors.freeLimit", { limit: FREE_RECIPE_LIMIT }));
    }
  };

  const [shoppingInitialContext, setShoppingInitialContext] = useState(PERSONAL);
  const addRecipeToShoppingList = async (recipe) => {
    // Porsiyon artık yalnızca Pişirme modunda seçiliyor; Tarif Detay'dan eklenen tarif
    // kayıtlı miktarlarıyla girer. Listede daha önce bu tarif için kalmış bir porsiyon
    // kaydı varsa (eski davranıştan) kaldırılır ki liste de tarifteki miktarları göstersin.
    const scopes = recipe._scopes && recipe._scopes.length ? recipe._scopes : [PERSONAL];
    await Promise.all(
      scopes.map(async (scopeKey) => {
        try {
          await dataStore.mutate("shopping-list", scopeKey, (data) => {
            const selected = data.selected || [];
            const servingsMap = { ...(data.servings || {}) };
            const alreadyIn = selected.includes(recipe.id);
            if (alreadyIn) delete servingsMap[recipe.id];
            const servingsChanged = servingsMap[recipe.id] !== (data.servings || {})[recipe.id];
            if (alreadyIn && !servingsChanged) return undefined;
            return { ...data, selected: alreadyIn ? selected : [...selected, recipe.id], servings: servingsMap };
          });
        } catch (e) {
          // eklenemezse (liste yüklenemedi vb.) Alışveriş Listesi ekranı durumu
          // ve "tekrar dene"yi gösterir; kullanıcı oradan elle seçebilir
        }
      })
    );
    setShoppingInitialContext(scopes[0]);
    setShoppingReturnView("detail");
    setView("shopping");
  };

  // Kilitli tarif detay/pişirme/düzenleme/alışveriş ekranlarının hiçbirinde
  // açılmaz: hepsi `active` üzerinden çalışıyor.
  const activeCandidate = recipes.find((r) => r.id === activeId);
  const active = activeCandidate && !isRecipeLocked(activeCandidate) ? activeCandidate : undefined;
  // Açık tarifin bütün kopyaları (kişisel + aile; türetilmiş kimlikle, adla değil).
  const activeCopies = useMemo(() => (active ? copiesOf(active, recipes, PERSONAL) : []), [active, recipes]);

  // Tarif açıkken kilitlenirse (ör. Plus kapandı) boş ekranda kalınmasın.
  // Açık tarif tamamen kaybolursa da (ör. aileden çıkarıldın, aile silindi)
  // listeye dönülür. Yalnızca daha önce görülmüş tarif için: henüz yüklenen
  // bir tarif yüzünden ekran kapanmasın.
  const seenActiveIdRef = useRef(null);
  if (activeCandidate) seenActiveIdRef.current = activeId;
  const activeVanished = activeId != null && !activeCandidate && seenActiveIdRef.current === activeId;
  useEffect(() => {
    if ((activeVanished || (activeCandidate && !active)) && (view === "detail" || view === "cook" || view === "edit")) {
      setView("list");
    }
  }, [activeCandidate, active, activeVanished, view]);

  const openRecipe = (id) => {
    if (isRecipeLocked(id)) return false;
    setActiveId(id);
    setView("detail");
    return true;
  };

  // --- Tarif içeriğinin uygulama dilinde gösterimi (bkz. src/recipeLocale.js) -------------
  // Asıl tarif (recipes/active) hiç değişmez; düzenleme, silme, bildirim ve Kiler hep onu
  // kullanır. Ekranlar displayRecipes/activeDisplay'i gösterir. Çeviriler sunucuda
  // içerik-hash'li önbellekte (api/translate-recipe.js); burada yalnızca bu oturumun belleği.
  const [translations, setTranslations] = useState({}); // `${dil}|${parmak izi}` -> { status, translation }
  const [titleTranslations, setTitleTranslations] = useState({}); // dil -> { asıl başlık: çeviri }
  const translationsRef = useRef(translations);
  translationsRef.current = translations;
  const requestTranslation = useCallback(
    async (recipe, { force = false } = {}) => {
      if (!recipe || !translationPayload(recipe, language)) return;
      const key = `${language}|${contentFingerprint(recipe)}`;
      const current = translationsRef.current[key];
      if (current && !force) return;
      translationsRef.current = { ...translationsRef.current, [key]: { status: "loading" } };
      setTranslations((prev) => ({ ...prev, [key]: { status: "loading" } }));
      const scope = (recipe._scopes && recipe._scopes[0]) || PERSONAL;
      try {
        const data = await authedFetch("/api/translate-recipe", {
          method: "POST",
          body: { recipeId: recipe.id, scope: scope === PERSONAL ? "personal" : scope, target: language },
        });
        setTranslations((prev) => ({ ...prev, [key]: { status: "done", translation: data.translation || null } }));
      } catch (e) {
        // Sunucu tarifi çeviri için fazla uzun bulduysa tekrar denemek anlamsız: ayrı durum.
        const status = e.code === "input_too_large" ? "too_large" : "error";
        setTranslations((prev) => ({ ...prev, [key]: { status, error: e.message } }));
      }
    },
    [language]
  );
  // Liste başlıkları: dil değişince çevrilmemiş başlıklar tek istekte (sunucu önbelleği + gerekirse tek Claude çağrısı).
  const titlesAskedRef = useRef({});
  useEffect(() => {
    if (!loaded) return;
    const asked = titlesAskedRef.current[language] || (titlesAskedRef.current[language] = new Set());
    const fresh = recipes.filter((r) => r.title && contentLangOf(r) !== language && !asked.has(r.title));
    if (!fresh.length) return;
    const timer = setTimeout(async () => {
      fresh.forEach((r) => asked.add(r.title));
      try {
        // Sunucu istek başına sınırlı sayıda başlık çevirir; kalanlar için ilerleme oldukça yeniden sorulur.
        const { titles } = await fetchAllTitles({
          wanted: fresh.map((r) => r.title),
          request: () => authedFetch("/api/translate-recipe", { method: "POST", body: { mode: "titles", target: language } }),
        });
        setTitleTranslations((prev) => ({ ...prev, [language]: { ...(prev[language] || {}), ...titles } }));
      } catch (e) {
        // başlıklar asıl haliyle kalır; tarif açılınca tam çeviri başlığı da getirir
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [recipes, language, loaded]);
  const localizeForDisplay = useCallback(
    (r) => {
      // Malzemeler her durumda gösterim için düzenlenir (eski kayıtlar dahil; kayıt değişmez,
      // bkz. ingredientPresentation.js). Düzenleme ekranı asıl kaydı (active) kullanır.
      if (!r || !translationPayload(r, language)) return r && presentRecipe(r, language);
      const entry = translations[`${language}|${contentFingerprint(r)}`];
      const d = localizeRecipe(r, language, { translation: entry && entry.translation, title: (titleTranslations[language] || {})[r.title] });
      return { ...presentRecipe(d, language), _source: r, _translation: entry ? entry.status : "idle" };
    },
    [translations, titleTranslations, language]
  );
  const displayRecipes = useMemo(() => recipes.map(localizeForDisplay), [recipes, localizeForDisplay]);
  // Alışveriş listesi ve "Elimde Bunlar Var" malzemeyle çalışır; kilitli aile
  // kartlarının malzemesi zaten yok, hiç gösterilmezler.
  const accessibleDisplayRecipes = useMemo(() => displayRecipes.filter((r) => !r._lockedFamily), [displayRecipes]);
  const activeDisplay = useMemo(() => localizeForDisplay(active), [active, localizeForDisplay]);
  useEffect(() => {
    if (active && (view === "detail" || view === "cook")) requestTranslation(active);
  }, [active, view, requestTranslation]);
  // Şu an render edilen tam ekran view kapanış animasyonundaysa (closingScreen
  // her zaman geçerli `view` ile aynı olur, bkz. closeActiveScreen), aynı ortak
  // giriş/çıkış sınıfı tüm FULLSCREEN_VIEWS ekranlarında kullanılıyor.
  const screenTransitionClass = closingScreen === view ? "detail-screen-exit" : "detail-screen-enter";

  if (!authChecked) {
    return (
      <div
        style={{
          width: "100%",
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: COLORS.paper,
        }}
      >
        <Loader2 size={28} color={COLORS.forest} className="spin" />
        <style>{`.spin { animation: spin 1s linear infinite; } @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}</style>
      </div>
    );
  }

  if (showAuthGate) {
    return <AuthGate onGuest={handleGuestEntry} />;
  }

  return (
    <CategoriesContext.Provider value={categoriesContext}>
    <div
      style={{
        width: "100%",
        minHeight: "100vh",
        display: "flex",
        flexDirection: "column",
        background: COLORS.paper,
        color: COLORS.ink,
        fontFamily: BODY,
      }}
    >
      {updateAvailable && !updateRequired && <UpdateBanner onUpdate={reloadApp} />}
      {updateRequired && <UpdateRequiredModal onReload={reloadApp} />}
      {visibleGuestMerge && (
        <GuestMergeBanner
          state={visibleGuestMerge}
          onRetry={runGuestMergeSync}
          onDismiss={() => setGuestMerge((g) => (g ? { ...g, dismissed: true } : g))}
        />
      )}
      <Header
        view={view}
        onBack={closeActiveScreen}
        authUser={authUser}
        onSignOut={handleSignOut}
        onOpenMenu={() => setMenuOpen(true)}
        offline={!!offlineError}
        onOfflineInfo={() => {
          clearTimeout(offlineInfoTimer.current);
          setOfflineInfo("open");
        }}
      />

      <SideMenu
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        isPlus={isPlus}
        onNavigate={(target) => {
          if (target === "favorites") {
            if (view !== "favorites") listScrollYRef.current = window.scrollY;
            setView(target);
          } else if (target === "qrScan") {
            openQrScan();
          } else {
            setModalView(target);
          }
          setMenuOpen(false);
        }}
      />

      <div
        style={{
          flex: 1,
          width: "100%",
          maxWidth: "1100px",
          margin: "0 auto",
          padding: "24px 16px",
          display: "flex",
          flexDirection: "column",
          gap: "24px",
        }}
        className="md-row"
      >
        <style>{`
          /* .detail-screen-enter/-exit: FULLSCREEN_VIEWS'teki her ekran (detay,
             Yeni Tarif Çıkar, Tarifini Kendin Oluştur, Alışveriş Listesi,
             Elimde Bunlar Var) için ortak giriş/çıkış animasyonu. */
          .list-sidebar-mobile-hidden { display: none; }
          @keyframes detailScreenIn {
            from { opacity: 0; transform: translateY(24px); }
            to { opacity: 1; transform: translateY(0); }
          }
          @keyframes detailScreenOut {
            from { opacity: 1; transform: translateY(0); }
            to { opacity: 0; transform: translateY(24px); }
          }
          .detail-screen-enter { animation: detailScreenIn 220ms ease-out both; }
          .detail-screen-exit { animation: detailScreenOut ${SCREEN_EXIT_MS}ms ease-out both; }
          @media (prefers-reduced-motion: reduce) {
            .detail-screen-enter, .detail-screen-exit { animation: none; }
          }
          @media (min-width: 768px) {
            .md-row { flex-direction: row !important; align-items: flex-start; }
            .md-sidebar { width: 260px !important; flex-shrink: 0; }
            .md-detail-row { flex-direction: row !important; }
            .md-nutrition { width: 220px !important; flex-shrink: 0; }
            .list-sidebar-mobile-hidden { display: block; }
            .detail-screen-enter, .detail-screen-exit { animation: none; }
            .detail-title-row { flex-direction: row !important; align-items: flex-start !important; justify-content: space-between !important; gap: 16px !important; }
          }
        `}</style>

        <div
          className={`md-sidebar${FULLSCREEN_VIEWS.includes(view) ? " list-sidebar-mobile-hidden" : ""}`}
          style={{ width: "100%" }}
        >
          <Sidebar
            recipes={displayRecipes}
            loaded={loaded}
            loadProblems={
              offlineError
                ? { failed: recipeLoadProblems.failed.filter((s) => s !== PERSONAL && !(offlineView && offlineView.buckets[s])), stale: recipeLoadProblems.stale }
                : recipeLoadProblems
            }
            onRetryLoad={retryRecipeLoads}
            activeId={activeId}
            isPlus={isPlus}
            familyNameById={familyNameById}
            isRecipeLocked={isRecipeLocked}
            canTransfer={canTransferRecipe}
            // Basılı tutma menüsü: tarif ekranına gitmeden, listenin üstünde küçük pencere.
            onOpenTransfer={(id) => setTransferModal({ id, title: displayRecipes.find((r) => r.id === id)?.title || "" })}
            onShareQr={(recipe) => {
              const source = shareSourceOf(recipe);
              if (source) openShareQr({ title: recipe.title || "", source });
            }}
            onNewCategory={() => requestCreateCategory(null)}
            onSelect={(id) => {
              if (isRecipeLocked(id)) return;
              listScrollYRef.current = window.scrollY;
              openRecipe(id);
            }}
            onOpenPlus={() => setModalView("plus")}
            onAdd={() => {
              if (view !== "add") listScrollYRef.current = window.scrollY;
              setError("");
              setSaveTargets([PERSONAL]);
              setView((v) => (v === "add" ? "list" : "add"));
            }}
            onManual={() => {
              if (view !== "manual") listScrollYRef.current = window.scrollY;
              setManualPrefill(null);
              setSaveTargets([PERSONAL]);
              setView((v) => (v === "manual" ? "list" : "manual"));
            }}
            onPantry={() => {
              if (view !== "pantry") listScrollYRef.current = window.scrollY;
              setView((v) => (v === "pantry" ? "list" : "pantry"));
            }}
            onShopping={() => {
              if (view !== "shopping") {
                listScrollYRef.current = window.scrollY;
                setShoppingReturnView("list");
              }
              setView((v) => (v === "shopping" ? "list" : "shopping"));
            }}
            onToggleFavorite={handleToggleFavorite}
            onDelete={handleDelete}
            onSendNotification={(r) => handleSendNotification((r && r._source) || r)}
          />
        </div>

        <main style={{ minWidth: 0, flex: 1, display: "flex", flexDirection: "column" }}>
          {view === "list" && (
            <EmptyState
              onAdd={() => {
                listScrollYRef.current = window.scrollY;
                setView("add");
              }}
            />
          )}

          {view === "add" && (
            <div className={screenTransitionClass}>
              <AddForm
                link={link}
                caption={caption}
                notes={notes}
                images={images}
                category={category}
                busy={busy}
                error={error}
                setLink={setLink}
                setCaption={setCaption}
                setNotes={setNotes}
                setImages={setImages}
                setCategory={setCategory}
                saveTargets={saveTargets}
                setSaveTargets={setSaveTargets}
                isPlus={isPlus}
                families={families}
                onSubmit={handleExtract}
                onScanQr={openQrScan}
                onCancel={() => setView("list")}
                review={extractReview}
                onReviewTitle={(title) => setExtractReview((prev) => (prev ? { ...prev, title } : prev))}
                onConfirmReview={handleConfirmExtract}
                onBackFromReview={() => {
                  setError("");
                  setExtractReview(null);
                }}
              />
            </div>
          )}

          {view === "manual" && (
            <div className={screenTransitionClass}>
              <RecipeEditor
                heading={t("editor.headingNew")}
                initial={manualPrefill}
                isNew
                saveTargets={saveTargets}
                setSaveTargets={setSaveTargets}
                isPlus={isPlus}
                families={families}
                personalCount={(recipeBuckets[PERSONAL] || []).length}
                onFreeLimit={() => setLimitModalOpen(true)}
                onSave={handleManualSave}
                onCancel={() => {
                  setManualPrefill(null);
                  setView("list");
                }}
              />
            </div>
          )}

          {view === "edit" && active && (
            <div className={screenTransitionClass}>
              <RecipeEditor
                heading={t("editor.headingEdit")}
                initial={active}
                originalLang={contentLangOf(active)}
                isPlus={isPlus}
                families={families}
                // Birden çok kopyası olan tarifte yalnızca bu kayıt değişir; bunu açıkça söyle.
                editingPlace={activeCopies.length > 1 ? scopeLabels(active, familyNameById, t).join(" + ") : null}
                onSave={(data) => handleEditSave(active.id, data)}
                onCancel={closeActiveScreen}
              />
            </div>
          )}

          {view === "detail" && active && (
            <div className={screenTransitionClass}>
              {renameIssue && renameIssue.groupId === groupIdOf(active, PERSONAL) && (
                <RenameIssueBanner issue={renameIssue} placeName={placeName} onRetry={retryRename} onDismiss={() => setRenameIssue(null)} />
              )}
              <RecipeDetail
                recipe={activeDisplay}
                onRetryTranslation={() => requestTranslation(active, { force: true })}
                familyNameById={familyNameById}
                onDelete={() => handleDelete(active.id)}
                onRename={(newTitle) => handleRename(active.id, newTitle)}
                onToggleFavorite={() => handleToggleFavorite(active.id)}
                onChangeCategory={(cat) => handleChangeCategory(active.id, cat)}
                onEdit={() => setView("edit")}
                onAddToShopping={() => addRecipeToShoppingList(active)}
                onSendNotification={() => handleSendNotification(active)}
                onStartCooking={() => setView("cook")}
                onShareQr={shareSourceOf(active) ? () => openShareQr({ title: active.title || "", source: shareSourceOf(active) }) : null}
                // Grubun kişisel kopyasından (seçili kopya aile kopyası olsa da) hesaplanır;
                // kopyası olan aileler "kopyası var" ile kalır ("taşımayı tamamla").
                transferInfo={transferInfoFor(active)}
                onTransfer={(info, familyIds, mode) => handleTransfer(info, familyIds, mode)}
                copies={activeCopies.map((c) => ({ id: c.id, label: scopeLabels(c, familyNameById, t).join(" + ") }))}
                onSelectCopy={(id) => setActiveId(id)}
              />
            </div>
          )}

          {view === "cook" && active && (
            <div className={screenTransitionClass} style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
              <CookMode recipe={activeDisplay} onFinish={closeActiveScreen} />
            </div>
          )}

          {view === "shopping" && (
            <div className={screenTransitionClass}>
              <ShoppingList
                key={shoppingInitialContext}
                recipes={accessibleDisplayRecipes}
                onNeedTranslation={requestTranslation}
                isPlus={isPlus}
                families={families}
                initialContext={shoppingInitialContext}
              />
            </div>
          )}

          {view === "pantry" && (
            <div className={screenTransitionClass}>
              <PantryFinder
                recipes={accessibleDisplayRecipes}
                isPlus={isPlus}
                families={families}
                familyNameById={familyNameById}
                isRecipeLocked={isRecipeLocked}
                onSelectRecipe={openRecipe}
                onSaveSuggestion={handleSavePantrySuggestion}
                pantryModalOpenRef={pantryModalOpenRef}
                pantryModalCloseRef={pantryModalCloseRef}
              />
            </div>
          )}

          {view === "qrImport" && qrImport && (
            <div className={screenTransitionClass}>
              <QrImportView
                state={qrImport}
                existing={qrExisting}
                placeName={placeName}
                onTitle={(title) => setQrImport((prev) => (prev ? { ...prev, title } : prev))}
                onCategory={(category) => setQrImport((prev) => (prev ? { ...prev, category, saveError: "" } : prev))}
                saveTargets={saveTargets}
                setSaveTargets={setSaveTargets}
                isPlus={isPlus}
                families={families}
                onConfirm={handleConfirmQrImport}
                onRetry={() => startQrImport(qrImport.token)}
                onScanAgain={openQrScan}
                onOpenExisting={(id) => {
                  setActiveId(id);
                  setView("detail");
                }}
              />
            </div>
          )}

          {view === "favorites" && (
            <div className={screenTransitionClass}>
              <FavoritesView
                recipes={displayRecipes}
                familyNameById={familyNameById}
                isRecipeLocked={isRecipeLocked}
                onSelect={openRecipe}
                onOpenPlus={() => setModalView("plus")}
              />
            </div>
          )}
        </main>
      </div>

      {qrScanOpen && (
        <QrScanner
          onToken={startQrImport}
          onClose={closeQrScan}
          closing={qrScanClosing}
          cameraAvailable={qrCameraAvailable}
          currentOrigin={window.location.origin}
        />
      )}

      {offlineError && offlineInfo && (
        <OfflineInfoSheet
          closing={offlineInfo === "closing"}
          savedAt={offlineView ? offlineView.buckets.personal.savedAt : null}
          serverDown={Number.isInteger(offlineError.status)}
          onRetry={() => {
            retryRecipeLoads();
            closeOfflineInfo();
          }}
          onClose={closeOfflineInfo}
        />
      )}
      {shareQrFor && <ShareQrSheet title={shareQrFor.title} source={shareQrFor.source} closing={shareQrClosing} onClose={closeShareQr} />}

      {modalView === "families" && (
        <ModalSheet title={t("menu.families")} onClose={closeModal} closing={modalClosing}>
          <FamiliesView
            isPlus={isPlus}
            families={families}
            unverifiedFamilies={unverifiedFamilies}
            lockedFamilies={lockedFamilies}
            personName={personName}
            currentUid={authUser?.uid}
            onReload={loadFamiliesState}
            onChange={runFamilyChange}
            onOpenPlus={() => setModalView("plus")}
            plusInfo={plusInfo}
            onAttachPlan={attachFamilyPlan}
            onImportFamily={(familyId) => loadRecipeBucket(familyId)}
          />
        </ModalSheet>
      )}

      {limitModalOpen && (
        <FreeLimitModal
          onUpgrade={() => {
            setLimitModalOpen(false);
            setModalView("plus");
          }}
          onClose={() => setLimitModalOpen(false)}
        />
      )}

      {modalView === "plus" && (
        <PlusModal
          closing={modalClosing}
          onClose={closeModal}
          isPlus={isPlus}
          backRef={plusBackRef}
          plusInfo={plusInfo}
          uid={authUser?.uid}
          isGuest={!!authUser?.isAnonymous}
          familyMemberCount={families.find((f) => f.plan?.mine)?.members.length || 0}
          onSync={syncPlus}
          onPurchased={handlePlusPurchased}
          onOpenAccount={() => setModalView("account")}
          onToggleTest={async (next) => {
            await runFamilyChange(async () => applyPlusDetails(authUser?.uid, await setPlusFlag(next)));
            await loadFamiliesState();
          }}
        />
      )}

      {modalView === "account" && (
        <ModalSheet title={t("menu.account")} onClose={closeModal} closing={modalClosing}>
          <AccountView
            authUser={authUser}
            personName={personName}
            onSignOut={handleSignOut}
            onImportPersonal={() => loadRecipeBucket(PERSONAL)}
            guestMerge={guestMerge && guestMerge.uid === guestMergeUid ? guestMerge : null}
            onRetryMerge={runGuestMergeSync}
            onAccountDeleted={handleAccountDeleted}
            plusInfo={plusInfo}
          />
        </ModalSheet>
      )}

      {modalView === "settings" && (
        <ModalSheet title={t("menu.settings")} onClose={closeModal} closing={modalClosing}>
          <SettingsView
            personName={personName}
            nameDraft={nameDraft}
            setNameDraft={setNameDraft}
            onSaveName={handleSaveName}
            languageModalOpenRef={languageModalOpenRef}
            languageModalCloseRef={languageModalCloseRef}
          />
        </ModalSheet>
      )}

      {nameLoaded && !personName && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(42,38,32,0.55)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 60,
            padding: "20px",
          }}
        >
          <div
            style={{
              background: COLORS.panel,
              borderRadius: "14px",
              padding: "28px",
              maxWidth: "340px",
              width: "100%",
              boxShadow: CARD_SHADOW,
              textAlign: "center",
            }}
          >
            <h2 style={{ fontFamily: SERIF, fontSize: "20px", color: COLORS.ink, margin: "0 0 8px" }}>
              {t("welcome.title")}
            </h2>
            <p style={{ fontSize: "14px", color: COLORS.inkSoft, margin: "0 0 20px" }}>
              {t("welcome.body")}
            </p>
            <input
              type="text"
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleSaveName();
              }}
              placeholder={t("welcome.placeholder")}
              autoFocus
              style={{
                width: "100%",
                borderRadius: "8px",
                border: `1px solid ${COLORS.line}`,
                background: COLORS.paper,
                color: COLORS.ink,
                padding: "10px 12px",
                fontSize: "14px",
                outline: "none",
                boxSizing: "border-box",
                marginBottom: "16px",
                textAlign: "center",
              }}
            />
            <button
              onClick={handleSaveName}
              disabled={!nameDraft.trim()}
              style={{
                width: "100%",
                padding: "10px 16px",
                borderRadius: "8px",
                fontSize: "14px",
                fontWeight: 600,
                background: COLORS.mustard,
                color: COLORS.forestDark,
                border: "none",
                cursor: nameDraft.trim() ? "pointer" : "default",
                opacity: nameDraft.trim() ? 1 : 0.5,
              }}
            >
              {t("welcome.continue")}
            </button>
          </div>
        </div>
      )}

      {craveBanner && (
        <div
          role="status"
          style={{
            position: "fixed",
            left: "50%",
            top: "calc(env(safe-area-inset-top, 0px) + 12px)",
            transform: "translateX(-50%)",
            display: "flex",
            alignItems: "center",
            gap: "10px",
            width: "max-content",
            maxWidth: "calc(100vw - 32px)",
            background: COLORS.forestDark,
            color: "#F3EFE6",
            padding: "10px 12px 10px 14px",
            borderRadius: "12px",
            boxShadow: "0 6px 20px rgba(0,0,0,0.25)",
            zIndex: 60,
            fontSize: "14px",
          }}
        >
          <button
            type="button"
            onClick={() => {
              pendingRecipeScopeRef.current = craveBanner.familyId || PERSONAL;
              setPendingRecipeId(craveBanner.recipeId);
              setCraveBanner(null);
            }}
            style={{ display: "flex", alignItems: "center", gap: "8px", background: "none", border: "none", color: "inherit", font: "inherit", textAlign: "left", padding: 0, cursor: "pointer", minWidth: 0 }}
          >
            <Bell size={16} style={{ flexShrink: 0 }} />
            <span style={{ overflowWrap: "anywhere" }}>{craveBanner.body || t("notify.craveFallback")}</span>
          </button>
          <button
            type="button"
            aria-label={t("common.close")}
            onClick={() => setCraveBanner(null)}
            style={{ background: "none", border: "none", color: "inherit", padding: "4px", cursor: "pointer", flexShrink: 0, display: "flex" }}
          >
            <X size={16} />
          </button>
        </div>
      )}

      {saveErrorToast && !undoState && (
        <div
          role="alert"
          style={{
            position: "fixed",
            left: "50%",
            bottom: "20px",
            transform: "translateX(-50%)",
            display: "flex",
            alignItems: "center",
            gap: "8px",
            background: COLORS.forestDark,
            color: "#F3EFE6",
            padding: "12px 16px",
            borderRadius: "10px",
            boxShadow: "0 6px 20px rgba(0,0,0,0.25)",
            zIndex: 50,
            fontSize: "14px",
          }}
        >
          <AlertCircle size={16} style={{ flexShrink: 0 }} />
          <span>{saveErrorToast}</span>
        </div>
      )}

      {partialSave && !undoState && (
        <SaveResultBanner
          title={partialSave.recipe?.title}
          saved={partialSave.saved.map(placeName)}
          failed={partialSave.failed.map(placeName)}
          retrying={partialSave.retrying}
          onRetry={partialSave.limit ? null : retryPartialSave}
          onClose={() => setPartialSave(null)}
        />
      )}

      {!partialSave && !undoState && jobAttention.length > 0 && (
        <SaveResultBanner
          title={jobAttention[0].recipeTitle}
          fromShare
          saved={jobAttention[0].targets.filter((x) => x.status === "saved").map((x) => placeName(jobTargetKey(x)))}
          failed={jobAttention[0].targets.filter((x) => x.status !== "saved").map((x) => placeName(jobTargetKey(x)))}
          retrying={jobAttention[0].retrying}
          onRetry={() => retryJobAttention(jobAttention[0])}
          onClose={() => dismissJobAttention(jobAttention[0])}
        />
      )}

      {undoState && (
        <div
          style={{
            position: "fixed",
            left: "50%",
            bottom: "20px",
            transform: "translateX(-50%)",
            display: "flex",
            alignItems: "center",
            gap: "12px",
            background: COLORS.forestDark,
            color: "#F3EFE6",
            padding: "12px 16px",
            borderRadius: "10px",
            boxShadow: "0 6px 20px rgba(0,0,0,0.25)",
            zIndex: 50,
            fontSize: "14px",
          }}
        >
          <span>{t("undo.deleted", { title: undoState.title || t("common.untitledRecipe") })}</span>
          <button
            onClick={handleUndoDelete}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "6px",
              background: COLORS.mustard,
              color: COLORS.forestDark,
              border: "none",
              borderRadius: "8px",
              padding: "6px 10px",
              fontSize: "13px",
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            <Undo2 size={14} />
            {t("undo.button")}
          </button>
          <button
            onClick={() => setUndoState(null)}
            aria-label={t("common.close")}
            style={{ background: "transparent", border: "none", color: "#C9C2AE", cursor: "pointer", padding: "4px" }}
          >
            <X size={14} />
          </button>
        </div>
      )}

      {transferModal && (
        <TransferModal
          title={transferModal.title}
          info={transferInfoFor(recipes.find((r) => r.id === transferModal.id))}
          familyNameById={familyNameById}
          onTransfer={handleTransfer}
          onClose={() => setTransferModal(null)}
        />
      )}

      {categoryModal && (
        <CategoryCreateModal
          customCategories={customCategories}
          recipeCountOf={categoryRecipeCount}
          onCreate={async (name) => {
            const profile = await categoryRequest("addCategory", { name, lang: language });
            const created = profile && profile.created;
            const onCreated = categoryModal.onCreated;
            setCategoryModal(null);
            if (onCreated && created) {
              onCreated(categoryOf({ category: created.name, categoryRef: { id: created.id, uid: categoryCtx.me.uid, lang: created.lang } }, { ...categoryCtx, mine: [created] }));
            }
          }}
          onRemove={(cat) => categoryRequest("removeCategory", { id: cat.id })}
          onClose={() => setCategoryModal(null)}
        />
      )}
    </div>
    </CategoriesContext.Provider>
  );
}

function Header({ view, onBack, authUser, onSignOut, onOpenMenu, offline, onOfflineInfo }) {
  const { t } = useLanguage();
  // İnternet yokken menü düğmesindeki şef şapkası yerine "internet yok" simgesi;
  // basılı tutunca açıklama penceresi açılır (kısa dokunuş menüyü açmaya devam eder).
  const pressRef = useRef({ timer: null, fired: false });
  const startPress = () => {
    if (!offline) return;
    pressRef.current.fired = false;
    clearTimeout(pressRef.current.timer);
    pressRef.current.timer = setTimeout(() => {
      pressRef.current.fired = true;
      try {
        if (navigator.vibrate) navigator.vibrate(20);
      } catch (e) {
        // titreşim yoksa geç
      }
      onOfflineInfo?.();
    }, 450);
  };
  const cancelPress = () => clearTimeout(pressRef.current.timer);
  return (
    <header style={{ width: "100%", background: COLORS.forest, position: "relative" }}>
      <div
        style={{
          maxWidth: "1100px",
          margin: "0 auto",
          padding: "20px 16px 18px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
          {authUser && !authUser.isAnonymous && (
            <button
              onClick={onSignOut}
              aria-label={t("header.signOut")}
              title={authUser.email ? `${authUser.email} · ${t("header.signOut")}` : t("header.signOut")}
              style={{
                position: "absolute",
                top: "16px",
                right: "16px",
                display: "flex",
                alignItems: "center",
                gap: "4px",
                padding: "6px 10px",
                borderRadius: "9999px",
                background: "rgba(243,239,230,0.12)",
                border: "none",
                color: "#F3EFE6",
                fontSize: "12px",
                cursor: "pointer",
              }}
            >
              <LogOut size={13} />
            </button>
          )}
          {view !== "list" ? (
            <button
              onClick={onBack}
              aria-label={t("header.backToList")}
              style={{
                padding: "8px",
                borderRadius: "9999px",
                background: "transparent",
                border: "none",
                cursor: "pointer",
              }}
            >
              <ArrowLeft size={18} color="#F3EFE6" />
            </button>
          ) : (
            <button
              onClick={() => {
                if (pressRef.current.fired) {
                  pressRef.current.fired = false;
                  return;
                }
                onOpenMenu();
              }}
              onPointerDown={startPress}
              onPointerUp={cancelPress}
              onPointerLeave={cancelPress}
              onPointerCancel={cancelPress}
              onContextMenu={(e) => offline && e.preventDefault()}
              aria-label={offline ? `${t("header.openMenu")} · ${t("offline.badge")}` : t("header.openMenu")}
              title={offline ? t("offline.badge") : undefined}
              style={{ padding: "9px", borderRadius: "9999px", background: COLORS.mustard, border: "none", cursor: "pointer", display: "flex", WebkitTouchCallout: "none", userSelect: "none", touchAction: "manipulation" }}
            >
              {offline ? <WifiOff size={17} color={COLORS.forestDark} /> : <ChefHat size={17} color={COLORS.forestDark} />}
            </button>
          )}
          <div>
            <h1
              style={{
                fontFamily: SERIF,
                fontWeight: 400,
                color: "#F8F5EC",
                fontSize: "25px",
                letterSpacing: "0.015em",
                lineHeight: 1,
                margin: 0,
              }}
            >
              {t("appName")}
            </h1>
            <p
              style={{
                fontFamily: SERIF,
                fontStyle: "italic",
                fontSize: "13px",
                color: COLORS.mustard,
                margin: "5px 0 0",
                letterSpacing: "0.01em",
              }}
            >
              {t("header.tagline")}
            </p>
          </div>
        </div>
      </div>
      <div style={{ height: "3px", background: `linear-gradient(90deg, ${COLORS.mustard}, ${COLORS.mustard} 60%, transparent)` }} />
    </header>
  );
}

function SideMenu({ open, onClose, isPlus, onNavigate }) {
  const { t } = useLanguage();
  const items = [
    { key: "account", label: t("menu.account"), icon: UserCircle },
    { key: "favorites", label: t("menu.favorites"), icon: Star },
    { key: "qrScan", label: t("share.menuScan"), icon: ScanLine },
    { key: "families", label: t("menu.families"), icon: Users },
    { key: "plus", label: t("menu.plus"), icon: Crown },
    { key: "settings", label: t("menu.settings"), icon: Settings },
  ];

  return (
    <>
      <div
        onClick={onClose}
        style={{
          position: "fixed",
          inset: 0,
          background: "rgba(42,38,32,0.45)",
          opacity: open ? 1 : 0,
          pointerEvents: open ? "auto" : "none",
          transition: "opacity 220ms ease",
          zIndex: 70,
        }}
      />
      <div
        style={{
          position: "fixed",
          top: 0,
          left: 0,
          bottom: 0,
          width: "260px",
          maxWidth: "80vw",
          background: COLORS.paper,
          boxShadow: "4px 0 24px rgba(0,0,0,0.25)",
          transform: open ? "translateX(0)" : "translateX(-100%)",
          transition: "transform 240ms ease",
          zIndex: 71,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        <div style={{ background: COLORS.forest, padding: "22px 20px 16px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <div style={{ padding: "8px", borderRadius: "9999px", background: COLORS.mustard }}>
              <ChefHat size={16} color={COLORS.forestDark} />
            </div>
            <span style={{ fontFamily: SERIF, fontSize: "18px", color: "#F8F5EC" }}>{t("appName")}</span>
            {isPlus && (
              <span
                style={{
                  marginLeft: "auto",
                  display: "flex",
                  alignItems: "center",
                  gap: "4px",
                  fontSize: "10px",
                  fontWeight: 700,
                  color: COLORS.forestDark,
                  background: COLORS.mustard,
                  padding: "3px 8px",
                  borderRadius: "9999px",
                }}
              >
                <Crown size={10} /> PLUS
              </span>
            )}
          </div>
        </div>
        <div style={{ height: "3px", background: `linear-gradient(90deg, ${COLORS.mustard}, ${COLORS.mustard} 60%, transparent)`, flexShrink: 0 }} />
        <nav style={{ display: "flex", flexDirection: "column", padding: "14px 10px" }}>
          {items.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              onClick={() => onNavigate(key)}
              style={{
                display: "flex",
                alignItems: "center",
                gap: "12px",
                padding: "12px 12px",
                borderRadius: "8px",
                background: "transparent",
                border: "none",
                color: COLORS.ink,
                fontFamily: BODY,
                fontSize: "14px",
                fontWeight: 500,
                cursor: "pointer",
                textAlign: "left",
              }}
            >
              <Icon size={17} color={key === "plus" ? COLORS.mustardDark : COLORS.forest} />
              {label}
            </button>
          ))}
        </nav>
      </div>
    </>
  );
}

function ModalSheet({ title, onClose, closing, children }) {
  const { t } = useLanguage();
  // Blur/overlay/kart boyutu/renkler hiç değişmedi — tek eklenen şey, panelin
  // FULLSCREEN_VIEWS ekranlarıyla (detay/add/shopping/...) AYNI ortak
  // detail-screen-enter/-exit animasyon sınıfları. `closing` true olduğu sürece
  // panel hâlâ DOM'da (çıkış animasyonu oynuyor); gerçek kapanma (modalView(null))
  // App'teki closeModal()'ın SCREEN_EXIT_MS sonrası tetiklediği state güncellemesiyle olur.
  const sheetTransitionClass = closing ? "detail-screen-exit" : "detail-screen-enter";
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 80, display: "flex", alignItems: "flex-end", justifyContent: "center" }}>
      <div
        onClick={onClose}
        style={{
          position: "absolute",
          inset: 0,
          background: "rgba(42,38,32,0.45)",
          backdropFilter: "blur(4px)",
          WebkitBackdropFilter: "blur(4px)",
        }}
      />
      <div
        style={{
          position: "relative",
          width: "100%",
          maxWidth: "560px",
          height: "92vh",
          background: COLORS.paper,
          borderRadius: "20px 20px 0 0",
          boxShadow: "0 -8px 40px rgba(0,0,0,0.3)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
        className={`md-modal-sheet ${sheetTransitionClass}`}
      >
        <style>{`
          @media (min-width: 768px) {
            .md-modal-sheet { height: 88vh !important; border-radius: 20px !important; margin-bottom: 24px; }
          }
        `}</style>
        <div style={{ flexShrink: 0 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "18px 20px",
              background: COLORS.forest,
              borderRadius: "20px 20px 0 0",
            }}
          >
            <h2 style={{ fontFamily: SERIF, fontSize: "19px", color: "#F8F5EC", margin: 0 }}>{title}</h2>
            <button
              onClick={onClose}
              aria-label={t("common.close")}
              style={{ background: "rgba(243,239,230,0.12)", border: "none", borderRadius: "9999px", cursor: "pointer", color: "#F3EFE6", padding: "6px", display: "flex" }}
            >
              <X size={18} />
            </button>
          </div>
          <div style={{ height: "3px", background: `linear-gradient(90deg, ${COLORS.mustard}, ${COLORS.mustard} 60%, transparent)` }} />
        </div>
        <div style={{ flex: 1, overflowY: "auto", padding: "20px" }}>{children}</div>
      </div>
    </div>
  );
}

function AuthGate({ onGuest }) {
  const { t } = useLanguage();
  const [mode, setMode] = useState("login"); // "login" | "signup"
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const inputStyle = {
    width: "100%",
    borderRadius: "8px",
    border: `1px solid ${COLORS.line}`,
    background: COLORS.paper,
    color: COLORS.ink,
    padding: "10px 12px",
    fontSize: "14px",
    outline: "none",
    boxSizing: "border-box",
    marginBottom: "10px",
  };

  const handleGoogle = async () => {
    setError("");
    setBusy(true);
    try {
      await googleSignIn();
    } catch (e) {
      setError(e.code ? mapAuthError(e.code, t) : e.message);
    } finally {
      setBusy(false);
    }
  };

  const handleGuestClick = async () => {
    setError("");
    setBusy(true);
    try {
      await onGuest();
    } catch (e) {
      setError(t("auth.errorGuestFailed"));
    } finally {
      setBusy(false);
    }
  };

  const handleEmailSubmit = async (e) => {
    e.preventDefault();
    setError("");
    if (!email.trim() || !password) {
      setError(t("auth.errorEmailRequired"));
      return;
    }
    setBusy(true);
    try {
      if (mode === "signup") {
        await createUserWithEmailAndPassword(auth, email.trim(), password);
      } else {
        await signInWithEmailAndPassword(auth, email.trim(), password);
      }
    } catch (e) {
      setError(mapAuthError(e.code, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      style={{
        width: "100%",
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: COLORS.paper,
        padding: "20px",
        boxSizing: "border-box",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: "360px",
          background: COLORS.panel,
          borderRadius: "16px",
          padding: "32px 28px",
          boxShadow: CARD_SHADOW,
          textAlign: "center",
        }}
      >
        <div
          style={{
            width: "48px",
            height: "48px",
            borderRadius: "9999px",
            background: COLORS.mustard,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            margin: "0 auto 14px",
          }}
        >
          <ChefHat size={22} color={COLORS.forestDark} />
        </div>
        <h1 style={{ fontFamily: SERIF, fontSize: "22px", color: COLORS.ink, margin: "0 0 6px" }}>
          {t("appName")}
        </h1>
        <p style={{ fontSize: "13px", color: COLORS.inkSoft, margin: "0 0 22px" }}>
          {mode === "login" ? t("auth.subtitleLogin") : t("auth.subtitleSignup")}
        </p>

        {mode === "signup" && (
          <>
            <button
              type="button"
              onClick={handleGoogle}
              disabled={busy}
              style={{
                width: "100%",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "8px",
                padding: "10px 16px",
                borderRadius: "8px",
                fontSize: "14px",
                fontWeight: 600,
                background: COLORS.panel,
                color: COLORS.ink,
                border: `1px solid ${COLORS.line}`,
                cursor: busy ? "default" : "pointer",
                opacity: busy ? 0.6 : 1,
                marginBottom: "14px",
              }}
            >
              <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden="true">
                <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3c-1.6 4.7-6.1 8-11.3 8-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34.6 6.1 29.6 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.7-.4-3.5z"/>
                <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.6 15.9 18.9 13 24 13c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34.6 6.1 29.6 4 24 4 16.2 4 9.5 8.4 6.3 14.7z"/>
                <path fill="#4CAF50" d="M24 44c5.5 0 10.4-1.9 14.3-5.1l-6.6-5.4C29.6 35.4 26.9 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.6 5.1C9.4 39.6 16.1 44 24 44z"/>
                <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.3-2.2 4.2-4 5.5l6.6 5.4C41.5 36 44 30.5 44 24c0-1.3-.1-2.7-.4-3.5z"/>
              </svg>
              {t("auth.googleSignup")}
            </button>
            <div style={{ display: "flex", alignItems: "center", gap: "10px", margin: "0 0 14px" }}>
              <div style={{ flex: 1, height: "1px", background: COLORS.line }} />
              <span style={{ fontSize: "11px", color: COLORS.inkSoft }}>{t("auth.orEmail")}</span>
              <div style={{ flex: 1, height: "1px", background: COLORS.line }} />
            </div>
          </>
        )}

        <form onSubmit={handleEmailSubmit}>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder={t("auth.emailPlaceholder")}
            autoComplete="email"
            style={inputStyle}
          />
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={t("auth.passwordPlaceholder")}
            autoComplete={mode === "signup" ? "new-password" : "current-password"}
            style={inputStyle}
          />

          {error && (
            <div
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: "6px",
                fontSize: "13px",
                padding: "8px 10px",
                borderRadius: "8px",
                background: "#F5E4E0",
                color: COLORS.danger,
                marginBottom: "12px",
                textAlign: "left",
              }}
            >
              <AlertCircle size={14} style={{ marginTop: "2px", flexShrink: 0 }} />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            style={{
              width: "100%",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: "8px",
              padding: "10px 16px",
              borderRadius: "8px",
              fontSize: "14px",
              fontWeight: 600,
              background: COLORS.mustard,
              color: COLORS.forestDark,
              border: "none",
              cursor: busy ? "default" : "pointer",
              opacity: busy ? 0.6 : 1,
            }}
          >
            {busy ? <Loader2 size={16} className="spin" /> : <Mail size={15} />}
            {mode === "signup" ? t("auth.emailSignup") : t("auth.login")}
          </button>
        </form>

        <button
          type="button"
          onClick={() => {
            setError("");
            setMode((m) => (m === "login" ? "signup" : "login"));
          }}
          style={{
            marginTop: "16px",
            background: "transparent",
            border: "none",
            color: COLORS.forest,
            fontSize: "13px",
            fontWeight: 600,
            cursor: "pointer",
            textDecoration: "underline",
          }}
        >
          {mode === "login" ? t("auth.switchToSignup") : t("auth.switchToLogin")}
        </button>

        <div style={{ height: "1px", background: COLORS.line, margin: "20px 0 14px" }} />

        <button
          type="button"
          onClick={handleGuestClick}
          disabled={busy}
          style={{
            width: "100%",
            padding: "10px 16px",
            borderRadius: "8px",
            fontSize: "13px",
            fontWeight: 600,
            background: "transparent",
            color: COLORS.inkSoft,
            border: `1px solid ${COLORS.line}`,
            cursor: busy ? "default" : "pointer",
            opacity: busy ? 0.6 : 1,
          }}
        >
          {t("auth.guest")}
        </button>
      </div>
      <style>{`.spin { animation: spin 1s linear infinite; } @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}

// Bir tarif hem kişisel hem bir ya da iki ailede kayıtlı olabilir — hepsini
// okunabilir isimlere çeviriyor (örn. ["Kişisel", "Yılmazlar"]).
function scopeLabels(recipe, familyNameById, t) {
  const scopes = recipe._scopes || [recipe._scope];
  return scopes.map((s) => (s === PERSONAL ? t("common.personal") : familyNameById?.[s] || t("families.fallbackName")));
}

function Sidebar({ recipes, loaded, loadProblems, onRetryLoad, activeId, isPlus, familyNameById, isRecipeLocked, canTransfer, onOpenTransfer, onShareQr, onNewCategory, onSelect, onOpenPlus, onAdd, onManual, onPantry, onShopping, onToggleFavorite, onDelete, onSendNotification }) {
  const { sectionsOf, labelOf, describe } = React.useContext(CategoriesContext);
  const { t, language, categoryLabel } = useLanguage();
  const personalLoadFailed = !!loadProblems && loadProblems.failed.includes(PERSONAL);
  const failedFamilyNames = (loadProblems?.failed || []).filter((s) => s !== PERSONAL).map((s) => familyNameById[s] || s);
  const staleCount = loadProblems ? loadProblems.stale.length : 0;
  const [listOpen, setListOpen] = useState(true);
  const [openCats, setOpenCats] = useState({});
  const [favOpen, setFavOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [longPressId, setLongPressId] = useState(null);
  // Basılı tutma menüsü açıkken menünün dışında herhangi bir yere dokunmak onu kapatır.
  useEffect(() => {
    if (!longPressId) return undefined;
    const onDown = (e) => {
      if (!(e.target instanceof Element) || !e.target.closest("[data-longpress-menu]")) setLongPressId(null);
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [longPressId]);
  const [quickNotify, setQuickNotify] = useState({ id: null, status: "idle", message: "" }); // status: "idle" | "sending" | "done" | "empty" | "error"
  const pressTimerRef = useRef(null);
  const longPressFiredRef = useRef(false);

  // Basılı tutma menüsü: aile tarifinde "Canının çektiğini bildir", kişisel kopyası
  // taşınabilen tarifte "Aileye taşı veya kopyala" (Plus + aile + kilitsiz).
  const menuFor = (g) => ({
    notifyRecipe: g.members.find((m) => isFamilyRecipeScope(m)) || null,
    transferRecipe: g.members.find((m) => canTransfer?.(m)) || null,
    // QR ile paylaş: kişisel kopya varsa o, yoksa kartın ilk kopyası.
    shareRecipe: onShareQr ? g.members.find((m) => !isFamilyRecipeScope(m)) || g.primary : null,
  });
  const startPress = (g) => {
    const m = menuFor(g);
    if (!m.notifyRecipe && !m.transferRecipe && !m.shareRecipe) return;
    const r = g.primary;
    longPressFiredRef.current = false;
    pressTimerRef.current = setTimeout(() => {
      longPressFiredRef.current = true;
      setLongPressId(r.id);
    }, 500);
  };
  const cancelPress = () => {
    if (pressTimerRef.current) {
      clearTimeout(pressTimerRef.current);
      pressTimerRef.current = null;
    }
  };
  const handleQuickNotify = async (r) => {
    if (quickNotify.id === r.id && quickNotify.status === "sending") return;
    setQuickNotify({ id: r.id, status: "sending", message: "" });
    try {
      const result = await onSendNotification(r);
      const status = result && result.sent > 0 ? "done" : "empty";
      setQuickNotify({ id: r.id, status, message: notifyResultMessage(result, t) });
      setTimeout(() => {
        setQuickNotify({ id: null, status: "idle", message: "" });
        setLongPressId(null);
      }, 3000);
    } catch (e) {
      setQuickNotify({ id: r.id, status: "error", message: e.message || t("errors.notifyFailed") });
      setTimeout(() => setQuickNotify({ id: null, status: "idle", message: "" }), 3000);
    }
  };

  const toggleCat = (cat) => {
    setOpenCats((prev) => ({ ...prev, [cat]: !prev[cat] }));
  };

  const isSearching = query.trim().length > 0;
  const q = query.trim().toLocaleLowerCase("tr");
  const matches = (r) => [r.title, r._origTitle].some((x) => (x || "").toLocaleLowerCase("tr").includes(q));

  // Bölümler: 5 sabit kategori, kullanıcının kendi kategorileri, sonra tariflerde
  // geçen diğer kategoriler (ör. aile üyesinin "Çorbalar (Emre)"si) — kimlikle
  // ayrılır, adla değil. Kategorisiz tarifler "Diğer".
  // Aynı tarifin kişisel ve aile kopyaları aynı bölümdeyse TEK kart (bkz. src/recipeGroups.js).
  const sections = sectionsOf(recipes);
  const keyOf = (r) => describe(r)?.key || null;
  const group = (list) => groupCopies(list, { personalKey: PERSONAL });
  const byCategory = (cat) => group(recipes.filter((r) => keyOf(r) === cat.key && (!isSearching || matches(r))));
  const favorites = group(recipes.filter((r) => r.isFavorite && (!isSearching || matches(r))));
  const uncategorized = group(recipes.filter((r) => !keyOf(r) && (!isSearching || matches(r))));
  const listExpanded = isSearching ? true : listOpen;

  const renderRecipeButton = (g) => {
    const r = g.primary;
    const locked = !!isRecipeLocked?.(r);
    const isActive = !locked && g.members.some((m) => m.id === activeId);
    const menu = locked ? { notifyRecipe: null, transferRecipe: null, shareRecipe: null } : menuFor(g);
    const hasMenu = !!(menu.notifyRecipe || menu.transferRecipe || menu.shareRecipe);
    const menuOpen = hasMenu && longPressId === r.id;
    const notifyTarget = menu.notifyRecipe;
    const notifyStatus = notifyTarget && quickNotify.id === notifyTarget.id ? quickNotify.status : "idle";
    // Kartta bulunduğu bütün yerler; kişisel tek başına yazılmaz (varsayılan).
    const placeLabels = [...new Set(g.members.flatMap((m) => scopeLabels(m, familyNameById, t)))];
    const shownPlaces = g.members.length > 1 ? placeLabels : placeLabels.filter((l) => l !== t("common.personal"));
    // Basılı tutma menüsündeki her seçenek satır genişliğinde, çerçeveli bir kutu:
    // yazının yanına/sağına dokunmak da seçeneği açar (tek elle kullanım).
    const menuButton = {
      display: "flex",
      alignItems: "center",
      gap: "8px",
      width: "100%",
      minHeight: "42px",
      boxSizing: "border-box",
      padding: "8px 12px",
      borderRadius: "10px",
      border: `1px solid ${COLORS.line}`,
      background: COLORS.paper,
      fontSize: "13px",
      fontWeight: 600,
      cursor: "pointer",
      textAlign: "left",
    };
    return (
      <div key={g.key} style={{ borderRadius: "6px", overflow: "hidden" }}>
        <div
          onPointerDown={() => !locked && startPress(g)}
          onPointerUp={cancelPress}
          onPointerLeave={cancelPress}
          onPointerCancel={cancelPress}
          style={{
            position: "relative",
            display: "flex",
            alignItems: "center",
            gap: "4px",
            borderRadius: "6px",
            border: `1px solid ${isActive ? COLORS.forest : "transparent"}`,
            background: isActive ? COLORS.forest : "transparent",
          }}
        >
          {locked && <LockedOverlay size={20} />}
          <button
            onClick={() => {
              if (longPressFiredRef.current) {
                longPressFiredRef.current = false;
                return;
              }
              // Kilitli tarif açılmaz; dokunuş Plus modalını açar.
              if (locked) {
                onOpenPlus?.();
                return;
              }
              onSelect(r.id);
            }}
            aria-label={locked ? `${r.title || t("common.untitledRecipe")} — ${t("recipe.locked")}` : undefined}
            style={{
              flex: 1,
              minWidth: 0,
              textAlign: "left",
              padding: "10px 4px 10px 10px",
              background: "transparent",
              border: "none",
              color: isActive ? "#F3EFE6" : COLORS.ink,
              cursor: "pointer",
            }}
          >
            <div style={{ fontSize: "13px", fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {r.title || t("common.untitledRecipe")}
            </div>
            <div style={{ fontSize: "11px", marginTop: "2px", color: isActive ? "#C9C2AE" : COLORS.inkSoft, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {shownPlaces.length > 0 ? `${shownPlaces.join(" + ")} · ` : ""}
              {r.addedBy ? `${r.addedBy} · ` : ""}
              {new Date(r.createdAt).toLocaleDateString(language === "en" ? "en-US" : "tr-TR")}
            </div>
          </button>
          {locked ? (
            <span aria-hidden="true" onClick={() => onOpenPlus?.()} style={{ padding: "8px", display: "flex", flexShrink: 0, cursor: "pointer" }}>
              <span style={{ width: "15px", height: "15px" }} />
            </span>
          ) : (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onToggleFavorite(r.id);
              }}
              aria-label={t("sidebar.favorite")}
              style={{ padding: "8px", background: "transparent", border: "none", cursor: "pointer", flexShrink: 0 }}
            >
              <Star
                size={15}
                color={r.isFavorite ? COLORS.mustard : isActive ? "#C9C2AE" : COLORS.inkSoft}
                fill={r.isFavorite ? COLORS.mustard : "none"}
              />
            </button>
          )}
          {/* Birden çok kopyalı kartta silme yok: hangi kopyanın silineceği tarif
              ekranında seçilir (yanlışlıkla diğer kopya silinmesin). */}
          {!r._lockedFamily && g.members.length === 1 && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onDelete(r.id);
            }}
            aria-label={t("sidebar.deleteRecipe")}
            style={{ padding: "8px", background: "transparent", border: "none", cursor: "pointer", flexShrink: 0, ...(locked ? { position: "relative", zIndex: 1 } : null) }}
          >
            <Trash2 size={14} color={isActive || locked ? "#C9C2AE" : COLORS.inkSoft} />
          </button>
          )}
        </div>
        {hasMenu && (
          <div style={{ display: "grid", gridTemplateRows: menuOpen ? "1fr" : "0fr", transition: "grid-template-rows 220ms ease" }}>
            <div style={{ overflow: "hidden" }}>
              <div
                data-longpress-menu=""
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: "8px",
                  padding: "8px",
                  marginTop: "2px",
                  borderRadius: "6px",
                  border: `1px solid ${COLORS.line}`,
                  background: COLORS.panel,
                }}
              >
                <div style={{ display: "flex", flexDirection: "column", alignItems: "stretch", gap: "6px", flex: 1, minWidth: 0 }}>
                  {notifyTarget && (
                    <button
                      onClick={() => handleQuickNotify(notifyTarget)}
                      disabled={notifyStatus === "sending"}
                      style={{
                        ...menuButton,
                        color:
                          notifyStatus === "error" ? COLORS.danger : notifyStatus === "empty" ? COLORS.mustardDark : notifyStatus === "done" ? COLORS.forest : COLORS.mustardDark,
                        cursor: notifyStatus === "sending" ? "default" : "pointer",
                        opacity: notifyStatus === "sending" ? 0.5 : 1,
                      }}
                    >
                      {notifyStatus === "sending" ? (
                        <Loader2 size={15} className="spin" />
                      ) : notifyStatus === "done" ? (
                        <Check size={15} />
                      ) : (
                        <Bell size={15} />
                      )}
                      {notifyStatus === "idle" || notifyStatus === "sending" ? t("sidebar.notifyFamily") : quickNotify.message}
                    </button>
                  )}
                  {menu.transferRecipe && (
                    <button
                      onClick={() => {
                        setLongPressId(null);
                        onOpenTransfer?.(menu.transferRecipe.id);
                      }}
                      style={{ ...menuButton, color: COLORS.ink }}
                    >
                      <Users size={15} color={COLORS.ink} />
                      {t("transfer.open")}
                    </button>
                  )}
                  {menu.shareRecipe && (
                    <button
                      onClick={() => {
                        setLongPressId(null);
                        onShareQr(menu.shareRecipe);
                      }}
                      style={{ ...menuButton, color: COLORS.forest }}
                    >
                      <QrCode size={15} color={COLORS.forest} />
                      {t("share.qrButton")}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <aside>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "8px",
          borderRadius: "8px",
          border: `1px solid ${COLORS.line}`,
          background: COLORS.panel,
          padding: "8px 10px",
          marginTop: "16px",
        }}
      >
        <Search size={14} color={COLORS.inkSoft} />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("sidebar.searchPlaceholder")}
          style={{ flex: 1, minWidth: 0, background: "transparent", border: "none", outline: "none", fontSize: "13px", color: COLORS.ink }}
        />
        {query && (
          <button
            onClick={() => setQuery("")}
            aria-label={t("sidebar.clearSearch")}
            style={{ background: "transparent", border: "none", cursor: "pointer", color: COLORS.inkSoft, padding: "2px" }}
          >
            <X size={13} />
          </button>
        )}
      </div>

      <div style={{ marginTop: "20px", paddingBottom: "10px", borderBottom: `2px solid ${COLORS.forest}` }}>
        <button
          onClick={() => setListOpen((o) => !o)}
          aria-expanded={listExpanded}
          style={{
            width: "100%",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            background: "transparent",
            border: "none",
            cursor: "pointer",
            padding: "4px 4px",
          }}
        >
          <span
            style={{
              fontFamily: SERIF,
              fontSize: "20px",
              color: COLORS.ink,
            }}
          >
            {t("sidebar.mealsTitle")}{" "}
            {isPlus ? (
              // Kart sayısı: aynı tarifin kişisel + aile kopyaları tek kart.
              recipes.length > 0 ? <span style={{ color: COLORS.inkSoft, fontSize: "15px" }}>({group(recipes).length})</span> : ""
            ) : (
              <span style={{ color: COLORS.inkSoft, fontSize: "15px" }}>
                {/* Ücretsiz sınır yalnızca kişisel tarifleri sayar (kilitli aile kartları hariç). */}
                ({recipes.filter((r) => (r._scopes || [r._scope]).includes(PERSONAL)).length}/{FREE_RECIPE_LIMIT})
              </span>
            )}
          </span>
          <span
            style={{
              width: "26px",
              height: "26px",
              borderRadius: "9999px",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              background: COLORS.forest,
              color: "#F3EFE6",
              flexShrink: 0,
            }}
          >
            {listExpanded ? <Minus size={15} strokeWidth={3} /> : <Plus size={15} strokeWidth={3} />}
          </span>
        </button>

        <div style={{ display: "grid", gridTemplateRows: listExpanded ? "1fr" : "0fr", transition: "grid-template-rows 300ms ease" }}>
          <div style={{ overflow: "hidden" }}>
            {!loaded && <div style={{ fontSize: "14px", color: COLORS.inkSoft, padding: "0 4px 8px" }}>{t("common.loading")}</div>}

            {loaded && personalLoadFailed && <LoadFailedNotice message={t("load.recipesFailed")} onRetry={onRetryLoad} />}
            {loaded && failedFamilyNames.length > 0 && (
              <LoadFailedNotice compact message={t("load.familyRecipesFailed", { names: failedFamilyNames.join(", ") })} onRetry={onRetryLoad} />
            )}
            {loaded && staleCount > 0 && !personalLoadFailed && failedFamilyNames.length === 0 && (
              <LoadFailedNotice compact message={t("load.stale")} onRetry={onRetryLoad} />
            )}

            {loaded && !personalLoadFailed && recipes.length === 0 && (
              <div
                style={{
                  fontSize: "14px",
                  color: COLORS.inkSoft,
                  padding: "12px",
                  borderRadius: "8px",
                  border: `1px dashed ${COLORS.line}`,
                  marginBottom: "2px",
                }}
              >
                {t("sidebar.emptyList")}
              </div>
            )}

            {loaded && recipes.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: "6px", padding: "2px 2px 4px" }}>
                {recipes.some((r) => r.isFavorite) && (
                  <div style={{ borderRadius: "8px", border: `1px solid ${COLORS.line}`, overflow: "hidden" }}>
                    <button
                      onClick={() => setFavOpen((o) => !o)}
                      aria-expanded={isSearching ? true : favOpen}
                      style={{
                        width: "100%",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        padding: "10px 12px",
                        background: COLORS.panel,
                        border: "none",
                        cursor: "pointer",
                        textAlign: "left",
                      }}
                    >
                      <span style={{ fontSize: "13px", fontWeight: 600, color: COLORS.ink, display: "flex", alignItems: "center", gap: "6px" }}>
                        <Star size={13} color={COLORS.mustard} fill={COLORS.mustard} />
                        {t("sidebar.favoritesSection")} <span style={{ fontWeight: 400, color: COLORS.inkSoft }}>({favorites.length})</span>
                      </span>
                      <ChevronDown
                        size={15}
                        style={{
                          color: COLORS.inkSoft,
                          flexShrink: 0,
                          transform: (isSearching ? true : favOpen) ? "rotate(180deg)" : "rotate(0deg)",
                          transition: "transform 250ms ease",
                        }}
                      />
                    </button>
                    <div
                      style={{
                        display: "grid",
                        gridTemplateRows: (isSearching ? true : favOpen) ? "1fr" : "0fr",
                        transition: "grid-template-rows 280ms ease",
                      }}
                    >
                      <div style={{ overflow: "hidden" }}>
                        <div style={{ display: "flex", flexDirection: "column", gap: "4px", padding: "0 6px 8px" }}>
                          {favorites.length === 0 ? (
                            <div style={{ fontSize: "12px", color: COLORS.inkSoft, padding: "0 6px 8px" }}>{t("common.noResults")}</div>
                          ) : (
                            favorites.map(renderRecipeButton)
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {sections.map((cat) => {
                  const items = byCategory(cat);
                  if (isSearching && items.length === 0) return null;
                  const catOpen = isSearching ? true : !!openCats[cat.key];
                  return (
                    <div key={cat.key} style={{ borderRadius: "8px", border: `1px solid ${COLORS.line}`, overflow: "hidden" }}>
                      <button
                        onClick={() => toggleCat(cat.key)}
                        aria-expanded={catOpen}
                        style={{
                          width: "100%",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          padding: "10px 12px",
                          background: COLORS.panel,
                          border: "none",
                          cursor: "pointer",
                          textAlign: "left",
                        }}
                      >
                        <span style={{ fontSize: "13px", fontWeight: 600, color: COLORS.ink, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {labelOf(cat)} <span style={{ fontWeight: 400, color: COLORS.inkSoft }}>({items.length})</span>
                        </span>
                        <ChevronDown
                          size={15}
                          style={{
                            color: COLORS.inkSoft,
                            flexShrink: 0,
                            transform: catOpen ? "rotate(180deg)" : "rotate(0deg)",
                            transition: "transform 250ms ease",
                          }}
                        />
                      </button>

                      <div style={{ display: "grid", gridTemplateRows: catOpen ? "1fr" : "0fr", transition: "grid-template-rows 280ms ease" }}>
                        <div style={{ overflow: "hidden" }}>
                          {items.length === 0 ? (
                            <div style={{ fontSize: "12px", color: COLORS.inkSoft, padding: "0 12px 10px" }}>
                              {isSearching ? t("common.noResults") : t("sidebar.categoryEmpty")}
                            </div>
                          ) : (
                            <div style={{ display: "flex", flexDirection: "column", gap: "4px", padding: "0 6px 8px" }}>
                              {items.map(renderRecipeButton)}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}

                {uncategorized.length > 0 && (!isSearching || uncategorized.length > 0) && (
                  <div style={{ borderRadius: "8px", border: `1px dashed ${COLORS.danger}`, overflow: "hidden" }}>
                    <button
                      onClick={() => toggleCat("__uncategorized")}
                      aria-expanded={isSearching ? true : !!openCats.__uncategorized}
                      style={{
                        width: "100%",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        padding: "10px 12px",
                        background: COLORS.panel,
                        border: "none",
                        cursor: "pointer",
                        textAlign: "left",
                      }}
                    >
                      <span style={{ fontSize: "13px", fontWeight: 600, color: COLORS.danger }}>
                        {t("sidebar.otherCategory")} <span style={{ fontWeight: 400, color: COLORS.inkSoft }}>({uncategorized.length})</span>
                      </span>
                      <ChevronDown
                        size={15}
                        style={{
                          color: COLORS.inkSoft,
                          flexShrink: 0,
                          transform: (isSearching ? true : !!openCats.__uncategorized) ? "rotate(180deg)" : "rotate(0deg)",
                          transition: "transform 250ms ease",
                        }}
                      />
                    </button>
                    <div
                      style={{
                        display: "grid",
                        gridTemplateRows: (isSearching ? true : !!openCats.__uncategorized) ? "1fr" : "0fr",
                        transition: "grid-template-rows 280ms ease",
                      }}
                    >
                      <div style={{ overflow: "hidden" }}>
                        <div style={{ fontSize: "11px", color: COLORS.inkSoft, padding: "0 12px 6px" }}>
                          {t("sidebar.otherCategoryHint")}
                        </div>
                        <div style={{ display: "flex", flexDirection: "column", gap: "4px", padding: "0 6px 8px" }}>
                          {uncategorized.map(renderRecipeButton)}
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>


      {/* Sıra: "Tarifi Kendin Oluştur" en üstte ve ana (sarı) düğme; "Yeni Tarif Çıkar" onun eski yerinde, beyaz. */}
      <button
        onClick={onManual}
        style={{
          width: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: "8px",
          padding: "12px 16px",
          borderRadius: "8px",
          fontSize: "14px",
          fontWeight: 600,
          background: COLORS.mustard,
          color: COLORS.forestDark,
          border: "none",
          cursor: "pointer",
          marginTop: "24px",
        }}
      >
        <Pencil size={15} strokeWidth={2.5} />
        {t("sidebar.createManually")}
      </button>

      <button
        onClick={onAdd}
        style={{
          width: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: "8px",
          padding: "10px 16px",
          borderRadius: "8px",
          fontSize: "14px",
          fontWeight: 600,
          background: COLORS.panel,
          color: COLORS.ink,
          border: `1px solid ${COLORS.line}`,
          cursor: "pointer",
          marginTop: "8px",
        }}
      >
        <Plus size={16} strokeWidth={2.5} />
        {t("sidebar.addRecipe")}
      </button>

      <button
        onClick={onShopping}
        style={{
          width: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: "8px",
          padding: "10px 16px",
          borderRadius: "8px",
          fontSize: "14px",
          fontWeight: 600,
          background: COLORS.panel,
          color: COLORS.forest,
          border: `1px solid ${COLORS.forest}`,
          cursor: "pointer",
          marginTop: "8px",
        }}
      >
        <ShoppingCart size={16} />
        {t("sidebar.shoppingList")}
      </button>

      <button
        onClick={onPantry}
        style={{
          width: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: "8px",
          padding: "10px 16px",
          borderRadius: "8px",
          fontSize: "14px",
          fontWeight: 600,
          background: COLORS.panel,
          color: COLORS.mustardDark,
          border: `1px solid ${COLORS.mustard}`,
          cursor: "pointer",
          marginTop: "8px",
        }}
      >
        <Package size={16} />
        {t("sidebar.pantry")}
      </button>

      <button
        onClick={onNewCategory}
        style={{
          width: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: "8px",
          padding: "10px 16px",
          borderRadius: "8px",
          fontSize: "14px",
          fontWeight: 600,
          background: COLORS.panel,
          color: COLORS.ink,
          border: `1px dashed ${COLORS.line}`,
          cursor: "pointer",
          marginTop: "8px",
        }}
      >
        <FolderPlus size={16} />
        {t("sidebar.newCategory")}
      </button>

    </aside>
  );
}

function EmptyState({ onAdd }) {
  const { t } = useLanguage();
  return (
    <div
      style={{
        minHeight: "320px",
        borderRadius: "10px",
        border: `1px dashed ${COLORS.line}`,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        textAlign: "center",
        padding: "64px 24px",
      }}
    >
      <div style={{ padding: "12px", borderRadius: "9999px", background: "#EAE3D2", marginBottom: "16px" }}>
        <FileText size={22} color={COLORS.forest} />
      </div>
      <h2 style={{ fontFamily: SERIF, fontSize: "18px", color: COLORS.ink, margin: "0 0 4px" }}>{t("empty.title")}</h2>
      <p style={{ fontSize: "14px", color: COLORS.inkSoft, maxWidth: "360px", margin: "0 0 20px" }}>
        {t("empty.body")}
      </p>
      <button
        onClick={onAdd}
        style={{
          display: "flex",
          alignItems: "center",
          gap: "8px",
          padding: "10px 16px",
          borderRadius: "8px",
          fontSize: "14px",
          fontWeight: 600,
          background: COLORS.forest,
          color: "#F3EFE6",
          border: "none",
          cursor: "pointer",
        }}
      >
        <Plus size={16} strokeWidth={2.5} />
        {t("empty.button")}
      </button>
    </div>
  );
}

// Birden fazla yere kayıtta sonuç: hangi yere yazıldı, hangisine yazılamadı.
// "Tekrar dene" aynı tarifi (aynı id, aynı ad) yalnızca başarısız yerlere yazar.
function SaveResultBanner({ title, saved, failed, retrying, onRetry, onClose, fromShare }) {
  const { t } = useLanguage();
  return (
    <div
      role="alert"
      style={{
        position: "fixed",
        left: "50%",
        bottom: "calc(20px + env(safe-area-inset-bottom, 0px))",
        transform: "translateX(-50%)",
        width: "min(440px, calc(100vw - 32px))",
        boxSizing: "border-box",
        background: COLORS.forestDark,
        color: "#F3EFE6",
        padding: "12px 14px",
        borderRadius: "12px",
        boxShadow: "0 6px 20px rgba(0,0,0,0.25)",
        zIndex: 51,
        fontSize: "14px",
      }}
    >
      <div style={{ display: "flex", alignItems: "flex-start", gap: "8px" }}>
        <AlertCircle size={16} style={{ flexShrink: 0, marginTop: "2px" }} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 700, marginBottom: "4px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {fromShare ? t("save.fromShare", { title: title || t("common.untitledRecipe") }) : title || t("common.untitledRecipe")}
          </div>
          {saved.length > 0 && (
            <div style={{ display: "flex", gap: "6px", alignItems: "flex-start" }}>
              <Check size={14} color={COLORS.mustard} style={{ flexShrink: 0, marginTop: "3px" }} />
              <span>{t("save.savedTo", { places: saved.join(", ") })}</span>
            </div>
          )}
          <div style={{ display: "flex", gap: "6px", alignItems: "flex-start" }}>
            <X size={14} color="#F2B8A8" style={{ flexShrink: 0, marginTop: "3px" }} />
            <span>{t("save.failedTo", { places: failed.join(", ") })}</span>
          </div>
        </div>
        <button
          type="button"
          aria-label={t("common.close")}
          onClick={onClose}
          style={{ background: "transparent", border: "none", color: "#F3EFE6", cursor: "pointer", padding: "4px", flexShrink: 0 }}
        >
          <X size={18} />
        </button>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          disabled={retrying}
          style={{
            marginTop: "10px",
            width: "100%",
            minHeight: "40px",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: "6px",
            background: "transparent",
            border: `1px solid ${COLORS.mustard}`,
            color: COLORS.mustard,
            borderRadius: "8px",
            fontWeight: 700,
            cursor: retrying ? "default" : "pointer",
            opacity: retrying ? 0.6 : 1,
          }}
        >
          {retrying ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
          {t("save.retryFailed")}
        </button>
      )}
    </div>
  );
}

// AI'ın çıkardığı tarif kaydedilmeden önce: ad değiştirilebilir, kayıt yerleri
// seçilir. Ad değişikliği AI'a yeniden gitmez.
function ExtractReview({ review, onTitle, saveTargets, setSaveTargets, isPlus, families, busy, error, onConfirm, onBack }) {
  const { t } = useLanguage();
  const { recipe } = review;
  const ingredientCount = Array.isArray(recipe.ingredients) ? recipe.ingredients.length : 0;
  const stepCount = Array.isArray(recipe.instructions) ? recipe.instructions.length : 0;
  return (
    <div style={{ borderRadius: "14px", border: `1px solid ${COLORS.line}`, background: COLORS.panel, padding: "20px", boxShadow: CARD_SHADOW }}>
      <div style={{ display: "flex", alignItems: "center", gap: "8px", color: COLORS.forest, marginBottom: "4px" }}>
        <Check size={18} />
        <h2 style={{ fontFamily: SERIF, fontSize: "22px", margin: 0 }}>{t("review.heading")}</h2>
      </div>
      <p style={{ fontSize: "13px", color: COLORS.inkSoft, margin: "0 0 16px" }}>
        {t("review.summary", { ingredients: ingredientCount, steps: stepCount })}
      </p>

      <label
        htmlFor="extract-review-title"
        style={{ display: "block", fontSize: "11px", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.05em", color: COLORS.inkSoft, marginBottom: "6px" }}
      >
        {t("review.titleLabel")}
      </label>
      <input
        id="extract-review-title"
        value={review.title}
        onChange={(e) => onTitle(e.target.value)}
        maxLength={120}
        placeholder={recipe.title || ""}
        style={{
          width: "100%",
          boxSizing: "border-box",
          borderRadius: "8px",
          border: `1px solid ${COLORS.line}`,
          background: COLORS.paper,
          color: COLORS.ink,
          padding: "12px",
          fontSize: "16px",
          fontFamily: SERIF,
          outline: "none",
          marginBottom: "4px",
        }}
      />
      <div style={{ fontSize: "12px", color: COLORS.inkSoft, marginBottom: "16px" }}>{t("review.titleHint")}</div>

      <SaveTargetPicker saveTargets={saveTargets} setSaveTargets={setSaveTargets} isPlus={isPlus} families={families} />

      {error && <InlineError message={error} />}

      <button
        onClick={onConfirm}
        disabled={busy}
        style={{
          marginTop: "8px",
          width: "100%",
          minHeight: "48px",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: "8px",
          borderRadius: "10px",
          fontSize: "15px",
          fontWeight: 700,
          background: COLORS.mustard,
          color: COLORS.forestDark,
          border: "none",
          cursor: busy ? "default" : "pointer",
          opacity: busy ? 0.6 : 1,
        }}
      >
        {busy ? <Loader2 size={16} className="spin" /> : <Check size={16} />}
        {busy ? t("review.saving") : t("review.save")}
      </button>
      <button
        onClick={onBack}
        disabled={busy}
        style={{ marginTop: "6px", width: "100%", padding: "10px", background: "transparent", border: "none", color: COLORS.inkSoft, fontSize: "13px", cursor: "pointer" }}
      >
        {t("review.back")}
      </button>
      <style>{`.spin { animation: spin 1s linear infinite; } @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}

// Çevrimdışı bandı: kayıtlı kopya gösteriliyor (tarihiyle) ya da henüz indirilmemiş.
// QR / internet yok penceresindeki hata ve bilgi yazısı: kutu yok, doğrudan yeşil zeminde.
const QR_PLAIN_TEXT = { margin: "4px 2px 6px", fontSize: "15px", lineHeight: 1.5, color: "#F3EFE6", textAlign: "center" };

// İnternet yok penceresi: başlıktaki simgeye basılı tutunca. Görünüm QR pencereleriyle
// aynı (qr/qrTheme.js): dokulu yeşil kart, bulanık arka plan, açılış/kapanış animasyonu.
function OfflineInfoSheet({ savedAt, serverDown, closing, onRetry, onClose }) {
  const { t, language } = useLanguage();
  const date = savedAt ? new Date(savedAt).toLocaleString(language === "tr" ? "tr-TR" : "en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";
  const text = savedAt ? t(serverDown ? "offline.cachedServer" : "offline.cached", { date }) : t("offline.notDownloaded");
  return (
    <div className={`qr-root${closing ? " is-closing" : ""}`} role="dialog" aria-modal="true" aria-label={t("offline.badge")} style={QR_STYLES.root}>
      <style>{QR_SHEET_CSS}</style>
      <div className="qr-backdrop" onClick={onClose} style={QR_STYLES.backdrop} />
      <div className="qr-card" style={{ ...QR_STYLES.card, fontFamily: BODY, maxWidth: 360 }}>
        <div style={QR_STYLES.header}>
          <span style={{ width: 38, height: 38, borderRadius: 999, background: QR_COLORS.mustard, display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
            <WifiOff size={18} color={COLORS.forestDark} />
          </span>
          <h2 style={QR_STYLES.title}>{t("offline.badge")}</h2>
          <button type="button" onClick={onClose} aria-label={t("common.close")} style={QR_STYLES.closeBtn}>
            <X size={18} />
          </button>
        </div>
        <p role="status" style={{ ...QR_PLAIN_TEXT, textAlign: "left", margin: 0 }}>{text}</p>
        <button type="button" onClick={onRetry} style={{ ...QR_STYLES.goldBtn, width: "100%" }}>
          <RefreshCw size={16} color={QR_COLORS.gold} />
          {t("offline.retry")}
        </button>
      </div>
    </div>
  );
}

// Gönderen: tarifin QR'ı. Kod sunucuda oluşturulur (aynı tarif için açık paylaşım
// varsa aynısı döner); "Paylaşımı durdur" kodu hemen geçersiz kılar.
function ShareQrSheet({ title, source, closing, onClose }) {
  const { t } = useLanguage();
  const [state, setState] = useState({ status: "loading" });
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let cancelled = false;
    authedFetch("/api/data?resource=recipe-shares", { method: "POST", body: { action: "create", ...source } })
      .then((data) => {
        if (!cancelled) setState({ status: "ready", token: data.token, expiresAt: data.expiresAt });
      })
      .catch((e) => {
        if (!cancelled) setState({ status: "error", message: e?.code === "recipe_locked" ? t("share.locked") : e?.code === "rate_limited" ? e.message : t("share.error") });
      });
    return () => {
      cancelled = true;
    };
  }, [source, t]);
  const url = state.status === "ready" ? buildShareUrl(window.location.origin, state.token) : "";
  const stop = async () => {
    setState((s) => ({ ...s, stopping: true }));
    try {
      await authedFetch("/api/data?resource=recipe-shares", { method: "POST", body: { action: "revoke", ...source } });
      setState({ status: "stopped" });
    } catch (e) {
      setState((s) => ({ ...s, stopping: false, stopError: t("share.error") }));
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (e) {
      // pano yoksa sessizce geç
    }
  };
  // Görünüm: qr/qrTheme.js — dokulu yeşil kart, hardal çerçeveli QR, bulanık arka plan.
  // Açıklama yazıları bilerek yok (süre/gizlilik kuralları docs/qr-ve-cevrimdisi.md).
  return (
    <div className={`qr-root${closing ? " is-closing" : ""}`} role="dialog" aria-modal="true" aria-label={t("share.qrTitle")} style={QR_STYLES.root}>
      <style>{QR_SHEET_CSS}</style>
      <div className="qr-backdrop" onClick={onClose} style={QR_STYLES.backdrop} />
      <div className="qr-card" style={{ ...QR_STYLES.card, fontFamily: BODY }}>
        <div style={QR_STYLES.header}>
          <QrCode size={20} color={QR_COLORS.gold} style={{ flexShrink: 0 }} />
          <h2 style={QR_STYLES.title}>{title || t("share.qrTitle")}</h2>
          <button type="button" onClick={onClose} aria-label={t("common.close")} style={QR_STYLES.closeBtn}>
            <X size={18} />
          </button>
        </div>
        {state.status === "loading" && (
          <div style={{ display: "flex", alignItems: "center", gap: "8px", color: QR_COLORS.paperSoft, fontSize: "14px", padding: "40px 0", justifyContent: "center" }}>
            <Loader2 size={16} className="spin" /> {t("share.qrCreating")}
            <style>{`.spin { animation: spin 1s linear infinite; } @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}</style>
          </div>
        )}
        {state.status === "error" && <p style={QR_PLAIN_TEXT}>{state.message}</p>}
        {state.status === "stopped" && <p style={QR_PLAIN_TEXT}>{t("share.stopped")}</p>}
        {state.status === "ready" && (
          <>
            <div style={QR_STYLES.codeTile}>
              <QrCodeView value={url} size={236} label={t("share.qrTitle")} dark={QR_COLORS.codeDark} light={QR_COLORS.codeLight} />
            </div>
            {state.stopError && <p style={QR_PLAIN_TEXT}>{state.stopError}</p>}
            <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
              {typeof navigator !== "undefined" && navigator.clipboard && (
                <button type="button" onClick={copy} style={{ ...QR_STYLES.solidGoldBtn, flex: 1, fontSize: "14px" }}>
                  {copied ? <Check size={15} /> : <Copy size={15} />}
                  {copied ? t("share.copied") : t("share.copyLink")}
                </button>
              )}
              <button type="button" onClick={stop} disabled={state.stopping} style={{ ...QR_STYLES.quietBtn, flex: 1, opacity: state.stopping ? 0.6 : 1 }}>
                {t("share.stop")}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// Alıcı: QR'dan gelen tarifin önizlemesi + ad, kategori ve kayıt yerleri. Kayıt
// normal yoldan (sürümlü /api/data); aynı koddan zaten eklenmiş yerler seçilemez.
function QrImportView({ state, existing, placeName, onTitle, onCategory, saveTargets, setSaveTargets, isPlus, families, onConfirm, onRetry, onScanAgain, onOpenExisting }) {
  const { t } = useLanguage();
  const card = { borderRadius: "14px", border: `1px solid ${COLORS.line}`, background: COLORS.panel, padding: "20px", boxShadow: CARD_SHADOW, display: "flex", flexDirection: "column", gap: "12px" };
  const secondary = { padding: "10px", background: "transparent", border: "none", color: COLORS.forest, fontSize: "14px", fontWeight: 600, cursor: "pointer" };
  if (state.status === "loading") {
    return (
      <div style={{ ...card, alignItems: "center", color: COLORS.inkSoft, fontSize: "14px" }}>
        <Loader2 size={20} className="spin" />
        {t("share.importLoading")}
        <style>{`.spin { animation: spin 1s linear infinite; } @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}</style>
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <div style={card}>
        <h2 style={{ fontFamily: SERIF, fontSize: "22px", margin: 0 }}>{t("share.importTitle")}</h2>
        <InlineError message={t(state.error)} />
        {state.error !== "share.importUnavailable" && (
          <button type="button" onClick={onRetry} style={secondary}>
            {t("offline.retry")}
          </button>
        )}
        <button type="button" onClick={onScanAgain} style={secondary}>
          {t("share.scanAgain")}
        </button>
      </div>
    );
  }
  const { recipe, own } = state.data;
  const ingredients = Array.isArray(recipe.ingredients) ? recipe.ingredients : [];
  const steps = Array.isArray(recipe.instructions) ? recipe.instructions.length : 0;
  const tips = tipsOf(recipe).length;
  const existingPlaces = Object.keys(existing);
  const remaining = saveTargets.filter((k) => !existing[k]);
  const firstExisting = existingPlaces.length ? existing[existingPlaces.includes(PERSONAL) ? PERSONAL : existingPlaces[0]] : null;
  return (
    <div style={card}>
      <div style={{ display: "flex", alignItems: "center", gap: "8px", color: COLORS.forest }}>
        <QrCode size={18} />
        <h2 style={{ fontFamily: SERIF, fontSize: "22px", margin: 0 }}>{t("share.importTitle")}</h2>
      </div>
      <p style={{ fontSize: "13px", color: COLORS.inkSoft, margin: 0 }}>
        {t("share.importSummary", { ingredients: ingredients.length, steps, tips })}
        {recipe.servings ? ` · ${t("share.importServings", { n: recipe.servings })}` : ""}
      </p>
      {ingredients.length > 0 && (
        <ul style={{ margin: 0, padding: "0 0 0 18px", fontSize: "13px", color: COLORS.ink, maxHeight: "160px", overflowY: "auto" }}>
          {ingredients.map((ing, i) => (
            <li key={i}>{[ing && ing.amount, ing && ing.name].filter(Boolean).join(" ")}</li>
          ))}
        </ul>
      )}
      {own && <p style={{ margin: 0, fontSize: "13px", color: COLORS.inkSoft }}>{t("share.importOwn")}</p>}
      {existingPlaces.length > 0 && (
        <div style={{ fontSize: "13px", color: COLORS.ink, background: COLORS.paper, borderRadius: "10px", padding: "10px 12px" }}>
          {t("share.already", { places: existingPlaces.map(placeName).join(", ") })}
          <button type="button" onClick={() => onOpenExisting(firstExisting)} style={{ ...secondary, display: "block", padding: "6px 0 0" }}>
            {t("share.openExisting")}
          </button>
        </div>
      )}
      <label htmlFor="qr-import-title" style={{ display: "block", fontSize: "11px", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.05em", color: COLORS.inkSoft }}>
        {t("review.titleLabel")}
      </label>
      <input
        id="qr-import-title"
        value={state.title}
        onChange={(e) => onTitle(e.target.value)}
        maxLength={120}
        placeholder={recipe.title || ""}
        style={{ width: "100%", boxSizing: "border-box", borderRadius: "8px", border: `1px solid ${COLORS.line}`, background: COLORS.paper, color: COLORS.ink, padding: "12px", fontSize: "16px", fontFamily: SERIF, outline: "none" }}
      />
      <div style={{ fontSize: "11px", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.05em", color: COLORS.inkSoft }}>{t("share.categoryLabel")}</div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
        <CategoryChips value={state.category} onChange={onCategory} scopes={saveTargets} />
      </div>
      <SaveTargetPicker saveTargets={saveTargets} setSaveTargets={setSaveTargets} isPlus={isPlus} families={families} />
      {state.saveError && <InlineError message={state.saveError} />}
      <button
        onClick={onConfirm}
        disabled={state.busy || remaining.length === 0}
        style={{ width: "100%", minHeight: "48px", display: "flex", alignItems: "center", justifyContent: "center", gap: "8px", borderRadius: "10px", fontSize: "15px", fontWeight: 700, background: COLORS.mustard, color: COLORS.forestDark, border: "none", cursor: state.busy ? "default" : "pointer", opacity: state.busy || remaining.length === 0 ? 0.6 : 1 }}
      >
        {state.busy ? <Loader2 size={16} className="spin" /> : <Check size={16} />}
        {state.busy ? t("review.saving") : t("review.save")}
      </button>
      <button type="button" onClick={onScanAgain} disabled={state.busy} style={secondary}>
        {t("share.scanAgain")}
      </button>
      <style>{`.spin { animation: spin 1s linear infinite; } @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}

function SaveTargetPicker({ saveTargets, setSaveTargets, isPlus, families }) {
  const { t } = useLanguage();
  const options = [
    { key: PERSONAL, label: t("saveTarget.personal") },
    ...(isPlus ? families.map((f) => ({ key: f.id, label: f.name })) : []),
  ];

  const toggle = (key) => {
    setSaveTargets((prev) => {
      if (prev.includes(key)) {
        const next = prev.filter((k) => k !== key);
        return next.length === 0 ? prev : next; // en az bir yer seçili kalmalı
      }
      return [...prev, key];
    });
  };

  return (
    <>
      <label
        style={{
          display: "block",
          fontSize: "11px",
          fontWeight: 600,
          textTransform: "uppercase",
          letterSpacing: "0.05em",
          color: COLORS.inkSoft,
          marginBottom: "6px",
        }}
      >
        {t("saveTarget.label")} {options.length > 1 && <span style={{ textTransform: "none", fontWeight: 400 }}>{t("saveTarget.multiHint")}</span>}
      </label>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginBottom: "16px" }}>
        {options.map((opt) => {
          const selected = saveTargets.includes(opt.key);
          return (
            <button
              key={opt.key}
              type="button"
              onClick={() => toggle(opt.key)}
              style={{
                display: "flex",
                alignItems: "center",
                gap: "6px",
                padding: "8px 14px",
                borderRadius: "9999px",
                fontSize: "13px",
                fontWeight: 600,
                border: `1px solid ${selected ? COLORS.forest : COLORS.line}`,
                background: selected ? COLORS.forest : "transparent",
                color: selected ? "#F3EFE6" : COLORS.inkSoft,
                cursor: "pointer",
              }}
            >
              {selected && <Check size={13} />}
              {opt.label}
            </button>
          );
        })}
      </div>
    </>
  );
}

function AddForm({ link, caption, notes, images, category, busy, error, setLink, setCaption, setNotes, setImages, setCategory, saveTargets, setSaveTargets, isPlus, families, onSubmit, onScanQr, onCancel, review, onReviewTitle, onConfirmReview, onBackFromReview }) {
  const { t, categoryLabel } = useLanguage();
  const [fetchingCaption, setFetchingCaption] = useState(false);
  const [captionFetchError, setCaptionFetchError] = useState("");
  const fetchedForLinkRef = React.useRef("");

  const tryAutoFetchCaption = useCallback(async (rawLink) => {
    const trimmed = (rawLink || "").trim();
    if (!trimmed || !/^https?:\/\//i.test(trimmed) || !/tiktok\.com|youtu\.be|youtube\.com|instagram\.com/i.test(trimmed)) return;
    if (fetchedForLinkRef.current === trimmed) return;
    fetchedForLinkRef.current = trimmed;
    setFetchingCaption(true);
    setCaptionFetchError("");
    try {
      const data = await fetchCaption(trimmed);
      setCaption((prev) => (prev && prev.trim() ? prev : data.caption));
    } catch (e) {
      setCaptionFetchError(e.message || t("errors.captionFetchFailed"));
    } finally {
      setFetchingCaption(false);
    }
  }, [setCaption]);

  useEffect(() => {
    if (link && link.trim()) tryAutoFetchCaption(link);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const labelStyle = {
    display: "block",
    fontSize: "11px",
    fontWeight: 600,
    textTransform: "uppercase",
    letterSpacing: "0.05em",
    color: COLORS.inkSoft,
    marginBottom: "6px",
  };
  const inputStyle = {
    width: "100%",
    borderRadius: "8px",
    border: `1px solid ${COLORS.line}`,
    background: COLORS.paper,
    color: COLORS.ink,
    padding: "10px 12px",
    fontSize: "14px",
    outline: "none",
    boxSizing: "border-box",
  };

  // Seçilen görseller hemen küçültülüp JPEG'e çevriliyor (src/imageCompress.js):
  // hem önizleme hem gönderilen veri bu küçük kopya. Sınırın üstündekiler
  // eklenmiyor; kullanıcı neyin neden eklenmediğini görüyor.
  const [imageError, setImageError] = useState("");
  const [processingImages, setProcessingImages] = useState(0);
  const handleImageSelect = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (!files.length) return;
    setImageError("");
    const room = MAX_IMAGES - images.length - processingImages;
    const accepted = files.slice(0, Math.max(0, room));
    let message = files.length > accepted.length ? t("errors.tooManyImages", { max: MAX_IMAGES }) : "";
    setProcessingImages((n) => n + accepted.length);
    const added = [];
    const asPayload = (list) => list.map((img) => ({ mediaType: img.mediaType, data: img.base64 }));
    for (const file of accepted) {
      try {
        const out = await compressImageFile(file);
        const candidate = { id: uid(), mediaType: out.mediaType, base64: out.base64, previewUrl: out.previewUrl };
        // Toplam boyut (shared/imageLimits.js) aşılacaksa bu görsel eklenmiyor.
        if (validateImageBatch(asPayload([...images, ...added, candidate]))) {
          if (!message) message = t("errors.imagesTotalTooLarge");
        } else {
          added.push(candidate);
        }
      } catch (err) {
        if (!message) message = serverErrorMessage(err.code) || t("errors.imageProcessFailed");
      }
    }
    if (added.length) setImages((prev) => [...prev, ...added]);
    setProcessingImages((n) => n - accepted.length);
    if (message) setImageError(message);
  };

  const removeImage = (id) => {
    setImageError("");
    setImages((prev) => prev.filter((img) => img.id !== id));
  };

  if (review) {
    return (
      <ExtractReview
        review={review}
        onTitle={onReviewTitle}
        saveTargets={saveTargets}
        setSaveTargets={setSaveTargets}
        isPlus={isPlus}
        families={families}
        busy={busy}
        error={error}
        onConfirm={onConfirmReview}
        onBack={onBackFromReview}
      />
    );
  }

  return (
    <div style={{ borderRadius: "14px", border: `1px solid ${COLORS.line}`, background: COLORS.panel, padding: "24px", boxShadow: CARD_SHADOW }}>
      <h2 style={{ fontFamily: SERIF, fontSize: "18px", color: COLORS.ink, margin: "0 0 4px" }}>{t("addForm.title")}</h2>
      <p style={{ fontSize: "14px", color: COLORS.inkSoft, margin: "0 0 20px" }}>
        {t("addForm.introPart1")} <strong>{t("addForm.introStrong")}</strong> {t("addForm.introPart2")}
      </p>

      {onScanQr && (
        <button
          type="button"
          onClick={onScanQr}
          style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: "8px", width: "100%", minHeight: "44px", marginBottom: "20px", borderRadius: "10px", border: `1px dashed ${COLORS.forest}`, background: "transparent", color: COLORS.forest, fontSize: "14px", fontWeight: 600, cursor: "pointer" }}
        >
          <ScanLine size={16} />
          {t("share.addFromQr")}
        </button>
      )}

      <label style={labelStyle}>{t("addForm.videoLink")}</label>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "8px",
          borderRadius: "8px",
          border: `1px solid ${COLORS.line}`,
          background: COLORS.paper,
          padding: "10px 12px",
          marginBottom: "16px",
        }}
      >
        <Link2 size={15} color={COLORS.inkSoft} />
        <input
          type="text"
          value={link}
          onChange={(e) => setLink(e.target.value)}
          onBlur={(e) => tryAutoFetchCaption(e.target.value)}
          placeholder={t("addForm.linkPlaceholder")}
          style={{ flex: 1, background: "transparent", border: "none", outline: "none", fontSize: "14px", color: COLORS.ink }}
        />
      </div>

      <label style={labelStyle}>{t("addForm.screenshotLabel")}</label>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "10px", marginBottom: "16px" }}>
        {images.map((img) => (
          <div key={img.id} style={{ position: "relative", width: "72px", height: "72px", flexShrink: 0 }}>
            <img
              src={img.previewUrl}
              alt=""
              style={{ width: "100%", height: "100%", objectFit: "cover", borderRadius: "8px", border: `1px solid ${COLORS.line}` }}
            />
            <button
              onClick={() => removeImage(img.id)}
              aria-label={t("addForm.removeImage")}
              style={{
                position: "absolute",
                top: "-6px",
                right: "-6px",
                width: "20px",
                height: "20px",
                borderRadius: "9999px",
                background: COLORS.danger,
                color: "#FFFFFF",
                border: "none",
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <X size={12} />
            </button>
          </div>
        ))}
        <label
          style={{
            width: "72px",
            height: "72px",
            flexShrink: 0,
            borderRadius: "8px",
            border: `1px dashed ${COLORS.forest}`,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: "4px",
            cursor: "pointer",
            color: COLORS.forest,
          }}
        >
          <Plus size={18} />
          <span style={{ fontSize: "10px", fontWeight: 600 }}>{t("addForm.addImage")}</span>
          <input type="file" accept="image/*" multiple onChange={handleImageSelect} style={{ display: "none" }} />
        </label>
        {processingImages > 0 && (
          <div style={{ width: "72px", height: "72px", flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center" }}>
            <Loader2 size={18} className="spin" color={COLORS.forest} />
          </div>
        )}
      </div>
      {imageError && (
        <div role="alert" style={{ fontSize: "12px", color: COLORS.danger, margin: "-8px 0 16px" }}>
          {imageError}
        </div>
      )}

      <label style={labelStyle}>
        {t("addForm.captionLabel")}
        {fetchingCaption && (
          <span style={{ marginLeft: "8px", fontWeight: 400, textTransform: "none", color: COLORS.mustardDark }}>
            {t("addForm.autoFetching")}
          </span>
        )}
      </label>
      {captionFetchError && (
        <div style={{ fontSize: "12px", color: COLORS.inkSoft, marginBottom: "6px" }}>{captionFetchError}</div>
      )}
      <textarea
        value={caption}
        onChange={(e) => setCaption(e.target.value)}
        placeholder={t("addForm.captionPlaceholder")}
        rows={4}
        style={{ ...inputStyle, marginBottom: "16px", resize: "vertical" }}
      />

      <label style={labelStyle}>{t("addForm.notesLabel")}</label>
      <textarea
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        placeholder={t("addForm.notesPlaceholder")}
        rows={2}
        style={{ ...inputStyle, marginBottom: "16px", resize: "vertical" }}
      />

      <label style={labelStyle}>{t("addForm.categoryLabel")}</label>

      <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginBottom: "8px" }}>
        <CategoryChips value={category} onChange={setCategory} scopes={saveTargets} />
      </div>

      <SaveTargetPicker saveTargets={saveTargets} setSaveTargets={setSaveTargets} isPlus={isPlus} families={families} />

      {error && (
        <div
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: "8px",
            fontSize: "14px",
            padding: "10px 12px",
            borderRadius: "8px",
            background: "#F5E4E0",
            color: COLORS.danger,
            marginTop: "12px",
          }}
        >
          <AlertCircle size={16} style={{ marginTop: "2px", flexShrink: 0 }} />
          <span>{error}</span>
        </div>
      )}

      <div style={{ display: "flex", alignItems: "center", gap: "12px", marginTop: "16px" }}>
        <button
          onClick={onSubmit}
          disabled={busy || processingImages > 0}
          style={{
            display: "flex",
            alignItems: "center",
            gap: "8px",
            padding: "10px 16px",
            borderRadius: "8px",
            fontSize: "14px",
            fontWeight: 600,
            background: COLORS.mustard,
            color: COLORS.forestDark,
            border: "none",
            cursor: busy ? "default" : "pointer",
            opacity: busy ? 0.6 : 1,
          }}
        >
          {busy ? <Loader2 size={16} className="spin" /> : <ChefHat size={16} />}
          {busy ? t("addForm.extracting") : t("addForm.extract")}
        </button>
        <button
          onClick={onCancel}
          disabled={busy}
          style={{ padding: "10px 16px", borderRadius: "8px", fontSize: "14px", fontWeight: 500, background: "transparent", color: COLORS.inkSoft, border: "none", cursor: "pointer" }}
        >
          {t("common.cancel")}
        </button>
      </div>
      <style>{`.spin { animation: spin 1s linear infinite; } @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}

// "1 porsiyon" / "4 porsiyon" — tekil için ayrı metin (İngilizce'de "1 servings" olmasın).
// unit: kaynakta adet ("12 adet kurabiye") ya da dilim yazıyorsa o birimle gösterilir (bkz. servingsUnitOf).
function formatServings(t, n, unit = "porsiyon") {
  if (unit === "adet") return n === 1 ? t("servings.onePiece") : t("detail.pieces", { n });
  if (unit === "dilim") return n === 1 ? t("servings.oneSlice") : t("detail.slices", { n });
  return n === 1 ? t("servings.one") : t("detail.servings", { n });
}

// Tarif Detay'daki porsiyon metni. Hesaplanan tahminde makul aralık da yazılır ("Tahmini 6 porsiyon (5–8)");
// aralık yalnızca malzemelerden hesaplanan (servings_basis "hesap") tariflerde kayıtlıdır.
function servingsLabel(t, recipe) {
  const n = recipe.servings;
  if (isSuggestedServings(recipe)) return t(n === 1 ? "detail.servingsSuggestedOne" : "detail.servingsSuggested", { n });
  if (!isEstimatedServings(recipe)) return formatServings(t, n, servingsUnitOf(recipe));
  const range = recipe.servings_basis === "hesap" && Array.isArray(recipe.servings_range) ? recipe.servings_range : null;
  return range ? t("detail.servingsEstimatedRange", { n, lo: range[0], hi: range[1] }) : t("detail.servingsEstimated", { n });
}

// Porsiyon kesin değilse "Tahmini" gösterilir: malzemelerden hesaplandıysa (shared/portionEstimate.js)
// ya da servings_basis hiç yoksa (eski tarifler — AI o dönem kaynağa bakmadan sayı uydurmak zorundaydı).
// Sadece gösterim: eski kayıtlara yazılmaz. "kaynak"/"kullanici" düz, "bilinmiyor"da sayı yok.
// "oneri": kaynakta porsiyon ve (bazı) miktarlar yok; kayıtlı sayı önerilen miktarların tabanıdır
// (shared/portionEstimate.js applyPortionEstimate). O da tahmindir.
const isSuggestedServings = (recipe) => !!recipe && recipe.servings_basis === "oneri" && baseServingsOf(recipe) != null;
const isEstimatedServings = (recipe) => !!recipe && (recipe.servings_basis === "hesap" || recipe.servings_basis == null || isSuggestedServings(recipe));

// Pişirme modunun ilk ekranındaki porsiyon seçici: − 4 +. Seçim yalnızca o pişirme
// oturumunda (CookMode state'i) yaşar; kayıtlı porsiyon değişmez (o Tarifi Düzenle'den değişir).
function ServingsStepper({ base, value, onChange, estimated, suggested, unit }) {
  const { t } = useLanguage();
  const min = Math.min(MIN_SERVINGS, base);
  const max = maxServingsFor(base);
  const btn = (disabled) => ({
    width: "52px",
    height: "52px",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: "9999px",
    border: `1px solid ${COLORS.line}`,
    background: COLORS.panel,
    color: disabled ? COLORS.line : COLORS.forest,
    cursor: disabled ? "default" : "pointer",
    padding: 0,
  });
  return (
    <div style={{ textAlign: "center" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: "28px" }}>
        <button onClick={() => onChange(value - 1)} disabled={value <= min} aria-label={t("servings.decrease")} style={btn(value <= min)}>
          <Minus size={22} />
        </button>
        <span style={{ minWidth: "56px", textAlign: "center", fontFamily: SERIF, fontSize: "44px", fontWeight: 700, color: COLORS.ink }} aria-live="polite">
          {value}
        </span>
        <button onClick={() => onChange(value + 1)} disabled={value >= max} aria-label={t("servings.increase")} style={btn(value >= max)}>
          <Plus size={22} />
        </button>
      </div>
      <div style={{ fontSize: "12px", color: COLORS.inkSoft, marginTop: "12px", minHeight: "16px" }}>
        {value !== base ? t(suggested ? "servings.originalSuggested" : estimated ? "servings.originalEstimated" : "servings.original", { count: formatServings(t, base, unit) }) : ""}
      </div>
    </div>
  );
}

// Veri yüklenemedi: boş liste yerine açık bir hata + "Tekrar dene". Bu durumda
// o listeyi değiştiren işlemler yapılmaz (bkz. src/syncedBuckets.js).
function LoadFailedNotice({ message, onRetry, compact }) {
  const { t } = useLanguage();
  return (
    <div
      role="alert"
      style={{
        display: "flex",
        alignItems: "center",
        gap: "8px",
        fontSize: "13px",
        padding: compact ? "8px 12px" : "12px",
        borderRadius: "8px",
        background: "#F6E3DC",
        color: COLORS.ink,
        marginBottom: "8px",
      }}
    >
      <AlertCircle size={16} style={{ flexShrink: 0, color: "#A2462A" }} />
      <span style={{ flex: 1 }}>{message}</span>
      {onRetry && (
        <button
          onClick={onRetry}
          style={{ background: "transparent", border: "none", color: COLORS.forest, fontWeight: 700, fontSize: "13px", cursor: "pointer", padding: 0, flexShrink: 0 }}
        >
          {t("load.retry")}
        </button>
      )}
    </div>
  );
}

function InlineError({ message }) {
  return (
    <div role="alert" style={{ fontSize: "13px", color: "#A2462A", margin: "0 0 10px" }}>
      {message}
    </div>
  );
}

// Çeviri durum şeridi: yüklenirken küçük bir not (tarif asıl haliyle görünmeye devam eder),
// hata olursa asıl tarif + "Tekrar dene". Ekranı kilitlemez.
function TranslationStatus({ status, onRetry }) {
  const { t } = useLanguage();
  if (status !== "loading" && status !== "error" && status !== "too_large") return null;
  const messageKey = status === "loading" ? "translation.loading" : status === "too_large" ? "translation.tooLarge" : "translation.failed";
  return (
    <div
      role="status"
      style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px", padding: "8px 12px", borderRadius: "8px", background: "#EFE9D8", color: COLORS.inkSoft }}
    >
      {status === "loading" ? <Loader2 size={14} className="spin" /> : <AlertCircle size={14} />}
      <span style={{ flex: 1 }}>{t(messageKey)}</span>
      {status === "error" && onRetry && (
        <button onClick={onRetry} style={{ background: "transparent", border: "none", color: COLORS.forest, fontWeight: 700, fontSize: "13px", cursor: "pointer", padding: 0 }}>
          {t("translation.retry")}
        </button>
      )}
      <style>{`.spin { animation: spin 1s linear infinite; } @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}

// Malzeme satırı düzeni (Tarif Detay + Pişirme modu): ad ve miktar aynı satırda; ikisi sığmazsa
// miktar alt satıra, sağa yaslı geçer. Ad en az ~9rem yer alır (kelime kelime aşağı uzamaz),
// uzun miktar sarılır (kesilmez, yatay taşmaz). Yazı küçültülmez, metin gizlenmez.
const INGREDIENT_ROW_STYLE = { display: "flex", flexWrap: "wrap", alignItems: "baseline", columnGap: "12px", rowGap: "2px", minWidth: 0 };
const INGREDIENT_NAME_STYLE = { flex: "1 1 9rem", minWidth: 0, overflowWrap: "anywhere" };
const INGREDIENT_AMOUNT_STYLE = { flex: "0 1 auto", marginLeft: "auto", maxWidth: "100%", textAlign: "right", overflowWrap: "anywhere" };

function IngredientGroupTitle({ children, first }) {
  return (
    <li
      style={{
        listStyle: "none",
        margin: first ? "0 0 2px" : "10px 0 2px",
        fontSize: "12px",
        fontWeight: 700,
        letterSpacing: "0.02em",
        color: COLORS.mustardDark,
      }}
    >
      {children}
    </li>
  );
}

// Tahmini miktar içeren tarifte listenin altında tek, kısa ortak not (satır satır açıklama yok).
// Öneri tabanlı tarifte (servings_basis "oneri") not, önerinin kaç kişilik olduğunu da söyler.
function EstimatedAmountsNote({ ingredients, recipe }) {
  const { t } = useLanguage();
  if (!hasEstimatedAmounts(ingredients)) return null;
  let text = t("detail.estimatedNote");
  if (isSuggestedServings(recipe)) {
    const count = formatServings(t, recipe.servings, "porsiyon");
    text = recipe.servings === 1 ? t("detail.suggestedNoteOne") : t("detail.suggestedNote", { count });
  }
  return <p style={{ fontSize: "12px", lineHeight: 1.45, color: COLORS.inkSoft, margin: "12px 0 0" }}>{text}</p>;
}

function IngredientList({ ingredients, language, recipe }) {
  // Bir bölümden sonra gelen bölümsüz satırlar o bölüme aitmiş gibi görünmesin.
  const { t } = useLanguage();
  return (
    <>
    <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "8px" }}>
      {groupRuns(ingredients).flatMap((run, r) => [
        ...(run.group || r > 0 ? [<IngredientGroupTitle key={`g${r}`} first={r === 0}>{run.group || t("detail.otherIngredients")}</IngredientGroupTitle>] : []),
        ...run.items.map(({ ing, index }) => {
          const amount = displayIngredient(ing, 1, language).text;
          return (
            <li key={index} style={{ ...INGREDIENT_ROW_STYLE, fontSize: "14px" }}>
              <span style={{ ...INGREDIENT_NAME_STYLE, color: COLORS.ink }}>{ing.name}</span>
              {amount ? <span style={{ ...INGREDIENT_AMOUNT_STYLE, color: COLORS.inkSoft }}>{amount}</span> : null}
            </li>
          );
        }),
      ])}
    </ul>
    <EstimatedAmountsNote ingredients={ingredients} recipe={recipe} />
    </>
  );
}

// Kişisel tarifi aileye taşı (kişisel kopya kalkar) ya da kopyala (iki yerde
// kalır). Taşımada önce aileye yazılır; seçilen her aileye yazılamadıysa kişisel
// tarif silinmez. Tekrar denemek kopya üretmez (aynı id). Sonuç mesajı, taşıma
// sonrası seçenekler kaybolsa da görünür kalır.
// Aynı tarifin bağımsız kopyaları arasında geçiş: düzenleme ve silme yalnızca
// seçili kopyaya uygulanır (bunu da yazar).
function CopySwitcher({ copies, activeId, onSelect }) {
  const { t } = useLanguage();
  return (
    <div style={{ borderRadius: "12px", border: `1px solid ${COLORS.line}`, background: COLORS.panel, padding: "12px 14px" }}>
      <div style={{ fontSize: "12px", fontWeight: 700, color: COLORS.forest, marginBottom: "8px" }}>{t("copies.heading")}</div>
      <div role="tablist" style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
        {copies.map((c) => {
          const on = c.id === activeId;
          return (
            <button
              key={c.id}
              role="tab"
              aria-selected={on}
              onClick={() => !on && onSelect(c.id)}
              style={{
                padding: "7px 12px",
                borderRadius: "9999px",
                fontSize: "13px",
                fontWeight: 600,
                border: `1px solid ${on ? COLORS.forest : COLORS.line}`,
                background: on ? COLORS.forest : "transparent",
                color: on ? "#F3EFE6" : COLORS.inkSoft,
                cursor: on ? "default" : "pointer",
              }}
            >
              {c.label}
            </button>
          );
        })}
      </div>
      <p style={{ fontSize: "12px", color: COLORS.inkSoft, margin: "8px 0 0" }}>{t("copies.hint")}</p>
    </div>
  );
}

// Taşı/kopyala paneli. info: transferOptions sonucu (null = yapılacak işlem yok).
// variant "inline": tarif ekranında düğme + açılır panel. "modal": basılı tutma
// penceresinin içi (hep açık; onClose ile kapanır).
function RecipeTransfer({ info, familyNameById, onTransfer, variant = "inline", onClose }) {
  const { t } = useLanguage();
  const inModal = variant === "modal";
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState([]);
  const [busy, setBusy] = useState(null); // "move" | "copy" | null
  const [result, setResult] = useState(null); // { tone: "ok" | "warn" | "error", text }
  const available = (info && info.families) || [];
  const canMove = !!(info && info.canMove);
  const availableIds = available.map((f) => f.id).join(",");

  useEffect(() => {
    // Tek aile varsa doğrudan seçili; liste değişince geçersiz seçim atılır.
    setSelected((prev) => {
      const ids = availableIds ? availableIds.split(",") : [];
      const kept = prev.filter((id) => ids.includes(id));
      return kept.length ? kept : ids.length === 1 ? ids : [];
    });
  }, [availableIds]);

  const name = (id) => familyNameById[id] || t("common.family");

  const run = async (mode) => {
    if (!selected.length || busy || !info) return;
    setBusy(mode);
    setResult(null);
    try {
      const out = await onTransfer(info, selected, mode);
      const savedNames = out.saved.map(name).join(", ");
      const failedNames = out.failed.map((f) => name(f.scopeKey)).join(", ");
      const existing = out.existing || [];
      const existingNames = existing.map(name).join(", ");
      const newNames = out.saved.filter((id) => !existing.includes(id)).map(name).join(", ");
      if (out.failed.length && !out.saved.length) {
        setResult({ tone: "error", text: t("transfer.failedAll", { places: failedNames }) });
      } else if (out.failed.length) {
        setResult({
          tone: "warn",
          text: t(mode === "move" ? "transfer.partialMove" : "transfer.partialCopy", { saved: savedNames, failed: failedNames }),
        });
      } else if (mode === "move" && (out.verifyFailed || []).length) {
        setResult({ tone: "warn", text: t("transfer.verifyFailed", { places: (out.verifyFailed || []).map(name).join(", ") }) });
      } else if (mode === "move" && !out.removedFromPersonal) {
        setResult({ tone: "warn", text: t("transfer.movedButKept", { places: savedNames }) });
      } else if (mode === "move") {
        setResult({ tone: "ok", text: existing.length ? t("transfer.movedKeptExisting", { places: existingNames }) : t("transfer.moved", { places: savedNames }) });
        setOpen(false);
      } else if (!newNames) {
        setResult({ tone: "warn", text: t("transfer.alreadyThere", { places: existingNames }) });
      } else {
        setResult({ tone: "ok", text: t("transfer.copied", { places: newNames }) + (existing.length ? ` ${t("transfer.alreadyThere", { places: existingNames })}` : "") });
        // Panel kapanır ama düğme kalır: "Taşımayı tamamla" ya da diğer aileler için.
        setOpen(false);
      }
    } catch (e) {
      setResult({ tone: "error", text: e.message || t("common.genericError") });
    } finally {
      setBusy(null);
    }
  };

  const resultBox = result && (
    <div
      role="status"
      style={{
        marginTop: "10px",
        padding: "10px 12px",
        borderRadius: "8px",
        fontSize: "13px",
        background: result.tone === "ok" ? "#E4EDE3" : result.tone === "warn" ? "#F6EBCF" : "#F5E4E0",
        color: result.tone === "error" ? COLORS.danger : COLORS.ink,
      }}
    >
      {result.text}
    </div>
  );

  if (!available.length) {
    if (!inModal) return resultBox || null;
    // Pencere: yapılacak işlem kalmadı (ör. taşındı) — sonuç ve kapat.
    return (
      <div>
        {resultBox || <p style={{ fontSize: "13px", color: COLORS.inkSoft, margin: 0 }}>{t("transfer.nothingLeft")}</p>}
        <button
          type="button"
          onClick={onClose}
          style={{ marginTop: "12px", width: "100%", minHeight: "44px", borderRadius: "8px", fontSize: "14px", fontWeight: 700, background: COLORS.forest, color: "#F3EFE6", border: "none", cursor: "pointer" }}
        >
          {t("common.close")}
        </button>
      </div>
    );
  }

  if (!inModal && !open) {
    return (
      <>
        <button
          onClick={() => {
            setOpen(true);
            setResult(null);
          }}
          style={{ ...DETAIL_ACTION_BUTTON, background: "transparent", color: COLORS.forest, border: `1px solid ${COLORS.line}` }}
        >
          <Users size={16} />
          {t("transfer.open")}
        </button>
        {resultBox}
      </>
    );
  }

  const toggle = (id) => setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const selectedHasCopy = available.some((f) => f.hasCopy && selected.includes(f.id));
  // Seçilen ailelerin hepsinde kopya zaten varsa "Kopyala" yapacak bir şey yok.
  const copyPointless = selected.length > 0 && selected.every((id) => available.find((f) => f.id === id)?.hasCopy);
  const actions = [
    ...(canMove ? [{ mode: "move", label: copyPointless ? t("transfer.completeMove") : t("transfer.move"), primary: true }] : []),
    { mode: "copy", label: t("transfer.copy"), primary: !canMove },
  ];
  const heading = <span style={{ fontSize: "13px", fontWeight: 700, color: COLORS.forest }}>{t("transfer.heading")}</span>;
  return (
    <div style={inModal ? undefined : { marginTop: "8px", padding: "14px", borderRadius: "10px", border: `1px solid ${COLORS.line}`, background: COLORS.paper }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "8px" }}>
        {heading}
        {!inModal && (
          <button
            type="button"
            aria-label={t("common.close")}
            onClick={() => setOpen(false)}
            disabled={!!busy}
            style={{ background: "transparent", border: "none", color: COLORS.inkSoft, cursor: "pointer", padding: "4px" }}
          >
            <X size={16} />
          </button>
        )}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginBottom: "10px" }}>
        {available.map((f) => {
          const on = selected.includes(f.id);
          return (
            <button
              key={f.id}
              type="button"
              aria-pressed={on}
              onClick={() => toggle(f.id)}
              style={{
                display: "flex",
                alignItems: "center",
                gap: "6px",
                maxWidth: "100%",
                padding: "8px 14px",
                borderRadius: "9999px",
                fontSize: "13px",
                fontWeight: 600,
                border: `1px solid ${on ? COLORS.forest : COLORS.line}`,
                background: on ? COLORS.forest : "transparent",
                color: on ? "#F3EFE6" : COLORS.inkSoft,
                cursor: "pointer",
              }}
            >
              {on && <Check size={13} />}
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f.name}</span>
              {f.hasCopy && <span style={{ fontSize: "11px", fontWeight: 500, opacity: 0.85, flexShrink: 0 }}>· {t("transfer.hasCopy")}</span>}
            </button>
          );
        })}
      </div>
      <p style={{ fontSize: "12px", color: COLORS.inkSoft, margin: "0 0 12px", lineHeight: 1.45 }}>
        {canMove ? t("transfer.explain") : t("transfer.explainCopyOnly")}
        {selectedHasCopy && canMove && ` ${t("transfer.explainExisting")}`}
      </p>
      <div style={{ display: "flex", gap: "8px" }}>
        {actions.map(({ mode, label, primary }) => {
          const off = !selected.length || !!busy || (mode === "copy" && copyPointless);
          return (
            <button
              key={mode}
              type="button"
              onClick={() => run(mode)}
              disabled={off}
              style={{
                flex: 1,
                minHeight: "44px",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "6px",
                borderRadius: "8px",
                fontSize: "14px",
                fontWeight: 700,
                background: primary ? COLORS.forest : "transparent",
                color: primary ? "#F3EFE6" : COLORS.forest,
                border: `1px solid ${COLORS.forest}`,
                cursor: off ? "default" : "pointer",
                opacity: !selected.length || (busy && busy !== mode) || (mode === "copy" && copyPointless) ? 0.5 : 1,
              }}
            >
              {busy === mode && <Loader2 size={14} className="spin" />}
              {label}
            </button>
          );
        })}
      </div>
      {resultBox}
    </div>
  );
}

// Basılı tutma menüsünden açılan küçük pencere: liste ekranının üstünde, arkası bulanık.
// Tarif ekranına gidilmez; aile ve işlem burada seçilir.
function TransferModal({ title, info, familyNameById, onTransfer, onClose }) {
  const { t } = useLanguage();
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 90, display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }}>
      <div
        onClick={onClose}
        style={{ position: "absolute", inset: 0, background: "rgba(42,38,32,0.45)", backdropFilter: "blur(4px)", WebkitBackdropFilter: "blur(4px)" }}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("transfer.modalTitle")}
        style={{
          position: "relative",
          width: "100%",
          maxWidth: "380px",
          maxHeight: "calc(100vh - 32px)",
          overflowY: "auto",
          boxSizing: "border-box",
          background: COLORS.panel,
          borderRadius: "16px",
          boxShadow: "0 8px 40px rgba(0,0,0,0.3)",
          padding: "18px",
        }}
      >
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "8px", marginBottom: "10px" }}>
          <div style={{ minWidth: 0 }}>
            <h3 style={{ fontFamily: SERIF, fontSize: "17px", color: COLORS.ink, margin: 0 }}>{t("transfer.modalTitle")}</h3>
            {title && <div style={{ fontSize: "13px", color: COLORS.inkSoft, marginTop: "2px", overflowWrap: "anywhere" }}>{title}</div>}
          </div>
          <button
            onClick={onClose}
            aria-label={t("common.close")}
            style={{ background: "transparent", border: "none", cursor: "pointer", color: COLORS.inkSoft, padding: "4px", display: "flex", flexShrink: 0 }}
          >
            <X size={18} />
          </button>
        </div>
        <RecipeTransfer variant="modal" info={info} familyNameById={familyNameById} onTransfer={onTransfer} onClose={onClose} />
      </div>
    </div>
  );
}

// Ortak ad güncellemesinin kısmi sonucu (bkz. src/recipeTitles.js).
function RenameIssueBanner({ issue, placeName, onRetry, onDismiss }) {
  const { t } = useLanguage();
  const failedPlaces = [...new Set(issue.failed.map((f) => placeName(f.scopeKey)))].join(", ");
  const lockedPlaces = [...new Set(issue.locked.map(placeName))].join(", ");
  return (
    <div role="status" style={{ display: "flex", alignItems: "flex-start", gap: "10px", marginBottom: "12px", padding: "10px 12px", borderRadius: "10px", background: "#F6EBCF", color: COLORS.ink, fontSize: "13px" }}>
      <AlertCircle size={16} style={{ flexShrink: 0, marginTop: "1px", color: COLORS.mustardDark }} />
      <div style={{ flex: 1, minWidth: 0 }}>
        {failedPlaces && <div>{t("rename.partial", { places: failedPlaces })}</div>}
        {lockedPlaces && <div style={{ marginTop: failedPlaces ? "4px" : 0 }}>{t("rename.locked", { places: lockedPlaces })}</div>}
        {issue.failed.length > 0 && (
          <button
            type="button"
            onClick={onRetry}
            disabled={!!issue.retrying}
            style={{ marginTop: "8px", display: "inline-flex", alignItems: "center", gap: "6px", padding: "6px 12px", borderRadius: "8px", fontSize: "13px", fontWeight: 700, background: COLORS.forest, color: "#F3EFE6", border: "none", cursor: issue.retrying ? "default" : "pointer", opacity: issue.retrying ? 0.6 : 1 }}
          >
            {issue.retrying ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />}
            {t("rename.retry")}
          </button>
        )}
      </div>
      <button type="button" onClick={onDismiss} aria-label={t("common.close")} style={{ background: "transparent", border: "none", color: COLORS.inkSoft, cursor: "pointer", padding: "2px", display: "flex", flexShrink: 0 }}>
        <X size={14} />
      </button>
    </div>
  );
}

// Tarif ekranındaki ana işlem düğmeleri (Pişirmeye Başla, Tarifi Düzenle, Alışveriş
// Listesine Ekle, Aileye taşı veya kopyala) aynı genişlik ve yükseklikte; ikon ve yazı ortada.
const DETAIL_ACTION_BUTTON = {
  marginTop: "8px",
  width: "100%",
  height: "46px",
  boxSizing: "border-box",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  gap: "8px",
  padding: "0 16px",
  borderRadius: "8px",
  fontSize: "14px",
  fontWeight: 700,
  lineHeight: 1.2,
  cursor: "pointer",
};

function RecipeDetail({ recipe, familyNameById, onDelete, onRename, onToggleFavorite, onChangeCategory, onEdit, onAddToShopping, onSendNotification, onStartCooking, onShareQr, onRetryTranslation, transferInfo, onTransfer, copies = [], onSelectCopy }) {
  const { t, language, categoryLabel, difficultyLabel } = useLanguage();
  const { title, servings, category, prep_time_minutes, difficulty, ingredients = [], instructions = [], nutrition = {}, assumptions, servings_note, isFavorite, addedBy } = recipe;
  // Yalnızca güvenli http(s) link href olur (eski/başka üyenin kaydındaki
  // "javascript:" vb. hiç bağlantıya dönüşmez; buton gizlenir).
  const link = safeRecipeLink(recipe.link);
  const servingsEstimated = isEstimatedServings(recipe);
  // Kaynaktaki (ya da kullanıcının yazdığı) püf noktaları; modelin notları ayrı (assumptions).
  const tips = tipsOf(recipe);
  const [editing, setEditing] = useState(false);
  // Ad düzenleme asıl (kayıtlı) başlık üzerinde; çeviri gösteriliyorsa bile kayda çeviri yazılmaz.
  const originalTitle = recipe._origTitle ?? title;
  const [draft, setDraft] = useState(originalTitle || "");
  const [notifyState, setNotifyState] = useState("idle"); // "idle" | "sending" | "done" | "empty" | "error"
  const [notifyMessage, setNotifyMessage] = useState("");

  const isFamilyRecipe = isFamilyRecipeScope(recipe);

  const handleNotifyClick = async () => {
    if (notifyState === "sending") return;
    setNotifyState("sending");
    try {
      const result = await onSendNotification();
      setNotifyMessage(notifyResultMessage(result, t));
      setNotifyState(result && result.sent > 0 ? "done" : "empty");
      setTimeout(() => setNotifyState("idle"), 3500);
    } catch (e) {
      setNotifyMessage(e.message || t("errors.notifyFailed"));
      setNotifyState("error");
      setTimeout(() => setNotifyState("idle"), 3500);
    }
  };

  useEffect(() => {
    setDraft(originalTitle || "");
    setEditing(false);
  }, [originalTitle]);

  const commit = () => {
    if (draft.trim() && draft.trim() !== originalTitle) onRename(draft.trim());
    setEditing(false);
  };

  const { labelOf: categoryLabelOf, describe: describeCategory } = React.useContext(CategoriesContext);
  // Sabit ya da özel; yalnızca kategorisi hiç olmayan (eski) tarif uyarı gösterir.
  const hasValidCategory = typeof category === "string" && category.trim() !== "";
  const scopeLabel = scopeLabels(recipe, familyNameById, t).join(" + ");

  // Tarif Detay kayıtlı tarifi gösterir; porsiyon seçimi ve ölçekleme Pişirme modunda.
  const baseServings = baseServingsOf(recipe);

  const metaParts = [
    servings ? servingsLabel(t, recipe) : null,
    hasValidCategory ? categoryLabelOf(describeCategory(recipe)) : null,
    prep_time_minutes ? t("detail.prepTime", { n: prep_time_minutes }) : null,
    difficulty ? difficultyLabel(difficulty) : null,
    addedBy ? t("detail.addedBy", { name: addedBy }) : null,
    scopeLabel,
  ].filter(Boolean);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
      {copies.length > 1 && <CopySwitcher copies={copies} activeId={recipe.id} onSelect={onSelectCopy} />}
      <TranslationStatus status={recipe._translation} onRetry={onRetryTranslation} />
      <div style={{ borderRadius: "14px", border: `1px solid ${COLORS.line}`, background: COLORS.panel, padding: "24px", boxShadow: CARD_SHADOW }}>
        <div className="detail-title-row" style={{ display: "flex", flexDirection: "column", alignItems: "stretch", justifyContent: "flex-start", gap: "12px" }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div
              style={{
                fontFamily: SERIF,
                fontStyle: "italic",
                fontSize: "13px",
                letterSpacing: "0.01em",
                color: COLORS.mustardDark,
                marginBottom: "6px",
                display: "flex",
                alignItems: "center",
                gap: "6px",
                flexWrap: "wrap",
              }}
            >
              {metaParts.length > 0 ? metaParts.join(" · ") : t("detail.fallbackTitle")}
            </div>
            {editing ? (
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <input
                  autoFocus
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commit();
                    if (e.key === "Escape") {
                      setDraft(originalTitle || "");
                      setEditing(false);
                    }
                  }}
                  style={{
                    fontFamily: SERIF,
                    fontSize: "26px",
                    color: COLORS.ink,
                    border: "none",
                    borderBottom: `2px solid ${COLORS.mustard}`,
                    background: "transparent",
                    outline: "none",
                    flex: 1,
                    minWidth: 0,
                    padding: "0 0 2px",
                  }}
                />
                <button
                  onClick={commit}
                  aria-label={t("detail.saveName")}
                  style={{ padding: "6px", borderRadius: "8px", background: COLORS.forest, border: "none", color: "#F3EFE6", cursor: "pointer", flexShrink: 0 }}
                >
                  <Check size={16} />
                </button>
              </div>
            ) : (
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <h2 style={{ fontFamily: SERIF, fontSize: "26px", color: COLORS.ink, margin: 0, lineHeight: 1.2 }}>
                  {title || t("common.untitledRecipe")}
                </h2>
                <button
                  onClick={() => setEditing(true)}
                  aria-label={t("detail.editName")}
                  style={{ padding: "6px", borderRadius: "8px", background: "transparent", border: "none", color: COLORS.inkSoft, cursor: "pointer", flexShrink: 0 }}
                >
                  <Pencil size={15} />
                </button>
              </div>
            )}
          </div>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: "4px", flexShrink: 0 }}>
            {isFamilyRecipe && (
              <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                {notifyState !== "idle" && notifyState !== "sending" && (
                  <span
                    style={{
                      fontSize: "11px",
                      fontWeight: 600,
                      color: notifyState === "done" ? COLORS.forest : notifyState === "empty" ? COLORS.mustardDark : COLORS.danger,
                      maxWidth: "150px",
                    }}
                  >
                    {notifyMessage}
                  </span>
                )}
                <button
                  onClick={handleNotifyClick}
                  disabled={notifyState === "sending"}
                  aria-label={t("detail.notifyButton")}
                  title={t("detail.notifyTitle")}
                  style={{
                    padding: "8px",
                    borderRadius: "8px",
                    background: "transparent",
                    border: "none",
                    color: notifyState === "error" ? COLORS.danger : notifyState === "empty" ? COLORS.mustardDark : notifyState === "done" ? COLORS.forest : COLORS.mustardDark,
                    cursor: notifyState === "sending" ? "default" : "pointer",
                    opacity: notifyState === "sending" ? 0.5 : 1,
                    flexShrink: 0,
                  }}
                >
                  {notifyState === "sending" ? (
                    <Loader2 size={18} className="spin" />
                  ) : notifyState === "done" ? (
                    <Check size={18} />
                  ) : (
                    <Bell size={18} />
                  )}
                </button>
              </div>
            )}
            <button
              onClick={onToggleFavorite}
              aria-label={t("sidebar.favorite")}
              style={{ padding: "8px", borderRadius: "8px", background: "transparent", border: "none", color: COLORS.mustard, cursor: "pointer" }}
            >
              <Star size={18} fill={isFavorite ? COLORS.mustard : "none"} />
            </button>
            <button
              onClick={onDelete}
              aria-label={t("sidebar.deleteRecipe")}
              style={{ padding: "8px", borderRadius: "8px", background: "transparent", border: "none", color: COLORS.danger, cursor: "pointer" }}
            >
              <Trash2 size={17} />
            </button>
          </div>
        </div>

        {!hasValidCategory && (
          <div style={{ marginTop: "16px", padding: "12px", borderRadius: "8px", background: "#F5E4E0" }}>
            <div style={{ fontSize: "13px", color: COLORS.danger, marginBottom: "8px" }}>
              {t("detail.noCategoryWarning")}
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
              <CategoryChips compact onChange={onChangeCategory} scopes={recipe._scopes} />
            </div>
          </div>
        )}


        <button onClick={onStartCooking} style={{ ...DETAIL_ACTION_BUTTON, marginTop: "12px", background: COLORS.mustard, color: COLORS.forestDark, border: "none" }}>
          <ChefHat size={16} />
          {t("detail.startCooking")}
        </button>

        <button onClick={onEdit} style={{ ...DETAIL_ACTION_BUTTON, background: "transparent", color: COLORS.forest, border: `1px solid ${COLORS.forest}` }}>
          <Pencil size={16} />
          {t("detail.editRecipe")}
        </button>

        <button onClick={onAddToShopping} style={{ ...DETAIL_ACTION_BUTTON, background: COLORS.forest, color: "#F3EFE6", border: "none" }}>
          <ShoppingCart size={16} />
          {t("detail.addToShopping")}
        </button>

        {onShareQr && (
          <button onClick={onShareQr} style={{ ...DETAIL_ACTION_BUTTON, background: "transparent", color: COLORS.forest, border: `1px solid ${COLORS.forest}` }}>
            <QrCode size={16} />
            {t("share.qrButton")}
          </button>
        )}

        {/* Grup kimliğiyle: taşıma sonrası aile kopyasına geçilince sonuç mesajı kaybolmaz. */}
        <RecipeTransfer key={groupIdOf(recipe, PERSONAL)} info={transferInfo} familyNameById={familyNameById} onTransfer={onTransfer} />
      </div>

      <div className="md-detail-row" style={{ display: "flex", flexDirection: "column", gap: "20px", alignItems: "flex-start" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: "20px", flex: 1, width: "100%", minWidth: 0 }}>
          <ExpandableSection title={t("detail.ingredients")} badge={`${ingredients.length}`}>
            {ingredients.length === 0 ? (
              <p style={{ fontSize: "14px", color: COLORS.inkSoft, margin: 0 }}>{t("detail.noIngredients")}</p>
            ) : (
              <IngredientList ingredients={ingredients} language={language} recipe={recipe} />
            )}
          </ExpandableSection>

          <ExpandableSection title={t("detail.instructions")} badge={instructions.length ? t("detail.stepsCount", { n: instructions.length }) : null}>
            {instructions.length === 0 ? (
              <p style={{ fontSize: "14px", color: COLORS.inkSoft, margin: 0 }}>
                {t("detail.noInstructions")}
              </p>
            ) : (
              <ol style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "12px" }}>
                {instructions.map((step, i) => (
                  <li key={i} style={{ display: "flex", gap: "12px", fontSize: "14px" }}>
                    <span
                      style={{
                        flexShrink: 0,
                        width: "24px",
                        height: "24px",
                        borderRadius: "9999px",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontSize: "12px",
                        fontWeight: 600,
                        background: COLORS.forest,
                        color: "#F3EFE6",
                      }}
                    >
                      {i + 1}
                    </span>
                    <span style={{ paddingTop: "2px", color: COLORS.ink }}>{step}</span>
                  </li>
                ))}
              </ol>
            )}
          </ExpandableSection>

          {tips.length > 0 && (
            <ExpandableSection title={t("detail.tips")} badge={`${tips.length}`} defaultOpen>
              <TipList tips={tips} />
            </ExpandableSection>
          )}

          {link && (
            <a
              href={link}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "8px",
                padding: "12px 16px",
                borderRadius: "8px",
                fontSize: "14px",
                fontWeight: 600,
                background: COLORS.forest,
                color: "#F3EFE6",
                textDecoration: "none",
              }}
            >
              <ExternalLink size={16} />
              {t("detail.watchVideo")}
            </a>
          )}
        </div>

        <div className="md-nutrition" style={{ width: "100%" }}>
          <NutritionLabel nutrition={nutrition} servings={baseServings} estimated={servingsEstimated} unit={servingsUnitOf(recipe)} />
        </div>
      </div>

      {assumptions && (
        <div
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: "8px",
            fontSize: "13px",
            padding: "10px 12px",
            borderRadius: "8px",
            background: "#EFE9D8",
            color: COLORS.inkSoft,
          }}
        >
          <AlertCircle size={14} style={{ marginTop: "2px", flexShrink: 0 }} />
          <span>{assumptions}</span>
        </div>
      )}

      {servings_note && (
        <div
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: "8px",
            fontSize: "13px",
            padding: "10px 12px",
            borderRadius: "8px",
            background: "#EFE9D8",
            color: COLORS.inkSoft,
          }}
        >
          <AlertCircle size={14} style={{ marginTop: "2px", flexShrink: 0 }} />
          <span>{servings_note}</span>
        </div>
      )}
    </div>
  );
}

function normalizeIngredientName(name) {
  return (name || "").toLocaleLowerCase("tr").trim().replace(/\s+/g, " ");
}

function parseAmount(amount) {
  // Ölçeklenmiş miktarlar ½, 1½ gibi kesir içerebilir ("1½ diş") — toplanabilsin diye sayıya çevir.
  const g = /^(\d*)\s*([½¼¾⅓⅔⅛])\s*(.*)$/u.exec((amount || "").trim());
  if (g) return { num: Number(g[1] || 0) + FRACTION_GLYPHS[g[2]], unit: g[3].trim().toLocaleLowerCase("tr") };
  const m = /^([\d.,]+)\s*(.*)$/.exec((amount || "").trim());
  if (!m) return null;
  const num = parseFloat(m[1].replace(",", "."));
  if (Number.isNaN(num)) return null;
  return { num, unit: m[2].trim().toLocaleLowerCase("tr") };
}

// Aynı malzeme farklı tariflerde geçiyorsa (aynı ada normalize edilince) tek satırda
// birleştiriyor: aynı birimdeki miktarları toplar, farklı/okunaksız miktarları "+" ile yan yana yazar.
// Birleştirme anahtarı malzemenin ASIL (kayıtlı) adıdır — gösterim dili değil; böylece
// "sarımsak" ile çevirisi "garlic" ayrı satır olmaz. Ad ve miktar gösterim dilinde yazılır.
function mergeIngredients(chosenRecipes, servingsMap = {}, lang = "tr") {
  const map = new Map();
  chosenRecipes.forEach((r) => {
    const base = baseServingsOf(r);
    const factor = base && servingsMap[r.id] ? servingsMap[r.id] / base : 1;
    (r.ingredients || []).forEach((ing) => {
      // Tarifte hazırlanan karışıma yapılan atıf ("Baharat karışımı — 2 yemek kaşığı") satın
      // alınacak bir malzeme değil; içeriği zaten kendi bölümünde listeleniyor.
      if (ing._ref) return;
      const key = normalizeIngredientName(ing._canon ? ing._canon.name : ing.name);
      if (!key) return;
      if (!map.has(key)) map.set(key, { name: ing.name, parts: [], rounded: [] });
      const entry = map.get(key);
      const shown = displayIngredient(ing, factor, lang);
      // approx: toplamın başına "Yaklaşık" gelsin mi (tahmini ya da kaynağın kendi "yaklaşık"ı).
      entry.parts.push({ canon: shown.canonText, from: shown.from, display: shown.text, approx: !!shown.estimated || !!shown.approx });
      if (shown.rounded) entry.rounded.push({ exact: shown.exactText, shown: shown.text });
    });
  });
  return Array.from(map.entries()).map(([key, { name, parts, rounded }]) => {
    const byUnit = new Map();
    const others = [];
    // Toplama asıl dildeki miktarlarla yapılır ("2 diş" + "1 diş"), sonuç gösterim diline çevrilir;
    // böylece "2 cloves" ile "1 clove" ayrı birim sanılmaz.
    parts.forEach((p) => {
      const parsed = parseAmount(p.canon);
      if (parsed) {
        const k = `${p.from}|${parsed.unit}`;
        const g = byUnit.get(k) || { from: p.from, unit: parsed.unit, sum: 0, displays: [], approx: false };
        g.sum += parsed.num;
        g.displays.push(p.display);
        if (p.approx) g.approx = true;
        byUnit.set(k, g);
      } else if ((p.display || "").trim()) {
        others.push(p.display.trim());
      }
    });
    const amountParts = [
      ...Array.from(byUnit.values()).map((g) => {
        if (g.displays.length === 1) return g.displays[0].trim();
        const canonText = `${Number.isInteger(g.sum) ? g.sum : g.sum.toFixed(1)}${g.unit ? " " + g.unit : ""}`;
        const total = localizeAmount(canonText, g.from, lang) ?? canonText;
        // Toplama tahmini ya da yaklaşık bir miktar girdiyse toplam da yaklaşıktır.
        return g.approx ? approxText(total, lang) : total;
      }),
      ...others,
    ];
    return { key, name, amount: amountParts.join(" + "), rounded };
  });
}

function ContextTabs({ context, setContext, isPlus, families }) {
  const { t } = useLanguage();
  const contexts = [{ key: PERSONAL, label: t("common.personal") }, ...(isPlus ? families.map((f) => ({ key: f.id, label: f.name })) : [])];
  if (contexts.length <= 1) return null;
  return (
    <div style={{ display: "flex", gap: "6px", marginBottom: "16px", flexWrap: "wrap" }}>
      {contexts.map((c) => {
        const selected = context === c.key;
        return (
          <button
            key={c.key}
            onClick={() => setContext(c.key)}
            style={{
              padding: "6px 14px",
              borderRadius: "9999px",
              fontSize: "12px",
              fontWeight: 700,
              border: `1px solid ${selected ? COLORS.forest : COLORS.line}`,
              background: selected ? COLORS.forest : "transparent",
              color: selected ? "#F3EFE6" : COLORS.inkSoft,
              cursor: "pointer",
            }}
          >
            {c.label}
          </button>
        );
      })}
    </div>
  );
}

function ShoppingList({ recipes, onNeedTranslation, isPlus, families, initialContext }) {
  const { t, language } = useLanguage();
  const [context, setContext] = useState(initialContext || PERSONAL);

  // Seçili aile artık erişilebilir değilse (çıkarıldın / kilitlendi) kişisel
  // listeye dönülür; erişilemeyen listede kalınmaz.
  useEffect(() => {
    if (context !== PERSONAL && !(isPlus && families.some((f) => f.id === context))) setContext(PERSONAL);
  }, [context, isPlus, families]);
  // Liste sunucudaki sürümlü kovadan okunur: yüklenemezse boş liste
  // gösterilmez/yazılmaz, "tekrar dene" çıkar. Değişiklikler niyet olarak
  // gönderilir (aynı listeyi düzenleyen aile üyesinin seçimi ezilmez).
  const listSnap = useBucket("shopping-list", context);
  const loaded = isSettled(listSnap);
  const loadFailed = listSnap?.status === BUCKET_STATUS.ERROR;
  const listData = listSnap?.data || {};
  const selected = listData.selected || [];
  const checked = listData.checked || {};
  const servingsMap = listData.servings || {}; // { recipeId: seçilen porsiyon } — sadece liste kaydında
  const [listError, setListError] = useState("");

  const persist = useCallback(
    (updater) => {
      setListError("");
      dataStore.mutate("shopping-list", context, updater).catch((e) => setListError(saveErrorMessage(e, t)));
    },
    [context, t]
  );

  // Bir tarif birden fazla yere (kişisel + aile) kaydedilmiş olabilir — hangi
  // context'te olursak olalım, o context'e ait olan tariflerin hepsi seçilebilir.
  const contextRecipes = recipes.filter((r) => (r._scopes || [r._scope]).includes(context));

  // Yön (ekle/çıkar, işaretle/kaldır) kullanıcının gördüğü duruma göre
  // sabitlenir; güncel listeye yeniden uygulanırken ters çevrilmez.
  const toggleSelect = (id) => {
    const isRemoving = selected.includes(id);
    persist((data) => {
      const current = data.selected || [];
      if (isRemoving) {
        if (!current.includes(id)) return undefined;
        const { [id]: _dropped, ...restServings } = data.servings || {};
        return { ...data, selected: current.filter((x) => x !== id), servings: restServings };
      }
      if (current.includes(id)) return undefined;
      return { ...data, selected: [...current, id] };
    });
  };

  const toggleChecked = (key) => {
    const nextValue = !checked[key];
    persist((data) => ({ ...data, checked: { ...(data.checked || {}), [key]: nextValue } }));
  };

  const clearChecked = () => persist((data) => (Object.keys(data.checked || {}).length ? { ...data, checked: {} } : undefined));

  const chosenRecipes = contextRecipes.filter((r) => selected.includes(r.id));
  const mergedIngredients = mergeIngredients(chosenRecipes, servingsMap, language);
  // Listedeki tariflerin çevirisi gerekiyorsa iste (önbellekteyse Claude'a gitmez).
  const chosenKey = chosenRecipes.map((r) => r.id).join(",");
  useEffect(() => {
    if (onNeedTranslation) chosenRecipes.forEach((r) => onNeedTranslation(r._source || r));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosenKey, language]);
  const checkedCount = mergedIngredients.filter((i) => checked[i.key]).length;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
      <div style={{ borderRadius: "14px", border: `1px solid ${COLORS.line}`, background: COLORS.panel, padding: "24px", boxShadow: CARD_SHADOW }}>
        <h2 style={{ fontFamily: SERIF, fontSize: "20px", color: COLORS.ink, margin: "0 0 4px", display: "flex", alignItems: "center", gap: "8px" }}>
          <ShoppingCart size={19} color={COLORS.forest} />
          {t("shopping.title")}
        </h2>
        <p style={{ fontSize: "14px", color: COLORS.inkSoft, margin: "0 0 16px" }}>
          {t("shopping.intro")}
        </p>

        <ContextTabs context={context} setContext={setContext} isPlus={isPlus} families={families} />

        {listError && <InlineError message={listError} />}
        {!loaded ? (
          <p style={{ fontSize: "14px", color: COLORS.inkSoft, margin: 0 }}>{t("common.loading")}</p>
        ) : loadFailed ? (
          <LoadFailedNotice message={t("load.shoppingFailed")} onRetry={() => dataStore.refresh("shopping-list", context)} />
        ) : contextRecipes.length === 0 ? (
          <p style={{ fontSize: "14px", color: COLORS.inkSoft, margin: 0 }}>{t("shopping.emptyContext")}</p>
        ) : (
          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
            {contextRecipes.map((r) => {
              const isSel = selected.includes(r.id);
              return (
                <button
                  key={r.id}
                  onClick={() => toggleSelect(r.id)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "6px",
                    padding: "8px 14px",
                    borderRadius: "9999px",
                    fontSize: "13px",
                    fontWeight: 600,
                    border: `1px solid ${isSel ? COLORS.forest : COLORS.line}`,
                    background: isSel ? COLORS.forest : "transparent",
                    color: isSel ? "#F3EFE6" : COLORS.inkSoft,
                    cursor: "pointer",
                  }}
                >
                  {isSel && <Check size={13} />}
                  {r.title || t("common.untitledRecipe")}
                  {isSel && servingsMap[r.id] ? ` · ${formatServings(t, servingsMap[r.id], servingsUnitOf(r))}` : ""}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {chosenRecipes.length > 0 && (
        <div style={{ borderRadius: "14px", border: `1px solid ${COLORS.line}`, background: COLORS.panel, padding: "24px", boxShadow: CARD_SHADOW }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "16px" }}>
            <h3 style={{ fontFamily: SERIF, fontSize: "17px", color: COLORS.ink, margin: 0 }}>
              {t("shopping.ingredientsTitle")}{" "}
              <span style={{ fontFamily: BODY, fontSize: "13px", fontWeight: 400, color: COLORS.inkSoft }}>
                {t("shopping.pickedCount", { checked: checkedCount, total: mergedIngredients.length })}
              </span>
            </h3>
            <button
              onClick={clearChecked}
              style={{ fontSize: "12px", color: COLORS.inkSoft, background: "transparent", border: "none", cursor: "pointer", textDecoration: "underline" }}
            >
              {t("shopping.clearChecks")}
            </button>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
            {mergedIngredients.map((ing) => {
              const isChecked = !!checked[ing.key];
              return (
                <label key={ing.key} style={{ display: "flex", alignItems: "center", gap: "10px", cursor: "pointer", padding: "4px 0" }}>
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onChange={() => toggleChecked(ing.key)}
                    style={{ width: "16px", height: "16px", accentColor: COLORS.forest, flexShrink: 0 }}
                  />
                  <span
                    style={{
                      flex: 1,
                      fontSize: "14px",
                      color: isChecked ? COLORS.inkSoft : COLORS.ink,
                      textDecoration: isChecked ? "line-through" : "none",
                    }}
                  >
                    {ing.name}
                  </span>
                  <span style={{ fontSize: "13px", color: COLORS.inkSoft, flexShrink: 0 }}>
                    {ing.amount}
                    {ing.rounded.length > 0 && <RoundedBadge name={ing.name} pairs={ing.rounded} />}
                  </span>
                </label>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
// --- Pratik miktar yuvarlaması: "(yuvarlandı) ⓘ" rozeti + açıklama kartı ----------------
// scaleIngredient (servings.js) bir satırı tam adede yuvarladığında `rounded`/`exactText`
// döndürür; Tarif Detay, Pişirme modu ve Alışveriş Listesi aynı bileşeni kullanır.
// Açık kart Android geri tuşuyla önce kendisi kapansın diye kapatma fonksiyonu burada tutulur.
const ROUNDING_SHEET_EXIT_MS = 180;
const openRoundingSheet = { close: null };

// pairs: [{ exact: "1½ adet", shown: "2 adet" }] — alışveriş listesinde birden fazla tariften gelebilir.
function RoundedBadge({ name, pairs }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const openSheet = (e) => {
    // Satır bir <button> (Pişirme modu) ya da <label> (Alışveriş Listesi) olabilir:
    // tıklama satırın işaretleme davranışını tetiklemesin.
    e.preventDefault();
    e.stopPropagation();
    setOpen(true);
  };
  return (
    <>
      <span style={{ display: "inline-flex", alignItems: "center", gap: "3px", marginLeft: "6px", fontSize: "11px", color: COLORS.inkSoft, whiteSpace: "nowrap" }}>
        ({t("rounding.label")})
        <span
          role="button"
          tabIndex={0}
          aria-label={t("rounding.infoAria")}
          onClick={openSheet}
          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && openSheet(e)}
          style={{ display: "inline-flex", padding: "2px", margin: "-2px", cursor: "pointer", color: COLORS.mustardDark }}
        >
          <Info size={14} />
        </span>
      </span>
      {/* body'ye portal: satırın atalarındaki transform (ekran animasyonu) ve overflow:hidden
          (ExpandableSection) position:fixed'i bozup kartı kırpmasın. */}
      {open && createPortal(<RoundingInfoSheet name={name} pairs={pairs} onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

function RoundingInfoSheet({ name, pairs, onClose }) {
  const { t } = useLanguage();
  const [closing, setClosing] = useState(false);
  const close = useCallback(() => {
    setClosing(true);
    setTimeout(onClose, ROUNDING_SHEET_EXIT_MS);
  }, [onClose]);
  useEffect(() => {
    openRoundingSheet.close = close;
    return () => {
      if (openRoundingSheet.close === close) openRoundingSheet.close = null;
    };
  }, [close]);
  // Portal olsa da React olayları bileşen ağacında satıra (button/label) kadar kabarır: geçmesin.
  const stop = (e) => {
    e.preventDefault();
    e.stopPropagation();
  };
  const row = (label, value, strong) => (
    <div style={{ display: "flex", justifyContent: "space-between", gap: "12px", fontSize: "14px", padding: "6px 0" }}>
      <span style={{ color: COLORS.inkSoft }}>{label}</span>
      <span style={{ color: COLORS.ink, fontWeight: strong ? 700 : 500, whiteSpace: "nowrap" }}>{value}</span>
    </div>
  );
  return (
    <div
      onClick={stop}
      className={`rounding-sheet-root${closing ? " is-closing" : ""}`}
      style={{ position: "fixed", inset: 0, zIndex: 90, display: "flex", alignItems: "flex-end", justifyContent: "center", cursor: "default", textAlign: "left", whiteSpace: "normal" }}
    >
      <style>{`
        @keyframes roundingFadeIn { from { opacity: 0; } to { opacity: 1; } }
        @keyframes roundingFadeOut { from { opacity: 1; } to { opacity: 0; } }
        @keyframes roundingSheetIn { from { opacity: 0; transform: translateY(28px); } to { opacity: 1; transform: translateY(0); } }
        @keyframes roundingSheetOut { from { opacity: 1; transform: translateY(0); } to { opacity: 0; transform: translateY(28px); } }
        .rounding-sheet-backdrop { animation: roundingFadeIn 200ms ease-out both; }
        .rounding-sheet-card { animation: roundingSheetIn 220ms ease-out both; }
        .rounding-sheet-root.is-closing .rounding-sheet-backdrop { animation: roundingFadeOut ${ROUNDING_SHEET_EXIT_MS}ms ease-in both; }
        .rounding-sheet-root.is-closing .rounding-sheet-card { animation: roundingSheetOut ${ROUNDING_SHEET_EXIT_MS}ms ease-in both; }
        @media (min-width: 768px) {
          .rounding-sheet-root { align-items: center !important; padding: 16px; }
          .rounding-sheet-card { border-radius: 16px !important; }
        }
        @media (prefers-reduced-motion: reduce) {
          .rounding-sheet-backdrop, .rounding-sheet-card { animation: none !important; }
        }
      `}</style>
      <div
        className="rounding-sheet-backdrop"
        onClick={close}
        style={{ position: "absolute", inset: 0, background: "rgba(42,38,32,0.45)", backdropFilter: "blur(4px)", WebkitBackdropFilter: "blur(4px)" }}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="rounding-sheet-title"
        className="rounding-sheet-card"
        style={{
          position: "relative",
          width: "100%",
          maxWidth: "420px",
          background: COLORS.panel,
          borderRadius: "20px 20px 0 0",
          boxShadow: "0 -8px 40px rgba(0,0,0,0.25)",
          padding: "20px 20px max(20px, env(safe-area-inset-bottom))",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", marginBottom: "10px" }}>
          <h3 id="rounding-sheet-title" style={{ fontFamily: SERIF, fontSize: "17px", color: COLORS.ink, margin: 0 }}>
            {t("rounding.title")}
          </h3>
          <button
            onClick={close}
            aria-label={t("common.close")}
            style={{ background: "transparent", border: "none", cursor: "pointer", color: COLORS.inkSoft, padding: "4px", display: "flex" }}
          >
            <X size={18} />
          </button>
        </div>
        <p style={{ fontSize: "14px", color: COLORS.ink, margin: "0 0 12px", lineHeight: 1.5, fontWeight: 400 }}>
          {t("rounding.intro")} {t("rounding.body")}
        </p>
        <div style={{ borderRadius: "10px", background: COLORS.paper, border: `1px solid ${COLORS.line}`, padding: "8px 12px" }}>
          <div style={{ fontSize: "13px", fontWeight: 700, color: COLORS.ink, padding: "2px 0 4px" }}>{name}</div>
          {pairs.map((p, i) => (
            <div key={i} style={i > 0 ? { borderTop: `1px solid ${COLORS.line}`, marginTop: "4px" } : undefined}>
              {row(t("rounding.exact"), p.exact, false)}
              {row(t("rounding.shown"), p.shown, true)}
            </div>
          ))}
        </div>
        <p style={{ fontSize: "12px", color: COLORS.inkSoft, margin: "12px 0 0", fontWeight: 400 }}>{t("rounding.nutritionNote")}</p>
      </div>
    </div>
  );
}

// Yazılan satır kadar büyüyen metin alanı (elle boyutlandırma tutamacı yok).
// Yükseklik her değişimde içeriğe göre ayarlanır; mobil klavyede imleç görünür kalsın
// diye odaklanınca alan görünür alana kaydırılır.
function AutoGrowTextarea({ value, onChange, placeholder, style, minRows = 1 }) {
  const ref = useRef(null);
  const resize = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  }, []);
  React.useLayoutEffect(resize, [value, resize]);
  useEffect(() => {
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [resize]);
  return (
    <textarea
      ref={ref}
      value={value}
      rows={minRows}
      onChange={onChange}
      onFocus={() => setTimeout(() => ref.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" }), 300)}
      placeholder={placeholder}
      style={{ ...style, resize: "none", overflow: "hidden", lineHeight: 1.45, minHeight: "44px" }}
    />
  );
}

function TipList({ tips }) {
  return (
    <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "10px" }}>
      {tips.map((tip, i) => (
        <li key={i} style={{ display: "flex", gap: "10px", fontSize: "14px", color: COLORS.ink }}>
          <Lightbulb size={16} color={COLORS.mustardDark} style={{ flexShrink: 0, marginTop: "2px" }} />
          <span>{tip}</span>
        </li>
      ))}
    </ul>
  );
}

function ExpandableSection({ title, badge, defaultOpen = false, children }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div style={{ borderRadius: "14px", border: `1px solid ${COLORS.line}`, background: COLORS.panel, overflow: "hidden", boxShadow: CARD_SHADOW }}>
      <button
        onClick={() => setOpen((o) => !o)}
        style={{
          width: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "16px 20px",
          background: "transparent",
          border: "none",
          cursor: "pointer",
          textAlign: "left",
        }}
        aria-expanded={open}
      >
        <span style={{ display: "flex", alignItems: "baseline", gap: "8px" }}>
          <span style={{ fontSize: "13px", fontWeight: 700, letterSpacing: "0.02em", color: COLORS.ink }}>{title}</span>
          {badge && (
            <span style={{ fontSize: "11px", color: COLORS.inkSoft }}>{badge}</span>
          )}
        </span>
        <ChevronDown
          size={17}
          style={{
            color: COLORS.inkSoft,
            transform: open ? "rotate(180deg)" : "rotate(0deg)",
            transition: "transform 250ms ease",
            flexShrink: 0,
          }}
        />
      </button>
      <div style={{ display: "grid", gridTemplateRows: open ? "1fr" : "0fr", transition: "grid-template-rows 280ms ease" }}>
        <div style={{ overflow: "hidden" }}>
          <div style={{ padding: "0 20px 20px", borderTop: `1px solid ${COLORS.line}`, marginTop: "0" }}>
            <div style={{ paddingTop: "16px" }}>{children}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

// Adım adım pişirme modu: "detail" ekranındaki "Pişirmeye Başla" ile açılıyor.
// Ekranın kendisi FULLSCREEN_VIEWS'in bir parçası (giriş/çıkış animasyonu,
// sidebar gizleme, geri butonu App'teki ortak closeActiveScreen()'den geliyor
// — burada tekrar yazılmadı). Buradaki "stage" (malzemeler → adım N → tamamlandı)
// tamamen bu component'e özel, yerel bir state; App'in `view`'ıyla ilgisi yok.
function CookMode({ recipe, onFinish }) {
  const { t, language } = useLanguage();
  const ingredients = recipe.ingredients || [];
  // Porsiyon bu oturumun ilk adımında seçilir ve yalnızca bu bileşenin state'inde yaşar
  // (Redis/tarif/localStorage'a yazılmaz); Pişirme modu her açılışta yeniden mount
  // olduğu için tekrar kayıtlı porsiyonla başlar. Sadece malzeme miktarları ölçeklenir;
  // yapılış adımları (süre/sıcaklık dahil) aynen kalır. Kayıtlı porsiyon bilinmiyorsa
  // oran kurulamaz: seçici gösterilmez, miktarlar tarifteki gibi kalır.
  const baseServings = baseServingsOf(recipe);
  const servingsUnit = servingsUnitOf(recipe);
  const [selectedServings, setSelectedServings] = useState(baseServings);
  const factor = baseServings && selectedServings ? selectedServings / baseServings : 1;
  const decimal = language === "tr" ? "," : ".";
  const steps = useMemo(() => (recipe.instructions || []).filter((s) => typeof s === "string" && s.trim()), [recipe.instructions]);
  const [stage, setStage] = useState("servings"); // "servings" | "ingredients" | 0..steps.length-1 | "done"
  // "Hazırlandı" işaretleri: sadece bu pişirme oturumunun React state'i (index bazlı; oturum
  // boyunca tarif değişmediği için sıra sabit). Hiçbir yere yazılmaz; CookMode kapanıp
  // yeniden açılınca (yeni oturum) boş başlar.
  const [checkedIngredients, setCheckedIngredients] = useState(() => new Set());
  // İşaretler hangi porsiyonun miktarlarına göre yapıldı: porsiyon değiştirilip "Devam Et"
  // denirse (200 g işaretliyken 400 g olması yanıltıcı olur) işaretler sıfırlanır.
  const checkedForServingsRef = useRef(selectedServings);
  const toggleIngredient = (i) =>
    setCheckedIngredients((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });

  const stepIndex = typeof stage === "number" ? stage : null;
  const totalSteps = steps.length;
  const isLastStep = stepIndex !== null && stepIndex === totalSteps - 1;

  const goNext = () => {
    if (stage === "servings") {
      if (checkedForServingsRef.current !== selectedServings) {
        checkedForServingsRef.current = selectedServings;
        setCheckedIngredients(new Set());
      }
      setStage("ingredients");
    } else if (stage === "ingredients") {
      setStage(totalSteps > 0 ? 0 : "done");
    } else if (stepIndex !== null) {
      setStage(isLastStep ? "done" : stepIndex + 1);
    }
  };
  const goPrev = () => {
    if (stage === "ingredients") {
      setStage("servings");
    } else if (stepIndex !== null) {
      setStage(stepIndex === 0 ? "ingredients" : stepIndex - 1);
    }
  };
  const changeServings = (n) => {
    if (!baseServings) return;
    setSelectedServings(Math.min(maxServingsFor(baseServings), Math.max(Math.min(MIN_SERVINGS, baseServings), n)));
  };
  const scaledIngredients = ingredients.map((ing) => displayIngredient(ing, factor, language));
  const someNotScaled = factor !== 1 && scaledIngredients.some((r) => r.status === "unparsed");

  const bigButtonStyle = {
    flex: 1,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "8px",
    padding: "16px 20px",
    borderRadius: "12px",
    fontSize: "16px",
    fontWeight: 700,
    background: COLORS.forest,
    color: "#F3EFE6",
    border: "none",
    cursor: "pointer",
  };
  const prevButtonStyle = {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "6px",
    padding: "16px 16px",
    borderRadius: "12px",
    fontSize: "14px",
    fontWeight: 600,
    background: "transparent",
    color: COLORS.inkSoft,
    border: `1px solid ${COLORS.line}`,
    cursor: "pointer",
    flexShrink: 0,
  };

  // Videosu olan tarifte Tarif Detay'daki "Videoyu Aç, Yapılışını İzle" linkiyle
  // birebir aynı davranış (aynı href/target/rel) — yeni bir video sistemi değil.
  const videoButtonStyle = {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "8px",
    width: "100%",
    padding: "12px 16px",
    borderRadius: "8px",
    fontSize: "14px",
    fontWeight: 600,
    background: COLORS.forest,
    color: "#F3EFE6",
    textDecoration: "none",
    boxSizing: "border-box",
  };

  return (
    <div className="cook-screen" style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      <style>{`
        @keyframes cookStageIn { from { opacity: 0; transform: translateX(10px); } to { opacity: 1; transform: translateX(0); } }
        .cook-stage-enter { animation: cookStageIn 180ms ease-out both; }
        @keyframes cookDoneIn { from { opacity: 0; transform: scale(0.85); } to { opacity: 1; transform: scale(1); } }
        .cook-done-enter { animation: cookDoneIn 220ms ease-out both; }
        @media (prefers-reduced-motion: reduce) {
          .cook-stage-enter, .cook-done-enter { animation: none; }
        }
      `}</style>

      {stage !== "done" && (
        <div style={{ marginBottom: "24px" }}>
          <div style={{ fontSize: "13px", fontWeight: 700, color: COLORS.mustardDark, textTransform: "uppercase", letterSpacing: "0.05em", marginBottom: "10px" }}>
            {stage === "servings" ? t("servings.label") : stage === "ingredients" ? t("cook.beforeStart") : totalSteps > 0 ? t("cook.stepCounter", { current: stepIndex + 1, total: totalSteps }) : t("cook.instructionsFallback")}
          </div>
          {stepIndex !== null && totalSteps > 0 && (
            <div style={{ height: "6px", borderRadius: "9999px", background: COLORS.line, overflow: "hidden" }}>
              <div
                style={{
                  height: "100%",
                  width: `${((stepIndex + 1) / totalSteps) * 100}%`,
                  background: COLORS.forest,
                  borderRadius: "9999px",
                  transition: "width 200ms ease",
                }}
              />
            </div>
          )}
        </div>
      )}

      <div key={String(stage)} className={stage === "done" ? "cook-done-enter" : "cook-stage-enter"} style={{ flex: 1 }}>
        {stage === "servings" && (
          <div>
            <h2 style={{ fontFamily: SERIF, fontSize: "22px", color: COLORS.ink, margin: "0 0 28px" }}>
              {t(servingsUnit === "adet" ? "cook.piecesQuestion" : servingsUnit === "dilim" ? "cook.slicesQuestion" : "cook.servingsQuestion")}
            </h2>
            {baseServings ? (
              <ServingsStepper base={baseServings} value={selectedServings} onChange={changeServings} estimated={isEstimatedServings(recipe)} suggested={isSuggestedServings(recipe)} unit={servingsUnit} />
            ) : (
              <p style={{ fontSize: "15px", color: COLORS.inkSoft, margin: 0, lineHeight: 1.5 }}>{t("cook.servingsUnknown")}</p>
            )}
          </div>
        )}

        {stage === "ingredients" && (
          <div>
            <h2 style={{ fontFamily: SERIF, fontSize: "22px", color: COLORS.ink, margin: baseServings ? "0 0 6px" : "0 0 18px" }}>{recipe.title || t("common.recipeWord")}</h2>
            {baseServings && (
              <p style={{ fontSize: "13px", fontWeight: 600, color: COLORS.mustardDark, margin: "0 0 18px" }}>
                {t("servings.forCount", { count: formatServings(t, selectedServings || baseServings, servingsUnit) })}
              </p>
            )}
            {ingredients.length === 0 ? (
              <p style={{ fontSize: "16px", color: COLORS.inkSoft }}>{t("detail.noIngredients")}</p>
            ) : (
              <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "12px" }}>
                {groupRuns(ingredients).flatMap((run, r) => [
                  ...(run.group || r > 0 ? [<IngredientGroupTitle key={`g${r}`} first={r === 0}>{run.group || t("detail.otherIngredients")}</IngredientGroupTitle>] : []),
                  ...run.items.map(({ ing, index: i }) => {
                  const done = checkedIngredients.has(i);
                  return (
                    <li key={i} style={{ borderBottom: `1px solid ${COLORS.line}` }}>
                      <button
                        type="button"
                        onClick={() => toggleIngredient(i)}
                        aria-pressed={done}
                        style={{
                          width: "100%",
                          display: "flex",
                          alignItems: "center",
                          gap: "12px",
                          padding: "10px 0",
                          background: "transparent",
                          border: "none",
                          cursor: "pointer",
                          textAlign: "left",
                          fontSize: "17px",
                          color: COLORS.ink,
                          opacity: done ? 0.5 : 1,
                          textDecoration: done ? "line-through" : "none",
                          transition: "opacity 150ms ease",
                        }}
                      >
                        <span
                          aria-hidden="true"
                          style={{
                            flexShrink: 0,
                            width: "20px",
                            height: "20px",
                            borderRadius: "9999px",
                            border: `1.5px solid ${done ? COLORS.forest : COLORS.line}`,
                            background: done ? COLORS.forest : "transparent",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                          }}
                        >
                          {done && <Check size={12} color="#F3EFE6" />}
                        </span>
                        <span style={{ ...INGREDIENT_ROW_STYLE, flex: 1 }}>
                          <span style={INGREDIENT_NAME_STYLE}>{ing.name}</span>
                          {scaledIngredients[i].text ? (
                            <span style={{ ...INGREDIENT_AMOUNT_STYLE, color: COLORS.inkSoft }}>
                              {scaledIngredients[i].text}
                              {scaledIngredients[i].rounded && (
                                <RoundedBadge name={ing.name} pairs={[{ exact: scaledIngredients[i].exactText, shown: scaledIngredients[i].text }]} />
                              )}
                            </span>
                          ) : null}
                        </span>
                      </button>
                    </li>
                  );
                  }),
                ])}
              </ul>
            )}
            {ingredients.length > 0 && <EstimatedAmountsNote ingredients={ingredients} recipe={recipe} />}
            {someNotScaled && <p style={{ fontSize: "12px", color: COLORS.inkSoft, margin: "14px 0 0" }}>{t("servings.someNotScaled")}</p>}
          </div>
        )}

        {stepIndex !== null && (
          <p style={{ fontFamily: SERIF, fontSize: "22px", lineHeight: 1.55, color: COLORS.ink, margin: 0 }}>{steps[stepIndex]}</p>
        )}

        {stage === "done" && (
          <div style={{ textAlign: "center", padding: "32px 0" }}>
            <div
              style={{
                width: "64px",
                height: "64px",
                borderRadius: "9999px",
                background: COLORS.forest,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                margin: "0 auto 20px",
              }}
            >
              <Check size={30} color="#F3EFE6" />
            </div>
            <h2 style={{ fontFamily: SERIF, fontSize: "24px", color: COLORS.ink, margin: "0 0 8px" }}>{t("cook.congrats")}</h2>
            <p style={{ fontSize: "15px", color: COLORS.inkSoft, margin: "0 0 18px" }}>{t("cook.mealReady")}</p>
            <p style={{ fontFamily: SERIF, fontSize: "17px", color: COLORS.ink, margin: 0 }}>{recipe.title || t("common.recipeWord")}</p>
          </div>
        )}
      </div>

      <div style={{ flexShrink: 0, marginTop: "28px", paddingBottom: "max(16px, env(safe-area-inset-bottom))" }}>
        <div style={{ display: "flex", gap: "10px" }}>
          {(stepIndex !== null || stage === "ingredients") && (
            <button onClick={goPrev} style={prevButtonStyle}>
              <ArrowLeft size={15} />
              {t("cook.prev")}
            </button>
          )}
          {stage !== "done" && (
            <button onClick={goNext} style={bigButtonStyle}>
              {stage === "servings" ? t("welcome.continue") : stage === "ingredients" ? t("cook.next") : isLastStep ? t("cook.complete") : t("cook.next")}
              {!(stepIndex !== null && isLastStep) && <ArrowRight size={16} />}
            </button>
          )}
          {stage === "done" && (
            <button onClick={onFinish} style={bigButtonStyle}>
              {t("cook.backToRecipe")}
            </button>
          )}
        </div>

        {stage !== "done" && safeRecipeLink(recipe.link) && (
          <a href={safeRecipeLink(recipe.link)} target="_blank" rel="noopener noreferrer" style={{ ...videoButtonStyle, marginTop: "10px" }}>
            <ExternalLink size={16} />
            {t("detail.watchVideo")}
          </a>
        )}
      </div>
    </div>
  );
}

// Besin değerleri tarifin TAMAMI için toplam olarak saklanıyor (bkz. shared/recipeExtraction.js).
// Seçilen porsiyon kayıtlıdan farklıysa toplam orantıyla ölçeklenir ve "hazırladığın miktar"
// olarak gösterilir; 1 porsiyonluk değer hiç değişmez.
function NutritionLabel({ nutrition, servings, selectedServings, estimated, unit }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const factor = servings && selectedServings ? selectedServings / servings : 1;
  const scaled = scaleNutrition(nutrition, factor);
  const perServing = factor !== 1 ? perServingNutrition(nutrition, servings) : null;
  const cal = scaled.calories ?? "—";
  const protein = scaled.protein_g ?? "—";
  const carbs = scaled.carbs_g ?? "—";
  const fat = scaled.fat_g ?? "—";

  return (
    <div style={{ background: "#FFFFFF", border: `3px solid ${COLORS.ink}`, borderRadius: "2px", padding: "12px", fontFamily: LABELSANS, boxShadow: CARD_SHADOW }}>
      <button
        onClick={() => setOpen((o) => !o)}
        style={{
          width: "100%",
          background: "transparent",
          border: "none",
          cursor: "pointer",
          padding: 0,
          textAlign: "left",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "8px",
        }}
        aria-expanded={open}
      >
        <span style={{ fontSize: "18px", fontWeight: 800, color: COLORS.ink, lineHeight: 1 }}>{t("nutrition.title")}</span>
        <ChevronDown
          size={18}
          style={{ color: COLORS.ink, flexShrink: 0, transform: open ? "rotate(180deg)" : "rotate(0deg)", transition: "transform 250ms ease" }}
        />
      </button>

      <div
        style={{
          display: "flex",
          alignItems: "baseline",
          justifyContent: "space-between",
          padding: "8px 0 6px",
          marginTop: "6px",
          borderTop: `6px solid ${COLORS.ink}`,
          borderBottom: open ? `6px solid ${COLORS.ink}` : "none",
        }}
      >
        <span style={{ fontSize: "14px", fontWeight: 700, color: COLORS.ink }}>{t("nutrition.calories")}</span>
        <span style={{ fontSize: "20px", fontWeight: 800, color: COLORS.ink }}>{cal}</span>
      </div>

      <div style={{ display: "grid", gridTemplateRows: open ? "1fr" : "0fr", transition: "grid-template-rows 280ms ease" }}>
        <div style={{ overflow: "hidden" }}>
          <div style={{ fontSize: "11px", padding: "6px 0 4px", borderBottom: `1px solid ${COLORS.ink}`, color: COLORS.ink }}>
            {factor !== 1
              ? `${t("nutrition.preparedTotal")} (${formatServings(t, selectedServings, unit)})`
              : `${t("nutrition.wholeRecipe")} ${servings ? t(estimated ? "nutrition.servingsNoteEstimated" : "nutrition.servingsNote", { count: formatServings(t, servings, unit) }) : ""}`}
          </div>

          <NutritionRow label={t("nutrition.protein")} value={protein} unit="g" />
          <NutritionRow label={t("nutrition.carbs")} value={carbs} unit="g" />
          <NutritionRow label={t("nutrition.fat")} value={fat} unit="g" last />

          {perServing && (
            <div style={{ fontSize: "11px", paddingTop: "8px", marginTop: "4px", borderTop: `1px solid ${COLORS.ink}`, color: COLORS.ink }}>
              <strong>{unit === "adet" ? t("servings.onePiece") : unit === "dilim" ? t("servings.oneSlice") : t("nutrition.perServing")}:</strong> {perServing.calories ?? "—"} {t("pantry.kcal")} · {perServing.protein_g ?? "—"} g {t("nutrition.protein")} · {perServing.carbs_g ?? "—"} g {t("nutrition.carbs")} · {perServing.fat_g ?? "—"} g {t("nutrition.fat")}
            </div>
          )}

          <div style={{ fontSize: "10px", paddingTop: "8px", marginTop: "4px", color: COLORS.inkSoft, lineHeight: 1.4 }}>
            {t("nutrition.disclaimer")}
          </div>
        </div>
      </div>
    </div>
  );
}

function NutritionRow({ label, value, unit, last }) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "baseline",
        justifyContent: "space-between",
        padding: "6px 0",
        borderBottom: last ? "none" : `1px solid ${COLORS.line}`,
      }}
    >
      <span style={{ fontSize: "14px", color: COLORS.ink }}>{label}</span>
      <span style={{ fontSize: "14px", fontWeight: 700, color: COLORS.ink }}>
        {value}
        {value !== "—" ? unit : ""}
      </span>
    </div>
  );
}

function RecipeEditor({ heading, initial, originalLang, isNew, saveTargets, setSaveTargets, isPlus, families, personalCount, onFreeLimit, onSave, onCancel, editingPlace }) {
  const { t, categoryLabel, difficultyLabel, language } = useLanguage();
  // Düzenleme her zaman asıl (kayıtlı) metin üzerinde; uygulama başka dildeyse bunu söyle.
  // Kaydedince içerik değişir, çeviri önbelleğinin anahtarı da değişir (eski çeviri kullanılmaz).
  const showsOriginalNote = !isNew && originalLang && originalLang !== language;
  const [title, setTitle] = useState(initial?.title || "");
  const { describe: describeCategory } = React.useContext(CategoriesContext);
  const initialCategory = useMemo(() => (initial ? describeCategory(initial) : null), [initial, describeCategory]);
  const [category, setCategory] = useState(initialCategory);
  const [servings, setServings] = useState(initial?.servings != null ? String(initial.servings) : "");
  const [prepTime, setPrepTime] = useState(initial?.prep_time_minutes != null ? String(initial.prep_time_minutes) : "");
  const [difficulty, setDifficulty] = useState(initial?.difficulty || "");
  const [link, setLink] = useState(initial?.link || "");
  const [ingredients, setIngredients] = useState(() =>
    initial?.ingredients && initial.ingredients.length > 0
      ? initial.ingredients.map((ing) => ({
          _key: uid(),
          name: ing.name || "",
          amount: ing.amount || "",
          // Formda düzenlenmez ama kaydedilirken kaybolmaz (bkz. cleanIngredients).
          _group: typeof ing.group === "string" ? ing.group : "",
          _estimated: ing.estimated === true,
          _approx: ing.approx === true,
          _origAmount: ing.amount || "",
        }))
      : [{ _key: uid(), name: "", amount: "" }]
  );
  const [instructions, setInstructions] = useState(() =>
    initial?.instructions && initial.instructions.length > 0
      ? initial.instructions.map((s) => ({ _key: uid(), text: s }))
      : [{ _key: uid(), text: "" }]
  );
  const [tips, setTips] = useState(() => tipsOf(initial).map((text) => ({ _key: uid(), text })));
  const [calories, setCalories] = useState(initial?.nutrition?.calories != null ? String(initial.nutrition.calories) : "");
  const [protein, setProtein] = useState(initial?.nutrition?.protein_g != null ? String(initial.nutrition.protein_g) : "");
  const [carbs, setCarbs] = useState(initial?.nutrition?.carbs_g != null ? String(initial.nutrition.carbs_g) : "");
  const [fat, setFat] = useState(initial?.nutrition?.fat_g != null ? String(initial.nutrition.fat_g) : "");
  const [error, setError] = useState("");

  const labelStyle = {
    display: "block",
    fontSize: "11px",
    fontWeight: 600,
    textTransform: "uppercase",
    letterSpacing: "0.05em",
    color: COLORS.inkSoft,
    marginBottom: "6px",
  };
  const inputStyle = {
    width: "100%",
    borderRadius: "8px",
    border: `1px solid ${COLORS.line}`,
    background: COLORS.paper,
    color: COLORS.ink,
    padding: "10px 12px",
    fontSize: "14px",
    outline: "none",
    boxSizing: "border-box",
  };

  const updateIngredient = (key, field, value) => {
    setIngredients((prev) => prev.map((ing) => (ing._key === key ? { ...ing, [field]: value } : ing)));
  };
  const addIngredient = () => setIngredients((prev) => [...prev, { _key: uid(), name: "", amount: "" }]);
  const removeIngredient = (key) => setIngredients((prev) => (prev.length > 1 ? prev.filter((ing) => ing._key !== key) : prev));

  const updateInstruction = (key, value) => {
    setInstructions((prev) => prev.map((s) => (s._key === key ? { ...s, text: value } : s)));
  };
  const addInstruction = () => setInstructions((prev) => [...prev, { _key: uid(), text: "" }]);
  const removeInstruction = (key) => setInstructions((prev) => (prev.length > 1 ? prev.filter((s) => s._key !== key) : prev));
  const updateTip = (key, value) => setTips((prev) => prev.map((x) => (x._key === key ? { ...x, text: value } : x)));
  const addTip = () => setTips((prev) => [...prev, { _key: uid(), text: "" }]);
  const removeTip = (key) => setTips((prev) => prev.filter((x) => x._key !== key));

  // Kayıt sürerken ikinci basış yok sayılır: yeni tarifte her basış yeni kimlikli bir
  // tarif yazıyordu (kişisel + ailede iki ayrı kart). Ref, aynı karede gelen ikinci
  // olayı da durdurur; state düğmeyi kapalı gösterir.
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const handleSave = () => {
    if (savingRef.current) return;
    if (!title.trim()) {
      setError(t("editor.errorNeedTitle"));
      return;
    }
    if (!category) {
      setError(t("editor.errorNeedCategory"));
      return;
    }
    if (link.trim() && !safeRecipeLink(link)) {
      setError(t("editor.errorInvalidLink"));
      return;
    }
    if (isNew && saveTargets.includes(PERSONAL) && !isPlus && personalCount >= FREE_RECIPE_LIMIT) {
      if (onFreeLimit) onFreeLimit();
      else setError(t("errors.freeLimit", { limit: FREE_RECIPE_LIMIT }));
      return;
    }
    setError("");

    // Bölüm adı korunur; "tahmini" (estimated) ve "kaynak yaklaşık diyor" (approx) işaretleri
    // yalnızca miktar elle değiştirilmediyse kalır (kullanıcının yazdığı miktar artık ikisi de değildir).
    const cleanIngredients = ingredients
      .filter((i) => i.name.trim())
      .map((i) => ({
        name: i.name.trim(),
        amount: i.amount.trim(),
        ...(i._group && i._group.trim() ? { group: i._group.trim() } : {}),
        ...amountFlagsAfterEdit({ amount: i.amount, origAmount: i._origAmount, estimated: i._estimated, approx: i._approx }),
      }));
    const cleanInstructions = instructions.filter((s) => s.text.trim()).map((s) => s.text.trim());

    // Porsiyon elle girildi/değiştirildiyse AI'ın hesap gerekçesi artık geçerli değil:
    // "kullanici" olarak işaretlenir, hesap ve gerekçe alanları silinir. Değişmediyse
    // bu alanlara dokunulmaz (kayıttaki "Tahmini" bilgisi korunur).
    const nextServings = servings.trim() ? Number(servings) : undefined;
    const prevServings = initial?.servings != null ? Number(initial.servings) : undefined;
    const servingsFields =
      isNew || nextServings !== prevServings
        ? { servings_basis: nextServings ? "kullanici" : undefined, servings_calc: undefined, servings_note: undefined, servings_range: undefined, servings_oneri: undefined }
        : {};

    savingRef.current = true;
    setSaving(true);
    Promise.resolve(onSave({
      ...servingsFields,
      title: title.trim(),
      ...categoryFields(category),
      servings: nextServings,
      prep_time_minutes: prepTime.trim() ? Number(prepTime) : undefined,
      difficulty: difficulty || undefined,
      link: safeRecipeLink(link),
      ingredients: cleanIngredients,
      instructions: cleanInstructions,
      // Boşsa alan kayıttan kalkar (undefined JSON'a yazılmaz).
      tips: (() => {
        const clean = normalizeTips(tips.map((x) => x.text));
        return clean.length ? clean : undefined;
      })(),
      nutrition: {
        calories: calories.trim() ? Number(calories) : undefined,
        protein_g: protein.trim() ? Number(protein) : undefined,
        carbs_g: carbs.trim() ? Number(carbs) : undefined,
        fat_g: fat.trim() ? Number(fat) : undefined,
      },
    }))
      .catch((e) => setError(e?.message || t("errors.saveFailed")))
      .finally(() => {
        savingRef.current = false;
        setSaving(false);
      });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
      <div style={{ borderRadius: "14px", border: `1px solid ${COLORS.line}`, background: COLORS.panel, padding: "24px", boxShadow: CARD_SHADOW }}>
        <h2 style={{ fontFamily: SERIF, fontSize: "20px", color: COLORS.ink, margin: "0 0 4px" }}>{heading}</h2>
        <p style={{ fontSize: "13px", color: COLORS.inkSoft, margin: showsOriginalNote ? "0 0 12px" : "0 0 20px" }}>
          {t("editor.hint")}
        </p>
        {editingPlace && (
          <div style={{ display: "flex", alignItems: "flex-start", gap: "8px", fontSize: "13px", padding: "10px 12px", borderRadius: "8px", background: "#E4EDE3", color: COLORS.ink, margin: "0 0 12px" }}>
            <Info size={14} style={{ marginTop: "2px", flexShrink: 0 }} />
            <span>{t("editor.editingPlace", { place: editingPlace })}</span>
          </div>
        )}
        {showsOriginalNote && (
          <div style={{ display: "flex", alignItems: "flex-start", gap: "8px", fontSize: "13px", padding: "10px 12px", borderRadius: "8px", background: "#EFE9D8", color: COLORS.inkSoft, margin: "0 0 20px" }}>
            <AlertCircle size={14} style={{ marginTop: "2px", flexShrink: 0 }} />
            <span>{t("editor.originalLanguageNote", { lang: t(`contentLang.${originalLang}`) })}</span>
          </div>
        )}

        <label style={labelStyle}>{t("editor.nameLabel")}</label>
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={t("editor.namePlaceholder")}
          style={{ ...inputStyle, marginBottom: "16px" }}
        />

        <label style={labelStyle}>{t("addForm.categoryLabel")}</label>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginBottom: "16px" }}>
          <CategoryChips value={category} onChange={setCategory} extra={initialCategory} scopes={isNew ? saveTargets : initial?._scopes} />
        </div>

        {isNew && <SaveTargetPicker saveTargets={saveTargets} setSaveTargets={setSaveTargets} isPlus={isPlus} families={families} />}

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px", marginBottom: "16px" }}>
          <div>
            <label style={labelStyle}>{t("editor.servingsLabel")}</label>
            <input
              type="number"
              min="1"
              value={servings}
              onChange={(e) => setServings(e.target.value)}
              placeholder="4"
              style={inputStyle}
            />
          </div>
          <div>
            <label style={labelStyle}>{t("editor.prepTimeLabel")}</label>
            <input
              type="number"
              min="0"
              value={prepTime}
              onChange={(e) => setPrepTime(e.target.value)}
              placeholder="30"
              style={inputStyle}
            />
          </div>
        </div>

        <label style={labelStyle}>{t("editor.difficultyLabel")}</label>
        <div style={{ display: "flex", gap: "8px", marginBottom: "16px" }}>
          {["Kolay", "Orta", "Zor"].map((d) => {
            const selected = difficulty === d;
            return (
              <button
                key={d}
                onClick={() => setDifficulty(selected ? "" : d)}
                style={{
                  padding: "8px 14px",
                  borderRadius: "9999px",
                  fontSize: "13px",
                  fontWeight: 600,
                  border: `1px solid ${selected ? COLORS.forest : COLORS.line}`,
                  background: selected ? COLORS.forest : "transparent",
                  color: selected ? "#F3EFE6" : COLORS.inkSoft,
                  cursor: "pointer",
                }}
              >
                {difficultyLabel(d)}
              </button>
            );
          })}
        </div>

        <label style={labelStyle}>{t("editor.videoLinkLabel")}</label>
        <input
          type="text"
          value={link}
          onChange={(e) => setLink(e.target.value)}
          placeholder="https://..."
          style={inputStyle}
        />
      </div>

      <div style={{ borderRadius: "14px", border: `1px solid ${COLORS.line}`, background: COLORS.panel, padding: "24px", boxShadow: CARD_SHADOW }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "14px" }}>
          <h3 style={{ fontFamily: SERIF, fontSize: "17px", color: COLORS.ink, margin: 0 }}>{t("detail.ingredients")}</h3>
          <button
            onClick={addIngredient}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "4px",
              fontSize: "12px",
              fontWeight: 600,
              color: COLORS.forest,
              background: "transparent",
              border: "none",
              cursor: "pointer",
            }}
          >
            <Plus size={13} /> {t("editor.addIngredient")}
          </button>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          {ingredients.map((ing) => (
            <div key={ing._key} style={{ display: "flex", gap: "8px" }}>
              <input
                type="text"
                value={ing.name}
                onChange={(e) => updateIngredient(ing._key, "name", e.target.value)}
                placeholder={t("editor.ingredientNamePlaceholder")}
                style={{ ...inputStyle, flex: 2 }}
              />
              <input
                type="text"
                value={ing.amount}
                onChange={(e) => updateIngredient(ing._key, "amount", e.target.value)}
                placeholder={t("editor.ingredientAmountPlaceholder")}
                style={{ ...inputStyle, flex: 1 }}
              />
              <button
                onClick={() => removeIngredient(ing._key)}
                aria-label={t("common.removeIngredient")}
                style={{ padding: "8px", background: "transparent", border: "none", color: COLORS.danger, cursor: "pointer", flexShrink: 0 }}
              >
                <Trash2 size={16} />
              </button>
            </div>
          ))}
        </div>
      </div>

      <div style={{ borderRadius: "14px", border: `1px solid ${COLORS.line}`, background: COLORS.panel, padding: "24px", boxShadow: CARD_SHADOW }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "14px" }}>
          <h3 style={{ fontFamily: SERIF, fontSize: "17px", color: COLORS.ink, margin: 0 }}>{t("detail.instructions")}</h3>
          <button
            onClick={addInstruction}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "4px",
              fontSize: "12px",
              fontWeight: 600,
              color: COLORS.forest,
              background: "transparent",
              border: "none",
              cursor: "pointer",
            }}
          >
            <Plus size={13} /> {t("editor.addStep")}
          </button>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          {instructions.map((step, i) => (
            <div key={step._key} style={{ display: "flex", alignItems: "flex-start", gap: "8px" }}>
              <span
                style={{
                  flexShrink: 0,
                  marginTop: "10px",
                  width: "22px",
                  height: "22px",
                  borderRadius: "9999px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: "11px",
                  fontWeight: 700,
                  background: COLORS.forest,
                  color: "#F3EFE6",
                }}
              >
                {i + 1}
              </span>
              <textarea
                value={step.text}
                onChange={(e) => updateInstruction(step._key, e.target.value)}
                placeholder={t("editor.stepPlaceholder", { n: i + 1 })}
                rows={2}
                style={{ ...inputStyle, flex: 1, resize: "vertical" }}
              />
              <button
                onClick={() => removeInstruction(step._key)}
                aria-label={t("editor.removeStep")}
                style={{ padding: "8px", background: "transparent", border: "none", color: COLORS.danger, cursor: "pointer", flexShrink: 0, marginTop: "2px" }}
              >
                <Trash2 size={16} />
              </button>
            </div>
          ))}
        </div>
      </div>

      <div style={{ borderRadius: "14px", border: `1px solid ${COLORS.line}`, background: COLORS.panel, padding: "24px", boxShadow: CARD_SHADOW }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", marginBottom: tips.length ? "14px" : "6px" }}>
          <h3 style={{ fontFamily: SERIF, fontSize: "17px", color: COLORS.ink, margin: 0 }}>{t("detail.tips")}</h3>
          <button
            onClick={addTip}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "4px",
              fontSize: "12px",
              fontWeight: 600,
              color: COLORS.forest,
              background: "transparent",
              border: "none",
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            <Plus size={13} /> {t("editor.addTip")}
          </button>
        </div>
        {tips.length === 0 ? (
          <p style={{ fontSize: "13px", color: COLORS.inkSoft, margin: 0 }}>{t("editor.tipsHint")}</p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
            {tips.map((tip) => (
              <div key={tip._key} style={{ display: "flex", alignItems: "flex-start", gap: "8px" }}>
                <Lightbulb size={16} color={COLORS.mustardDark} style={{ flexShrink: 0, marginTop: "12px" }} />
                <AutoGrowTextarea
                  value={tip.text}
                  onChange={(e) => updateTip(tip._key, e.target.value)}
                  placeholder={t("editor.tipPlaceholder")}
                  style={{ ...inputStyle, flex: 1 }}
                />
                <button
                  onClick={() => removeTip(tip._key)}
                  aria-label={t("editor.removeTip")}
                  style={{ padding: "8px", background: "transparent", border: "none", color: COLORS.danger, cursor: "pointer", flexShrink: 0, marginTop: "2px" }}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div style={{ borderRadius: "14px", border: `1px solid ${COLORS.line}`, background: COLORS.panel, padding: "24px", boxShadow: CARD_SHADOW }}>
        <h3 style={{ fontFamily: SERIF, fontSize: "17px", color: COLORS.ink, margin: "0 0 14px" }}>{t("editor.nutritionTitle")}</h3>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
          <div>
            <label style={labelStyle}>{t("nutrition.calories")}</label>
            <input type="number" min="0" value={calories} onChange={(e) => setCalories(e.target.value)} placeholder="0" style={inputStyle} />
          </div>
          <div>
            <label style={labelStyle}>{t("editor.protein")}</label>
            <input type="number" min="0" value={protein} onChange={(e) => setProtein(e.target.value)} placeholder="0" style={inputStyle} />
          </div>
          <div>
            <label style={labelStyle}>{t("editor.carbs")}</label>
            <input type="number" min="0" value={carbs} onChange={(e) => setCarbs(e.target.value)} placeholder="0" style={inputStyle} />
          </div>
          <div>
            <label style={labelStyle}>{t("editor.fat")}</label>
            <input type="number" min="0" value={fat} onChange={(e) => setFat(e.target.value)} placeholder="0" style={inputStyle} />
          </div>
        </div>
      </div>

      {error && (
        <div
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: "8px",
            fontSize: "14px",
            padding: "10px 12px",
            borderRadius: "8px",
            background: "#F5E4E0",
            color: COLORS.danger,
          }}
        >
          <AlertCircle size={16} style={{ marginTop: "2px", flexShrink: 0 }} />
          <span>{error}</span>
        </div>
      )}

      <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
        <button
          onClick={handleSave}
          disabled={saving}
          aria-busy={saving}
          style={{
            display: "flex",
            alignItems: "center",
            gap: "8px",
            padding: "10px 16px",
            borderRadius: "8px",
            fontSize: "14px",
            fontWeight: 600,
            background: COLORS.mustard,
            color: COLORS.forestDark,
            border: "none",
            cursor: saving ? "default" : "pointer",
            opacity: saving ? 0.7 : 1,
          }}
        >
          {saving ? <Loader2 size={16} className="spin" /> : <Check size={16} />}
          {t("common.save")}
        </button>
        <button
          onClick={onCancel}
          style={{ padding: "10px 16px", borderRadius: "8px", fontSize: "14px", fontWeight: 500, background: "transparent", color: COLORS.inkSoft, border: "none", cursor: "pointer" }}
        >
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}

function normalizeText(s) {
  return (s || "").toLocaleLowerCase("tr").trim();
}

// recipes: gösterim tarifleri (başlık/malzeme uygulama dilinde, çeviri varsa asıl ad `_canon`'da).
function PantryFinder({ recipes, isPlus, families, familyNameById, isRecipeLocked, onSelectRecipe, onSaveSuggestion, pantryModalOpenRef, pantryModalCloseRef }) {
  const { t } = useLanguage();
  const [context, setContext] = useState(PERSONAL);
  // Seçili aile artık erişilebilir değilse (çıkarıldın / kilitlendi) kişisel
  // listeye dönülür; erişilemeyen listede kalınmaz.
  useEffect(() => {
    if (context !== PERSONAL && !(isPlus && families.some((f) => f.id === context))) setContext(PERSONAL);
  }, [context, isPlus, families]);
  // Kiler sunucudaki sürümlü kovadan okunur; yüklenemezse boş sayılmaz.
  const pantrySnap = useBucket("pantry-items", context);
  const loaded = isSettled(pantrySnap);
  const loadFailed = pantrySnap?.status === BUCKET_STATUS.ERROR;
  const items = pantrySnap?.data || [];
  const [pantryError, setPantryError] = useState("");
  const [draft, setDraft] = useState("");
  const [suggestions, setSuggestions] = useState(null);
  const [suggesting, setSuggesting] = useState(false);
  const [suggestError, setSuggestError] = useState("");
  // Her AI önerisi kartının kendi kayıt durumu — dizinle anahtarlanıyor
  // ({ status: "idle" | "saving" | "saved" | "error", message }). Aynı
  // öneriye tekrar tekrar basıp duplicate tarif oluşturulmasını, "saved"
  // durumundaki butonu disabled/tıklanamaz yaparak engelliyoruz.
  const [suggestionSaveState, setSuggestionSaveState] = useState({});
  // "Tarifi Kaydet"e basılan önerinin dizini — null değilken kategori seçim
  // modalı açık. App'teki tek Android backButton/Header ← fonksiyonu
  // (closeActiveScreen) bu modal açıkken önce onu kapatabilsin diye, açık/kapalı
  // durumu ve kapatma fonksiyonu bu ref'ler üzerinden App'e bildiriliyor.
  const [categoryPromptIndex, setCategoryPromptIndex] = useState(null);
  useEffect(() => {
    pantryModalOpenRef.current = categoryPromptIndex !== null;
    pantryModalCloseRef.current = () => setCategoryPromptIndex(null);
  }, [categoryPromptIndex, pantryModalOpenRef, pantryModalCloseRef]);

  const persistItems = useCallback(
    (updater) => {
      setPantryError("");
      dataStore.mutate("pantry-items", context, updater).catch((e) => setPantryError(saveErrorMessage(e, t)));
    },
    [context, t]
  );

  const handleSuggest = async () => {
    setSuggesting(true);
    setSuggestError("");
    setSuggestions(null);
    setSuggestionSaveState({});
    setCategoryPromptIndex(null);
    try {
      const data = await suggestFromPantry(items);
      // Savunma: biçimsiz öneri render'ı çökertmesin (bkz. shared/pantrySuggestions.js).
      setSuggestions(normalizeSuggestions(data));
    } catch (e) {
      setSuggestError(e.message || t("pantry.suggestError"));
    } finally {
      setSuggesting(false);
    }
  };

  const handleSaveSuggestion = async (suggestion, index, category) => {
    const current = suggestionSaveState[index];
    if (current && (current.status === "saving" || current.status === "saved")) return;
    setSuggestionSaveState((prev) => ({ ...prev, [index]: { status: "saving" } }));
    try {
      await onSaveSuggestion(suggestion, category);
      setSuggestionSaveState((prev) => ({ ...prev, [index]: { status: "saved" } }));
    } catch (e) {
      setSuggestionSaveState((prev) => ({ ...prev, [index]: { status: "error", message: e.message || t("pantry.saveError") } }));
    }
  };

  const handlePickCategory = (category) => {
    const index = categoryPromptIndex;
    const suggestion = suggestions[index];
    setCategoryPromptIndex(null);
    if (suggestion) handleSaveSuggestion(suggestion, index, category);
  };

  const addItem = () => {
    const val = draft.trim();
    // Kiler yüklenmeden (ya da yüklenemediyse) ekleme yapılmaz; yazılan metin korunur.
    if (!val || !loaded || loadFailed) return;
    if (!items.some((i) => normalizeText(i) === normalizeText(val))) {
      persistItems((list) => (list.some((i) => normalizeText(i) === normalizeText(val)) ? undefined : [...list, val]));
    }
    setDraft("");
  };

  const removeItem = (val) => {
    persistItems((list) => (list.includes(val) ? list.filter((i) => i !== val) : undefined));
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      addItem();
    }
  };

  // Kayıtlı tariflerle eşleşme tamamen cihazda (AI yok; bkz. src/pantryMatch.js).
  // Erişilebilen BÜTÜN tarifler aranır (kişisel + Plus ile açık aileler). Kilitli
  // tarifler (Free sınırı ya da kilitli aile) ve artık erişilemeyen ailelerin
  // tarifleri hiç aranmaz: ne adı ne de eksik malzemesi gösterilir.
  const results = useMemo(() => {
    if (!loaded || loadFailed || items.length === 0) return [];
    const entries = recipes
      .filter((r) => r && !r._lockedFamily && !isRecipeLocked?.(r))
      .map((r) => ({
        recipe: r,
        // Eski kayıtta tek satıra yazılmış karışımlar ayrı malzeme sayılır; karışıma atıf sayılmaz.
        ingredients: (r.ingredients || [])
          .filter((ing) => ing && !ing._ref && ing.name)
          .map((ing) => ({ name: ing.name, names: [ing.name, ing._canon && ing._canon.name].filter(Boolean) })),
      }));
    return matchRecipes(entries, items);
  }, [recipes, items, loaded, loadFailed, isRecipeLocked]);
  const scopeText = (r) => {
    const labels = scopeLabels(r, familyNameById, t).filter((l) => l !== t("common.personal"));
    return labels.join(" + ");
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
      <div style={{ borderRadius: "14px", border: `1px solid ${COLORS.line}`, background: COLORS.panel, padding: "24px", boxShadow: CARD_SHADOW }}>
        <h2 style={{ fontFamily: SERIF, fontSize: "20px", color: COLORS.ink, margin: "0 0 4px", display: "flex", alignItems: "center", gap: "8px" }}>
          <Package size={19} color={COLORS.mustardDark} />
          {t("pantry.title")}
        </h2>
        <p style={{ fontSize: "14px", color: COLORS.inkSoft, margin: "0 0 16px" }}>
          {t("pantry.intro")}
        </p>

        <ContextTabs context={context} setContext={setContext} isPlus={isPlus} families={families} />

        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "8px",
            borderRadius: "8px",
            border: `1px solid ${COLORS.line}`,
            background: COLORS.paper,
            padding: "8px 10px",
            marginBottom: "12px",
          }}
        >
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={t("pantry.itemPlaceholder")}
            style={{ flex: 1, minWidth: 0, background: "transparent", border: "none", outline: "none", fontSize: "14px", color: COLORS.ink }}
          />
          <button
            onClick={addItem}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "4px",
              padding: "6px 12px",
              borderRadius: "8px",
              fontSize: "12px",
              fontWeight: 700,
              background: COLORS.mustard,
              color: COLORS.forestDark,
              border: "none",
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            <Plus size={13} />
            {t("pantry.add")}
          </button>
        </div>

        {pantryError && <InlineError message={pantryError} />}
        {!loaded ? (
          <p style={{ fontSize: "13px", color: COLORS.inkSoft, margin: 0 }}>{t("common.loading")}</p>
        ) : loadFailed ? (
          <LoadFailedNotice message={t("load.pantryFailed")} onRetry={() => dataStore.refresh("pantry-items", context)} />
        ) : items.length === 0 ? (
          <p style={{ fontSize: "13px", color: COLORS.inkSoft, margin: 0 }}>{t("pantry.noItems")}</p>
        ) : (
          <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
            {items.map((item) => (
              <span
                key={item}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "6px",
                  padding: "5px 6px 5px 12px",
                  borderRadius: "9999px",
                  fontSize: "12px",
                  fontWeight: 600,
                  background: COLORS.forest,
                  color: "#F3EFE6",
                }}
              >
                {item}
                <button
                  onClick={() => removeItem(item)}
                  aria-label={t("common.removeIngredient")}
                  style={{ background: "transparent", border: "none", cursor: "pointer", color: "#C9C2AE", padding: "2px", display: "flex" }}
                >
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      {items.length > 0 && loaded && !loadFailed && (
        <div>
          <h3 style={{ fontFamily: SERIF, fontSize: "17px", color: COLORS.ink, margin: "0 0 10px", display: "flex", alignItems: "center", gap: "8px" }}>
            <FileText size={16} color={COLORS.forest} />
            {t("pantry.savedTitle")}
          </h3>
          {results.length === 0 ? (
            <div style={{ borderRadius: "10px", border: `1px dashed ${COLORS.line}`, padding: "16px", textAlign: "center" }}>
              <p style={{ fontSize: "14px", color: COLORS.inkSoft, margin: 0 }}>
                {t("pantry.noMatches")}
              </p>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
              {results.map(({ recipe, total, matchedCount, missing, complete }) => {
                const where = scopeText(recipe);
                return (
                  <button
                    key={recipe.id}
                    onClick={() => onSelectRecipe(recipe.id)}
                    style={{
                      textAlign: "left",
                      borderRadius: "10px",
                      border: `1px solid ${complete ? COLORS.forest : COLORS.line}`,
                      background: COLORS.panel,
                      padding: "14px 16px",
                      cursor: "pointer",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "12px" }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontFamily: SERIF, fontSize: "16px", color: COLORS.ink, overflowWrap: "anywhere" }}>{recipe.title || t("common.untitledRecipe")}</div>
                        {where && <div style={{ fontSize: "11px", color: COLORS.inkSoft, marginTop: "2px" }}>{where}</div>}
                      </div>
                      <span
                        style={{
                          flexShrink: 0,
                          fontSize: "11px",
                          fontWeight: 700,
                          padding: "4px 10px",
                          borderRadius: "9999px",
                          background: complete ? COLORS.forest : "#EFE9D8",
                          color: complete ? "#F3EFE6" : COLORS.mustardDark,
                          whiteSpace: "nowrap",
                        }}
                      >
                        {complete ? t("pantry.fullMatch") : t("pantry.partialMatch", { matched: matchedCount, total })}
                      </span>
                    </div>
                    {missing.length > 0 && (
                      <div style={{ fontSize: "12px", color: COLORS.ink, marginTop: "8px" }}>
                        <strong style={{ color: COLORS.danger }}>{t("pantry.missingLabel")}</strong> {missing.map((m) => m.name).join(", ")}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {items.length > 0 && (
        <div style={{ borderRadius: "14px", border: `1px solid ${COLORS.mustard}`, background: COLORS.panel, padding: "24px", boxShadow: CARD_SHADOW }}>
          <h3 style={{ fontFamily: SERIF, fontSize: "17px", color: COLORS.ink, margin: "0 0 4px", display: "flex", alignItems: "center", gap: "8px" }}>
            <Sparkles size={16} color={COLORS.mustardDark} />
            {t("pantry.aiTitle")}
          </h3>
          <p style={{ fontSize: "13px", color: COLORS.inkSoft, margin: "0 0 14px" }}>
            {t("pantry.aiIntro")}
          </p>
          <button
            onClick={handleSuggest}
            disabled={suggesting}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              padding: "10px 16px",
              borderRadius: "8px",
              fontSize: "13px",
              fontWeight: 700,
              background: COLORS.mustard,
              color: COLORS.forestDark,
              border: "none",
              cursor: suggesting ? "default" : "pointer",
              opacity: suggesting ? 0.6 : 1,
            }}
          >
            {suggesting ? <Loader2 size={15} className="spin" /> : <Sparkles size={15} />}
            {suggesting ? t("pantry.thinking") : t("pantry.getIdeas")}
          </button>

          {suggestError && (
            <div style={{ fontSize: "13px", color: COLORS.danger, marginTop: "12px" }}>{suggestError}</div>
          )}

          {suggestions && suggestions.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: "10px", marginTop: "16px" }}>
              {suggestions.map((s, i) => {
                const saveState = suggestionSaveState[i] || { status: "idle" };
                const isSaved = saveState.status === "saved";
                const isSaving = saveState.status === "saving";
                return (
                  <div key={i} style={{ borderRadius: "10px", border: `1px solid ${COLORS.line}`, padding: "14px" }}>
                    <div style={{ fontFamily: SERIF, fontSize: "16px", color: COLORS.ink, marginBottom: "4px" }}>{s.title}</div>
                    {s.why && <div style={{ fontSize: "13px", color: COLORS.inkSoft, marginBottom: "6px" }}>{s.why}</div>}
                    {s.extra_needed && s.extra_needed.length > 0 && (
                      <div style={{ fontSize: "12px", color: COLORS.mustardDark, marginBottom: "8px" }}>
                        {t("pantry.extraNeeded", { list: s.extra_needed.join(", ") })}
                      </div>
                    )}
                    {s.nutrition && (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: "10px", fontSize: "11px", color: COLORS.inkSoft, marginBottom: "10px" }}>
                        <span><strong style={{ color: COLORS.ink }}>{s.nutrition.calories ?? "—"}</strong> {t("pantry.kcal")}</span>
                        <span><strong style={{ color: COLORS.ink }}>{s.nutrition.protein_g ?? "—"}</strong> {t("pantry.proteinShort")}</span>
                        <span><strong style={{ color: COLORS.ink }}>{s.nutrition.carbs_g ?? "—"}</strong> {t("pantry.carbShort")}</span>
                        <span><strong style={{ color: COLORS.ink }}>{s.nutrition.fat_g ?? "—"}</strong> {t("pantry.fatShort")}</span>
                      </div>
                    )}
                    <button
                      onClick={() => setCategoryPromptIndex(i)}
                      disabled={isSaving || isSaved}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "6px",
                        fontSize: "12px",
                        fontWeight: 700,
                        color: isSaved ? "#F3EFE6" : COLORS.forest,
                        background: isSaved ? COLORS.forest : "transparent",
                        border: `1px solid ${COLORS.forest}`,
                        borderRadius: "8px",
                        padding: "6px 12px",
                        cursor: isSaving || isSaved ? "default" : "pointer",
                        opacity: isSaving ? 0.6 : 1,
                      }}
                    >
                      {isSaving && <Loader2 size={13} className="spin" />}
                      {isSaved ? t("pantry.saved") : isSaving ? t("pantry.saving") : t("pantry.saveRecipe")}
                    </button>
                    {saveState.status === "error" && (
                      <div style={{ fontSize: "12px", color: COLORS.danger, marginTop: "6px" }}>{saveState.message}</div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {categoryPromptIndex !== null && (
        <CategoryPickerModal onSelect={handlePickCategory} onClose={() => setCategoryPromptIndex(null)} />
      )}
    </div>
  );
}

function FreeLimitModal({ onUpgrade, onClose }) {
  const { t } = useLanguage();
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 80, display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }}>
      <div
        onClick={onClose}
        style={{ position: "absolute", inset: 0, background: "rgba(42,38,32,0.45)", backdropFilter: "blur(4px)", WebkitBackdropFilter: "blur(4px)" }}
      />
      <div
        role="dialog"
        aria-modal="true"
        style={{
          position: "relative",
          width: "100%",
          maxWidth: "360px",
          background: COLORS.panel,
          borderRadius: "16px",
          boxShadow: "0 8px 40px rgba(0,0,0,0.3)",
          padding: "20px",
        }}
      >
        <h3 style={{ fontFamily: SERIF, fontSize: "17px", color: COLORS.ink, margin: "0 0 8px" }}>{t("limitModal.title")}</h3>
        <p style={{ fontSize: "14px", color: COLORS.inkSoft, margin: "0 0 18px" }}>{t("errors.freeLimit", { limit: FREE_RECIPE_LIMIT })}</p>
        <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
          <button
            onClick={onClose}
            style={{ padding: "10px 16px", borderRadius: "10px", border: `1px solid ${COLORS.line}`, background: "transparent", color: COLORS.inkSoft, fontSize: "14px", fontWeight: 600, cursor: "pointer" }}
          >
            {t("common.cancel")}
          </button>
          <button
            onClick={onUpgrade}
            style={{ padding: "10px 16px", borderRadius: "10px", border: "none", background: COLORS.mustard, color: COLORS.forestDark, fontSize: "14px", fontWeight: 700, cursor: "pointer" }}
          >
            {t("limitModal.upgrade")}
          </button>
        </div>
      </div>
    </div>
  );
}

// Özel kategoriler (bkz. shared/categories.js). Seçim yapılan her yer (Yeni Tarif
// Çıkar, elle oluşturma/düzenleme, kategorisiz tarif uyarısı, öneri kaydetme) aynı
// listeyi bu context'ten okur: sabitler + kullanıcının kendi kategorileri + kişisel
// tariflerinde geçen adlar. "+ Yeni" çipi aynı oluşturma penceresini açar.
const CategoriesContext = React.createContext({
  optionsFor: () => categoryOptions({ me: {}, mine: [] }, []),
  sectionsOf: (list) => categoryOptions({ me: {}, mine: [] }, list),
  labelOf: (d) => (d ? d.name : ""),
  describe: (r) => categoryOf(r, { me: {}, mine: [] }),
  requestCreate: null,
});

// value / extra / onChange: kategori tanımlayıcısı (bkz. shared/categories.js).
// scopes: tarifin kaydedileceği yerler; aile üyelerinin kategorileri yalnızca o
// aileye kaydederken seçenek olur.
function CategoryChips({ value, onChange, extra, compact, scopes }) {
  const { t } = useLanguage();
  const { optionsFor, labelOf, requestCreate } = React.useContext(CategoriesContext);
  const base = optionsFor(scopes);
  // Düzenlenen tarifin kategorisi listede yoksa yine seçili görünür.
  const options = extra && !base.some((c) => c.key === extra.key) ? [...base, extra] : base;
  const chip = (selected) => ({
    padding: compact ? "6px 12px" : "8px 14px",
    borderRadius: "9999px",
    fontSize: compact ? "12px" : "13px",
    fontWeight: 600,
    border: `1px solid ${selected || compact ? COLORS.forest : COLORS.line}`,
    background: selected ? COLORS.forest : "transparent",
    color: selected ? "#F3EFE6" : compact ? COLORS.forest : COLORS.inkSoft,
    cursor: "pointer",
    maxWidth: "100%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  });
  return (
    <>
      {options.map((cat) => {
        const selected = !!value && value.key === cat.key;
        return (
          <button key={cat.key} type="button" onClick={() => onChange(cat)} style={chip(selected)}>
            {labelOf(cat)}
          </button>
        );
      })}
      {requestCreate && (
        <button
          type="button"
          onClick={() => requestCreate((name) => onChange(name))}
          style={{ ...chip(false), border: `1px dashed ${COLORS.mustard}`, color: COLORS.mustardDark, display: "inline-flex", alignItems: "center", gap: "4px" }}
        >
          <Plus size={13} />
          {t("categories.newChip")}
        </button>
      )}
    </>
  );
}

function CategoryCreateModal({ customCategories, recipeCountOf, onCreate, onRemove, onClose }) {
  const { t } = useLanguage();
  const { labelOf } = React.useContext(CategoriesContext);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef(null);
  useEffect(() => {
    inputRef.current?.focus();
  }, []);
  const submit = async () => {
    if (busy) return;
    const code = validateNewCategory(name, customCategories);
    if (code) {
      setError(t(`categories.error.${code}`, { max: CATEGORY_NAME_MAX }));
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onCreate(cleanCategoryName(name));
    } catch (e) {
      setError(e.message || t("categories.error.save"));
      setBusy(false);
    }
  };
  const remove = async (cat) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await onRemove(cat);
    } catch (e) {
      setError(e.message || t("categories.error.save"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 90, display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }}>
      <div
        onClick={onClose}
        style={{ position: "absolute", inset: 0, background: "rgba(42,38,32,0.45)", backdropFilter: "blur(4px)", WebkitBackdropFilter: "blur(4px)" }}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("categories.createTitle")}
        style={{
          position: "relative",
          width: "100%",
          maxWidth: "380px",
          maxHeight: "calc(100vh - 32px)",
          overflowY: "auto",
          boxSizing: "border-box",
          background: COLORS.panel,
          borderRadius: "16px",
          boxShadow: "0 8px 40px rgba(0,0,0,0.3)",
          padding: "20px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "6px" }}>
          <h3 style={{ fontFamily: SERIF, fontSize: "17px", color: COLORS.ink, margin: 0 }}>{t("categories.createTitle")}</h3>
          <button
            onClick={onClose}
            aria-label={t("common.close")}
            style={{ background: "transparent", border: "none", cursor: "pointer", color: COLORS.inkSoft, padding: "4px", display: "flex" }}
          >
            <X size={18} />
          </button>
        </div>
        <p style={{ fontSize: "13px", color: COLORS.inkSoft, margin: "0 0 14px" }}>{t("categories.createHint")}</p>
        <div style={{ display: "flex", gap: "8px" }}>
          <input
            ref={inputRef}
            type="text"
            value={name}
            maxLength={CATEGORY_NAME_MAX + 10}
            onChange={(e) => {
              setName(e.target.value);
              if (error) setError("");
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submit();
              }
            }}
            placeholder={t("categories.placeholder")}
            style={{
              flex: 1,
              minWidth: 0,
              borderRadius: "8px",
              border: `1px solid ${COLORS.line}`,
              background: COLORS.paper,
              color: COLORS.ink,
              padding: "10px 12px",
              fontSize: "14px",
              outline: "none",
            }}
          />
          <button
            onClick={submit}
            disabled={busy || !name.trim()}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "6px",
              padding: "10px 14px",
              borderRadius: "8px",
              fontSize: "13px",
              fontWeight: 700,
              background: COLORS.mustard,
              color: COLORS.forestDark,
              border: "none",
              cursor: busy || !name.trim() ? "default" : "pointer",
              opacity: busy || !name.trim() ? 0.6 : 1,
              flexShrink: 0,
            }}
          >
            {busy ? <Loader2 size={14} className="spin" /> : <Plus size={14} />}
            {t("categories.create")}
          </button>
        </div>
        {error && <div style={{ fontSize: "12px", color: COLORS.danger, marginTop: "8px" }}>{error}</div>}

        {customCategories.length > 0 && (
          <div style={{ marginTop: "18px" }}>
            <div style={{ fontSize: "11px", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.05em", color: COLORS.inkSoft, marginBottom: "8px" }}>
              {t("categories.mine")}
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              {customCategories.map((cat) => {
                const count = recipeCountOf(cat);
                return (
                  <div
                    key={cat.id}
                    style={{ display: "flex", alignItems: "center", gap: "8px", padding: "8px 10px", borderRadius: "8px", border: `1px solid ${COLORS.line}`, background: COLORS.paper }}
                  >
                    <span style={{ flex: 1, minWidth: 0, fontSize: "13px", fontWeight: 600, color: COLORS.ink, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {/* Uygulama dilindeki gösterim (asıl ad ve kimlik değişmez). */}
                      {labelOf({ fixed: false, name: cat.name, lang: cat.lang, ref: null })}
                    </span>
                    <span style={{ fontSize: "12px", color: COLORS.inkSoft, flexShrink: 0 }}>{t("categories.recipeCount", { n: count })}</span>
                    {count === 0 && (
                      <button
                        onClick={() => remove(cat)}
                        disabled={busy}
                        aria-label={t("categories.remove", { name: cat.name })}
                        style={{ padding: "4px", background: "transparent", border: "none", cursor: busy ? "default" : "pointer", color: COLORS.inkSoft, display: "flex", flexShrink: 0 }}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
            <p style={{ fontSize: "12px", color: COLORS.inkSoft, margin: "8px 0 0" }}>{t("categories.removeHint")}</p>
          </div>
        )}
      </div>
    </div>
  );
}

function CategoryPickerModal({ onSelect, onClose }) {
  const { t, categoryLabel } = useLanguage();
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 80, display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }}>
      <div
        onClick={onClose}
        style={{ position: "absolute", inset: 0, background: "rgba(42,38,32,0.45)", backdropFilter: "blur(4px)", WebkitBackdropFilter: "blur(4px)" }}
      />
      <div
        style={{
          position: "relative",
          width: "100%",
          maxWidth: "360px",
          background: COLORS.panel,
          borderRadius: "16px",
          boxShadow: "0 8px 40px rgba(0,0,0,0.3)",
          padding: "20px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "6px" }}>
          <h3 style={{ fontFamily: SERIF, fontSize: "17px", color: COLORS.ink, margin: 0 }}>{t("categoryModal.title")}</h3>
          <button
            onClick={onClose}
            aria-label={t("common.close")}
            style={{ background: "transparent", border: "none", cursor: "pointer", color: COLORS.inkSoft, padding: "4px", display: "flex" }}
          >
            <X size={18} />
          </button>
        </div>
        <p style={{ fontSize: "13px", color: COLORS.inkSoft, margin: "0 0 14px" }}>{t("categoryModal.subtitle")}</p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
          <CategoryChips onChange={onSelect} />
        </div>
      </div>
    </div>
  );
}

function FavoritesView({ recipes, familyNameById, isRecipeLocked, onSelect, onOpenPlus }) {
  const { t } = useLanguage();
  const favorites = recipes.filter((r) => r.isFavorite);
  return (
    <div style={{ borderRadius: "14px", border: `1px solid ${COLORS.line}`, background: COLORS.panel, padding: "24px", boxShadow: CARD_SHADOW }}>
      <h2 style={{ fontFamily: SERIF, fontSize: "20px", color: COLORS.ink, margin: "0 0 4px", display: "flex", alignItems: "center", gap: "8px" }}>
        <Star size={19} color={COLORS.mustard} fill={COLORS.mustard} />
        {t("favorites.title")}
      </h2>
      <p style={{ fontSize: "14px", color: COLORS.inkSoft, margin: "0 0 16px" }}>{t("favorites.subtitle")}</p>
      {favorites.length === 0 ? (
        <p style={{ fontSize: "14px", color: COLORS.inkSoft, margin: 0 }}>{t("favorites.empty")}</p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          {favorites.map((r) => {
            const locked = !!isRecipeLocked?.(r);
            return (
              <button
                key={r.id}
                onClick={() => (locked ? onOpenPlus?.() : onSelect(r.id))}
                aria-label={locked ? `${r.title || t("common.untitledRecipe")} — ${t("recipe.locked")}` : undefined}
                style={{
                  position: "relative",
                  overflow: "hidden",
                  textAlign: "left",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "12px",
                  padding: "12px 14px",
                  borderRadius: "10px",
                  border: `1px solid ${COLORS.line}`,
                  background: COLORS.paper,
                  cursor: "pointer",
                }}
              >
                {locked && <LockedOverlay size={22} />}
                <span style={{ fontFamily: SERIF, fontSize: "15px", color: COLORS.ink }}>{r.title || t("common.untitledRecipe")}</span>
                <span style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12px", color: COLORS.inkSoft, flexShrink: 0 }}>
                  <span>{scopeLabels(r, familyNameById, t).join(" + ")}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// Doğrulanmış bir aile kartı (Grup 4): davet kodu, üyeler (görünen adla,
// e-posta yok), sahip işlemleri (çıkar / sahip yap / kodu yenile / sil) ve
// ayrılma. Riskli her işlem satır içi onay ister; sunucu yetkiyi ayrıca
// doğrular (arayüz yalnızca kolaylık).
function FamilyCard({ family: f, currentUid, busy, setBusy, onReload, onChange = (action) => action(), importState, onImport, onOpenPlus, plusInfo, onAttachPlan }) {
  const { t } = useLanguage();
  const [confirm, setConfirm] = useState(null); // { type, uid?, name? }
  const [openMember, setOpenMember] = useState(null);
  const [newOwner, setNewOwner] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef(null);
  useEffect(() => () => clearTimeout(copiedTimer.current), []);

  const isOwner = f.ownerUid === currentUid;
  // Plus kapalı (Grup 4): üyeliğini ve üyeleri görür, yalnızca ayrılabilir.
  // Yönetim (çıkar, sahip yap, kod, sil) Plus açılınca geri gelir; sunucu da
  // aynı kuralı uygular (403 family_locked).
  const locked = f.membership === "locked" || !!f.locked;
  const manage = isOwner && !locked;
  const others = f.members.filter((m) => m.uid !== currentUid);
  // Ailede yalnızca bu kullanıcı var: "Aileden Ayrıl" aileyi siler (açık onayla).
  const lastMember = others.length === 0;
  const me = f.members.find((m) => m.uid === currentUid);
  const memberLabel = (m) => m.name || (m.isAnonymous ? t("families.guestUser") : t("families.unnamedMember"));
  const planMine = !!f.plan?.mine;
  // Aile planım var ama bu ailede kullanılmıyor: buraya bağlanabilir.
  const canAttachPlan = manage && !f.plan && plusInfo?.source === "own" && plusInfo.plan === "family";
  const overSeats = f.members.some((m) => m.overSeats);
  const legacyCode = typeof f.inviteCode === "string" && f.inviteCode.length === 6;

  // Açık onay / üye menüsü, başka cihazdaki bir değişiklik (çıkarma, devir,
  // ayrılma, kilit) yüzünden anlamını yitirirse kapatılır ve kısa bir not
  // gösterilir: ör. "Ayrıl" onayı açıkken son diğer üye ayrılırsa düğme
  // sessizce "Ayrıl ve Aileyi Sil"e dönüşmesin. Yazılan metinler (aile adı,
  // davet kodu) bu kartta değil, etkilenmez.
  const stateSig = `${f.ownerUid}|${locked ? 1 : 0}|${f.members.map((m) => m.uid).join(",")}`;
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (busy) return;
    if (confirm && confirm.sig !== stateSig) {
      setConfirm(null);
      setNotice(t("families.changedElsewhere"));
    }
    if (openMember && (!manage || !f.members.some((m) => m.uid === openMember))) setOpenMember(null);
    if (newOwner && !others.some((m) => m.uid === newOwner)) setNewOwner(others[0]?.uid || "");
  }, [stateSig, busy]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (action) => {
    setError("");
    setBusy(true);
    try {
      await onChange(action);
      setConfirm(null);
      setOpenMember(null);
      await onReload();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const ask = (next) => {
    setError("");
    setNotice("");
    setConfirm({ ...next, sig: stateSig });
    if (next.type === "leave" && isOwner) setNewOwner(others[0]?.uid || "");
  };

  const copyCode = () => {
    navigator.clipboard?.writeText(formatInviteCode(f.inviteCode)).then(
      () => {
        setCopied(true);
        clearTimeout(copiedTimer.current);
        copiedTimer.current = setTimeout(() => setCopied(false), 1500);
      },
      () => {}
    );
  };

  const linkButton = (color) => ({
    fontSize: "12px",
    fontWeight: 600,
    color,
    background: "transparent",
    border: "none",
    cursor: "pointer",
    padding: "6px 4px",
    minHeight: "32px",
  });
  const solidButton = (bg, fg = "#fff") => ({
    fontSize: "13px",
    fontWeight: 700,
    color: fg,
    background: bg,
    border: "none",
    borderRadius: "8px",
    padding: "8px 14px",
    cursor: "pointer",
    minHeight: "36px",
  });

  const confirmText = () => {
    if (!confirm) return "";
    if (confirm.type === "rotate") return t("families.confirmRotate");
    if (confirm.type === "remove") return t("families.confirmRemove", { name: confirm.name });
    if (confirm.type === "transfer") return t("families.confirmTransfer", { name: confirm.name });
    if (confirm.type === "planMove") return t("families.confirmPlanMove");
    if (confirm.type === "leave" && planMine && !lastMember) return `${t("families.confirmLeavePlan")} ${t("families.confirmLeaveOwner")}`;
    if (confirm.type === "leave") return lastMember ? t("families.confirmLeaveLast") : isOwner ? t("families.confirmLeaveOwner") : t("families.confirmLeave");
    if (confirm.type === "delete") return t("families.confirmDeleteFamily");
    return "";
  };
  const confirmYes = {
    rotate: { label: t("families.confirmRotateYes"), color: COLORS.forest, act: () => rotateFamilyCode(f.id) },
    remove: { label: t("families.confirmRemoveYes"), color: COLORS.danger, act: () => removeFamilyMember(f.id, confirm?.uid) },
    transfer: { label: t("families.confirmTransferYes"), color: COLORS.forest, act: () => transferFamilyOwnership(f.id, confirm?.uid) },
    leave: lastMember
      ? { label: t("families.confirmLeaveLastYes"), color: COLORS.danger, act: () => leaveFamily(f.id, undefined, { confirmDeleteFamily: true, confirmPlanDetach: planMine }) }
      : { label: t("families.confirmLeaveYes"), color: COLORS.danger, act: () => leaveFamily(f.id, isOwner ? newOwner : undefined, { confirmPlanDetach: planMine }) },
    planMove: { label: t("families.confirmPlanMoveYes"), color: COLORS.forest, act: () => onAttachPlan(f.id) },
    delete: { label: t("families.confirmDeleteYes"), color: COLORS.danger, act: () => deleteFamily(f.id) },
  };

  const confirmBox = (
    <div
      role="alertdialog"
      aria-live="polite"
      style={{ marginTop: "12px", padding: "12px", borderRadius: "10px", background: "#F7F1E3", border: `1px solid ${COLORS.line}` }}
    >
      <p style={{ fontSize: "13px", color: COLORS.ink, margin: "0 0 10px", lineHeight: 1.45 }}>{confirmText()}</p>
      {confirm?.type === "leave" && isOwner && !lastMember && (
        <select
          value={newOwner}
          onChange={(e) => setNewOwner(e.target.value)}
          aria-label={t("families.confirmLeaveOwner")}
          style={{ width: "100%", marginBottom: "10px", padding: "8px 10px", borderRadius: "8px", border: `1px solid ${COLORS.line}`, background: COLORS.panel, color: COLORS.ink, fontSize: "14px" }}
        >
          {others.map((m) => (
            <option key={m.uid} value={m.uid}>
              {memberLabel(m)}
            </option>
          ))}
        </select>
      )}
      <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end", flexWrap: "wrap" }}>
        <button onClick={() => setConfirm(null)} disabled={busy} style={linkButton(COLORS.inkSoft)}>
          {t("common.cancel")}
        </button>
        {confirm && (
          <button onClick={() => run(confirmYes[confirm.type].act)} disabled={busy} style={{ ...solidButton(confirmYes[confirm.type].color), opacity: busy ? 0.6 : 1 }}>
            {busy ? <Loader2 size={14} className="spin" /> : confirmYes[confirm.type].label}
          </button>
        )}
      </div>
    </div>
  );

  return (
    <div style={{ borderRadius: "14px", border: `1px solid ${COLORS.line}`, background: COLORS.panel, padding: "20px", boxShadow: CARD_SHADOW }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", marginBottom: "12px" }}>
        <h3 style={{ fontFamily: SERIF, fontSize: "18px", color: COLORS.ink, margin: 0, minWidth: 0, overflowWrap: "anywhere" }}>{f.name}</h3>
        {locked && (
          <span style={{ display: "inline-flex", alignItems: "center", gap: "4px", fontSize: "11px", fontWeight: 700, color: COLORS.mustardDark, background: "#F6ECD4", borderRadius: "999px", padding: "3px 8px", flexShrink: 0 }}>
            <Lock size={12} /> {t("families.lockedBadge")}
          </span>
        )}
      </div>

      {locked && (
        <div style={{ padding: "12px", borderRadius: "10px", background: "#F7F1E3", border: `1px solid ${COLORS.line}`, marginBottom: "4px" }}>
          <p style={{ fontSize: "13px", color: COLORS.ink, margin: "0 0 10px", lineHeight: 1.45 }}>{t("families.lockedBody")}</p>
          <button onClick={onOpenPlus} style={{ ...solidButton(COLORS.mustard, COLORS.forestDark) }}>
            {t("families.reviewPlus")}
          </button>
        </div>
      )}

      {f.plan && (
        <div style={{ margin: "0 0 14px", fontSize: "13px", color: COLORS.ink, lineHeight: 1.45 }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontWeight: 700, color: COLORS.forestDark }}>
            <Crown size={14} color={COLORS.mustardDark} /> {t("families.planBadge", { used: f.members.length, seats: f.plan.seats })}
          </span>
          {planMine && f.members.length >= f.plan.seats && (
            <div style={{ marginTop: "6px" }}>
              <p style={{ margin: "0 0 4px", color: COLORS.inkSoft }}>{overSeats ? t("families.overSeatsHint") : t("families.planFull")}</p>
              <button onClick={onOpenPlus} style={{ ...linkButton(COLORS.forest), paddingLeft: 0 }}>
                {t("families.increaseSeats")}
              </button>
            </div>
          )}
        </div>
      )}
      {canAttachPlan && (
        <div style={{ margin: "0 0 14px" }}>
          <button
            onClick={() => (plusInfo.needsFamily ? run(() => onAttachPlan(f.id)) : ask({ type: "planMove" }))}
            disabled={busy}
            style={solidButton(COLORS.mustard, COLORS.forestDark)}
          >
            {t("families.planUseHere")}
          </button>
          {confirm?.type === "planMove" && confirmBox}
        </div>
      )}

      {!locked && (
      <>
      <div style={{ fontSize: "12px", color: COLORS.inkSoft, marginBottom: "6px" }}>{t("families.inviteCode")}</div>
      <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
        <code style={{ fontSize: "15px", fontWeight: 700, letterSpacing: "0.06em", color: COLORS.forestDark, background: "#EFE9D8", padding: "5px 10px", borderRadius: "6px" }}>
          {formatInviteCode(f.inviteCode)}
        </code>
        <button onClick={copyCode} aria-label={t("families.copyCode")} style={{ ...linkButton(COLORS.inkSoft), display: "inline-flex", alignItems: "center", gap: "4px" }}>
          {copied ? <Check size={14} /> : <Copy size={14} />}
          {copied && <span>{t("families.codeCopied")}</span>}
        </button>
        {manage && (
          <button onClick={() => ask({ type: "rotate" })} disabled={busy} style={{ ...linkButton(COLORS.forest), display: "inline-flex", alignItems: "center", gap: "4px", marginLeft: "auto" }}>
            <RefreshCw size={13} /> {t("families.rotateCode")}
          </button>
        )}
      </div>
      {manage && legacyCode && <p style={{ fontSize: "12px", color: COLORS.mustardDark, margin: "6px 0 0" }}>{t("families.legacyCodeHint")}</p>}
      {confirm?.type === "rotate" && confirmBox}
      </>
      )}

      <div style={{ fontSize: "12px", fontWeight: 700, letterSpacing: "0.04em", textTransform: "uppercase", color: COLORS.inkSoft, margin: "18px 0 6px" }}>
        {t("families.membersTitle", { count: f.members.length })}
      </div>
      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {f.members.map((m) => {
          const self = m.uid === currentUid;
          const canManage = manage && !self;
          const open = openMember === m.uid;
          const rowConfirm = confirm && (confirm.type === "remove" || confirm.type === "transfer") && confirm.uid === m.uid;
          return (
            <li key={m.uid} style={{ borderTop: `1px solid ${COLORS.line}`, padding: "8px 0" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", minHeight: "32px" }}>
                <span style={{ flex: 1, minWidth: 0, fontSize: "14px", color: m.name ? COLORS.ink : COLORS.inkSoft, overflowWrap: "anywhere" }}>
                  {memberLabel(m)}
                  {m.isOwner && <span style={{ color: COLORS.mustardDark, fontWeight: 600 }}>{t("families.ownerSuffix")}</span>}
                  {self && <span style={{ color: COLORS.inkSoft }}>{t("families.youSuffix")}</span>}
                  {m.overSeats && <span style={{ color: COLORS.danger, fontSize: "12px" }}> · {t("families.overSeats")}</span>}
                </span>
                {canManage && (
                  <button
                    onClick={() => {
                      setOpenMember(open ? null : m.uid);
                      if (rowConfirm) setConfirm(null);
                    }}
                    aria-label={t("families.memberActions")}
                    aria-expanded={open}
                    style={{ ...linkButton(COLORS.inkSoft), display: "flex", alignItems: "center", minWidth: "32px", justifyContent: "center" }}
                  >
                    <MoreHorizontal size={18} />
                  </button>
                )}
              </div>
              {canManage && open && !rowConfirm && (
                <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end", paddingTop: "4px" }}>
                  {!planMine && (
                    <button onClick={() => ask({ type: "transfer", uid: m.uid, name: memberLabel(m) })} disabled={busy} style={linkButton(COLORS.forest)}>
                      {t("families.makeOwner")}
                    </button>
                  )}
                  <button onClick={() => ask({ type: "remove", uid: m.uid, name: memberLabel(m) })} disabled={busy} style={linkButton(COLORS.danger)}>
                    {t("families.removeMember")}
                  </button>
                </div>
              )}
              {rowConfirm && confirmBox}
            </li>
          );
        })}
      </ul>
      {me && !me.name && <p style={{ fontSize: "12px", color: COLORS.inkSoft, margin: "8px 0 0" }}>{t("families.setNameHint")}</p>}

      {!locked && (
      <>
      <button
        onClick={() => onImport(f.id)}
        disabled={importState === "checking"}
        style={{ marginTop: "16px", fontSize: "12px", color: COLORS.forest, background: "transparent", border: `1px solid ${COLORS.forest}`, borderRadius: "8px", padding: "6px 10px", cursor: "pointer" }}
      >
        {importState === "checking" ? t("common.checking") : t("families.importButton")}
      </button>
      {importState && typeof importState === "object" && <LegacyImportResult results={importState} />}
      {importState === "hata" && <div style={{ fontSize: "12px", color: COLORS.danger, marginTop: "6px" }}>{t("families.importFailed")}</div>}
      {importState === "none" && <div style={{ fontSize: "12px", color: COLORS.inkSoft, marginTop: "6px" }}>{t("families.legacyNotEligible")}</div>}
      </>
      )}

      <div style={{ display: "flex", justifyContent: manage ? "space-between" : "flex-end", alignItems: "center", gap: "8px", marginTop: "14px", paddingTop: "10px", borderTop: `1px solid ${COLORS.line}` }}>
        <button onClick={() => ask({ type: "leave" })} disabled={busy} style={linkButton(COLORS.danger)}>
          {t("families.leaveFamily")}
        </button>
        {manage && (
          <button onClick={() => ask({ type: "delete" })} disabled={busy} style={{ ...linkButton(COLORS.danger), display: "inline-flex", alignItems: "center", gap: "4px" }}>
            <Trash2 size={13} /> {t("families.deleteFamily")}
          </button>
        )}
      </div>
      {(confirm?.type === "leave" || confirm?.type === "delete") && confirmBox}

      {notice && !error && (
        <div role="status" style={{ display: "flex", alignItems: "flex-start", gap: "8px", fontSize: "13px", padding: "10px 12px", borderRadius: "8px", background: "#F7F1E3", color: COLORS.ink, marginTop: "12px" }}>
          <AlertCircle size={14} style={{ marginTop: "2px", flexShrink: 0, color: COLORS.mustardDark }} />
          <span>{notice}</span>
        </div>
      )}
      {error && (
        <div style={{ display: "flex", alignItems: "flex-start", gap: "8px", fontSize: "13px", padding: "10px 12px", borderRadius: "8px", background: "#F5E4E0", color: COLORS.danger, marginTop: "12px" }}>
          <AlertCircle size={14} style={{ marginTop: "2px", flexShrink: 0 }} />
          <span>{error}</span>
        </div>
      )}
    </div>
  );
}

function FamiliesView({ isPlus, families, unverifiedFamilies = [], lockedFamilies = [], personName, currentUid, onReload, onChange = (action) => action(), onOpenPlus, onImportFamily, plusInfo, onAttachPlan }) {
  const { t } = useLanguage();
  const [nameDraft, setNameDraft] = useState("");
  const [codeDraft, setCodeDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [importState, setImportState] = useState({});
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  // Bütün hook'lar aşağıdaki erken dönüşten ÖNCE: Plus bilgisi sonradan
  // yüklenince hook sırası değişmemeli.
  const [repairCodes, setRepairCodes] = useState({});

  const atLimit = families.length + lockedFamilies.length + unverifiedFamilies.length >= MAX_FAMILIES;

  // Onarım: geçerli davet koduyla yeniden katılmak eksik üyelik kaydını tamamlar.
  const handleRepair = async (familyId) => {
    setError("");
    const code = (repairCodes[familyId] || "").trim();
    if (!code) {
      setError(t("families.errorCodeRequired"));
      return;
    }
    setBusy(true);
    try {
      await onChange(() => joinFamily(code, personName));
      setRepairCodes((prev) => ({ ...prev, [familyId]: "" }));
      await onReload();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const inputStyle = {
    flex: 1,
    minWidth: 0,
    borderRadius: "8px",
    border: `1px solid ${COLORS.line}`,
    background: COLORS.paper,
    color: COLORS.ink,
    padding: "10px 12px",
    fontSize: "14px",
    outline: "none",
    boxSizing: "border-box",
  };

  const handleCreate = async () => {
    setError("");
    if (!nameDraft.trim()) {
      setError(t("families.errorNameRequired"));
      return;
    }
    setBusy(true);
    try {
      await onChange(() => createFamily(nameDraft.trim(), personName));
      setNameDraft("");
      await onReload();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const handleJoin = async () => {
    setError("");
    if (!codeDraft.trim()) {
      setError(t("families.errorCodeRequired"));
      return;
    }
    setBusy(true);
    try {
      await onChange(() => joinFamily(codeDraft.trim(), personName));
      setCodeDraft("");
      await onReload();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const handleLeave = async (familyId) => {
    setBusy(true);
    try {
      await onChange(() => leaveFamily(familyId));
      await onReload();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (familyId) => {
    setBusy(true);
    try {
      await onChange(() => deleteFamily(familyId));
      setConfirmDeleteId(null);
      await onReload();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async (familyId) => {
    setImportState((prev) => ({ ...prev, [familyId]: "checking" }));
    try {
      const results = await importLegacyInto(familyId);
      await onImportFamily(familyId);
      setImportState((prev) => ({ ...prev, [familyId]: results }));
    } catch (e) {
      setImportState((prev) => ({ ...prev, [familyId]: e.code === "legacy_not_eligible" ? "none" : "hata" }));
    }
  };

  // Plus'sız kullanıcı da davet koduyla katılabilir: aile planı olan ailede Plus'ı reis öder.
  const joinFreeCard = (
    <div style={{ borderRadius: "14px", border: `1px solid ${COLORS.line}`, background: COLORS.panel, padding: "24px", boxShadow: CARD_SHADOW }}>
      <h3 style={{ fontFamily: SERIF, fontSize: "17px", color: COLORS.ink, margin: "0 0 4px" }}>{t("families.joinFreeTitle")}</h3>
      <p style={{ fontSize: "13px", color: COLORS.inkSoft, margin: "0 0 12px" }}>{t("families.joinFreeBody")}</p>
      <div style={{ display: "flex", gap: "8px" }}>
        <input
          value={codeDraft}
          onChange={(e) => setCodeDraft(e.target.value.toUpperCase())}
          placeholder={t("families.codePlaceholder")}
          aria-label={t("families.codePlaceholder")}
          maxLength={16}
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          style={inputStyle}
        />
        <button
          onClick={handleJoin}
          disabled={busy}
          style={{ padding: "10px 16px", borderRadius: "8px", fontWeight: 700, background: COLORS.forest, color: "#F3EFE6", border: "none", cursor: "pointer", flexShrink: 0 }}
        >
          {t("families.join")}
        </button>
      </div>
      {error && (
        <div role="alert" style={{ fontSize: "13px", padding: "10px 12px", borderRadius: "8px", background: "#F5E4E0", color: COLORS.danger, marginTop: "12px" }}>
          {error}
        </div>
      )}
    </div>
  );
  const ownedCount = families.filter((f) => f.ownerUid === currentUid).length;

  // Plus kapatılmış ama hâlâ üyesi olduğu aileler varsa (ör. Plus'ı kapattı), onları
  // görüp ayrılabilsin diye upsell sadece hiç ailesi yoksa tam ekran gösteriliyor.
  // Doğrulanamayan aile de sayılır: ondan da ayrılabilmeli.
  if (!isPlus && families.length === 0 && unverifiedFamilies.length === 0 && lockedFamilies.length === 0) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
      <div style={{ borderRadius: "14px", border: `1px solid ${COLORS.line}`, background: COLORS.panel, padding: "28px", boxShadow: CARD_SHADOW, textAlign: "center" }}>
        <Users size={26} color={COLORS.forest} style={{ marginBottom: "10px" }} />
        <h2 style={{ fontFamily: SERIF, fontSize: "18px", color: COLORS.ink, margin: "0 0 8px" }}>{t("families.plusOnlyTitle")}</h2>
        <p style={{ fontSize: "14px", color: COLORS.inkSoft, margin: "0 0 16px" }}>
          {t("families.plusOnlyBody")}
        </p>
        <button
          onClick={onOpenPlus}
          style={{ padding: "10px 18px", borderRadius: "8px", fontWeight: 700, background: COLORS.mustard, color: COLORS.forestDark, border: "none", cursor: "pointer" }}
        >
          {t("families.reviewPlus")}
        </button>
      </div>
      {joinFreeCard}
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
      {/* Plus'sızken "Yeni Aile" paneli (hata kutusunun asıl yeri) görünmez;
          ayrılma / onarım hataları kaybolmasın. */}
      {plusInfo?.needsFamily && (
        <div role="status" style={{ fontSize: "14px", lineHeight: 1.45, padding: "12px 14px", borderRadius: "12px", background: "#F6ECD4", color: COLORS.ink }}>
          {t(ownedCount > 0 ? "families.planChoose" : atLimit ? "families.errorPlanNoRoom" : "families.planNoFamily")}
        </div>
      )}
      {error && !isPlus && atLimit && (
        <div role="alert" style={{ display: "flex", alignItems: "flex-start", gap: "8px", fontSize: "13px", padding: "10px 12px", borderRadius: "8px", background: "#F5E4E0", color: COLORS.danger }}>
          <AlertCircle size={14} style={{ marginTop: "2px", flexShrink: 0 }} />
          <span>{error}</span>
        </div>
      )}
      {unverifiedFamilies.map((f) => {
        const deleting = f.membership === "deleting";
        const canFinishDelete = deleting && f.ownerUid === currentUid;
        return (
        <div key={f.id} style={{ borderRadius: "14px", border: `1px solid ${COLORS.line}`, background: COLORS.panel, padding: "24px", boxShadow: CARD_SHADOW }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "8px" }}>
            <h3 style={{ fontFamily: SERIF, fontSize: "18px", color: COLORS.ink, margin: 0 }}>{f.name}</h3>
            <button
              onClick={() => (canFinishDelete ? handleDelete(f.id) : handleLeave(f.id))}
              disabled={busy}
              style={{ fontSize: "12px", color: COLORS.danger, background: "transparent", border: "none", cursor: "pointer" }}
            >
              {canFinishDelete ? t("families.finishDelete") : t("families.leaveFamily")}
            </button>
          </div>
          <p style={{ fontSize: "13px", color: COLORS.inkSoft, margin: deleting ? 0 : "0 0 12px" }}>
            {deleting ? t("families.familyDeleting") : t("families.membershipUnverified")}
          </p>
          {!deleting && (
          <div style={{ display: "flex", gap: "8px" }}>
            <input
              value={repairCodes[f.id] || ""}
              onChange={(e) => setRepairCodes((prev) => ({ ...prev, [f.id]: e.target.value.toUpperCase() }))}
              placeholder={t("families.codePlaceholder")}
              style={{ flex: 1, minWidth: 0, fontSize: "14px", padding: "8px 10px", borderRadius: "8px", border: `1px solid ${COLORS.line}`, background: COLORS.paper, color: COLORS.ink }}
            />
            <button
              onClick={() => handleRepair(f.id)}
              disabled={busy}
              style={{ fontSize: "13px", color: "#fff", background: COLORS.forest, border: "none", borderRadius: "8px", padding: "8px 14px", cursor: "pointer" }}
            >
              {t("families.rejoin")}
            </button>
          </div>
          )}
        </div>
        );
      })}
      {[...families, ...lockedFamilies].map((f) => (
        <FamilyCard
          key={f.id}
          family={f}
          currentUid={currentUid}
          busy={busy}
          setBusy={setBusy}
          onReload={onReload}
          onChange={onChange}
          importState={importState[f.id]}
          onImport={handleImport}
          onOpenPlus={onOpenPlus}
          plusInfo={plusInfo}
          onAttachPlan={onAttachPlan}
        />
      ))}

      {!isPlus && !atLimit && joinFreeCard}

      {!isPlus && lockedFamilies.length === 0 && (
        <div style={{ borderRadius: "14px", border: `1px dashed ${COLORS.mustard}`, background: COLORS.panel, padding: "20px", textAlign: "center" }}>
          <p style={{ fontSize: "13px", color: COLORS.inkSoft, margin: "0 0 10px" }}>
            {t("families.plusOffHint")}
          </p>
          <button
            onClick={onOpenPlus}
            style={{ padding: "8px 14px", borderRadius: "8px", fontWeight: 700, fontSize: "13px", background: COLORS.mustard, color: COLORS.forestDark, border: "none", cursor: "pointer" }}
          >
            {t("families.reviewPlus")}
          </button>
        </div>
      )}

      {isPlus && (
      <div style={{ borderRadius: "14px", border: `1px solid ${COLORS.line}`, background: COLORS.panel, padding: "24px", boxShadow: CARD_SHADOW }}>
        <h3 style={{ fontFamily: SERIF, fontSize: "17px", color: COLORS.ink, margin: "0 0 4px" }}>{t("families.newFamilyTitle")}</h3>
        <p style={{ fontSize: "13px", color: COLORS.inkSoft, margin: "0 0 12px" }}>
          {t("families.maxHint", { max: MAX_FAMILIES })}{atLimit ? t("families.atLimitSuffix") : t("families.notAtLimitSuffix")}
        </p>

        <div style={{ display: "flex", gap: "8px", marginBottom: "12px" }}>
          <input
            value={nameDraft}
            onChange={(e) => setNameDraft(e.target.value)}
            placeholder={t("families.namePlaceholder")}
            style={inputStyle}
            disabled={atLimit}
          />
          <button
            onClick={handleCreate}
            disabled={busy || atLimit}
            style={{
              padding: "10px 16px",
              borderRadius: "8px",
              fontWeight: 700,
              background: COLORS.mustard,
              color: COLORS.forestDark,
              border: "none",
              cursor: "pointer",
              opacity: atLimit ? 0.5 : 1,
              flexShrink: 0,
            }}
          >
            {t("families.create")}
          </button>
        </div>

        <div style={{ display: "flex", gap: "8px" }}>
          <input
            value={codeDraft}
            onChange={(e) => setCodeDraft(e.target.value.toUpperCase())}
            placeholder={t("families.codePlaceholder")}
            maxLength={16}
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            style={inputStyle}
            disabled={atLimit}
          />
          <button
            onClick={handleJoin}
            disabled={busy || atLimit}
            style={{
              padding: "10px 16px",
              borderRadius: "8px",
              fontWeight: 700,
              background: COLORS.forest,
              color: "#F3EFE6",
              border: "none",
              cursor: "pointer",
              opacity: atLimit ? 0.5 : 1,
              flexShrink: 0,
            }}
          >
            {t("families.join")}
          </button>
        </div>

        {error && (
          <div
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: "8px",
              fontSize: "13px",
              padding: "10px 12px",
              borderRadius: "8px",
              background: "#F5E4E0",
              color: COLORS.danger,
              marginTop: "12px",
            }}
          >
            <AlertCircle size={14} style={{ marginTop: "2px", flexShrink: 0 }} />
            <span>{error}</span>
          </div>
        )}
      </div>
      )}
    </div>
  );
}

// Plus satın alma modalı. Plan seçimi ve Google Play satın alması
// PlusPlans.jsx'te; Plus'ı yalnızca sunucu açar (bkz. api/_lib/subscription.js).
// Kilitli tarif kartına dokununca, yan menüdeki "Plus"tan, ücretsiz limit
// penceresinden ve Aileler'den açılır (modalView === "plus"). Kapanış:
// X, karartılmış alana dokunma, Android geri tuşu, Escape — hepsi App'teki
// closeModal() ile aynı yoldan (çıkış animasyonu SCREEN_EXIT_MS).
const PLUS_SHEET_IN_MS = 280;
// Adım geçişi: eski adım kısa bir kayma ile söner, yenisi karşı yönden gelir;
// Pencerenin boyu da yumuşakça değişir: yeni yükseklik hemen uygulanır, fark
// transform ile kapatılır. Yüksekliği canlandırmak her karede yeniden dizilim
// ve çizim ister, telefonda takılır; transform/opacity istemez.
const PLUS_STEP_OUT_MS = 130;
const PLUS_STEP_IN_MS = 260;

// Plus avantaj kartındaki iki renkli ikonlar. Geometri Lucide'ın NotebookPen,
// LockKeyhole ve Users ikonlarıyla aynı (24×24, yuvarlak uç/birleşim); parçalar
// iki katmana ayrılıyor: ana çizgiler COLORS.forest, vurgu COLORS.mustard.
const PLUS_DUO_ICONS = {
  notebookPen: {
    primary: [
      ["path", { d: "M13.4 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7.4" }],
      ["path", { d: "M2 6h4" }],
      ["path", { d: "M2 10h4" }],
      ["path", { d: "M2 14h4" }],
      ["path", { d: "M2 18h4" }],
    ],
    accent: [
      // kalem
      ["path", { d: "M21.378 5.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z" }],
    ],
  },
  lockKeyhole: {
    primary: [
      ["rect", { x: "3", y: "10", width: "18", height: "12", rx: "2" }],
      ["path", { d: "M7 10V7a5 5 0 0 1 10 0v3" }],
    ],
    accent: [
      // anahtar deliği: dolu daire + kısa çubuk (Lucide'daki r=1 noktadan belirgin)
      ["circle", { cx: "12", cy: "15.2", r: "1.4", fill: "currentColor", strokeWidth: 1.2 }],
      ["path", { d: "M12 16.6v2" }],
    ],
  },
  users: {
    primary: [
      // öndeki kişi
      ["path", { d: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" }],
      ["circle", { cx: "9", cy: "7", r: "4" }],
    ],
    accent: [
      // arkadaki (ikinci) kişi
      ["path", { d: "M22 21v-2a4 4 0 0 0-3-3.87" }],
      ["path", { d: "M16 3.13a4 4 0 0 1 0 7.75" }],
    ],
  },
};

// Plus üst ikonu: hazır PNG (public/tarif-kutusu-plus-sef-sapkasi.png, 205×178,
// şapka + iki yıldız tek görselde, şeffaf zemin). Şapka gövdesi görselin içinde
// x = 3–171 px aralığında (merkez 87); görselin merkezi 102,5. Görsel kendi
// genişliğinin (102,5 − 87) / 205 = %7,56'sı kadar sağa kaydırılınca şapka
// gövdesinin merkezi kapsayıcının (= sheet'in) merkezine oturur. Yıldızlar bu
// hesaba katılmıyor; oran yüzde olduğu için her boyutta geçerli.
const PLUS_HERO_IMAGE = "/tarif-kutusu-plus-sef-sapkasi.png";
const PLUS_HERO_ASPECT = 178 / 205;
const PLUS_HERO_HAT_CENTER_SHIFT = "7.561%";

function PlusDuoIcon({ name, size = 24, strokeWidth = 1.8, primary = COLORS.forest }) {
  const icon = PLUS_DUO_ICONS[name];
  const layer = (nodes, color) => (
    <g stroke={color} style={{ color }}>
      {nodes.map(([Tag, attrs], i) => (
        <Tag key={i} {...attrs} />
      ))}
    </g>
  );
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ display: "block" }}
    >
      {layer(icon.primary, primary)}
      {layer(icon.accent, COLORS.mustard)}
    </svg>
  );
}
// Tutamaçtan sürükleyerek kapatma eşikleri: sheet yüksekliğinin %22'si kadar
// aşağı çekmek ya da ≥0,6 px/ms (600 px/sn) hızla en az 24 px aşağı fırlatmak.
const PLUS_DRAG_CLOSE_RATIO = 0.22;
const PLUS_DRAG_CLOSE_VELOCITY = 0.6;
const PLUS_DRAG_MIN_SWIPE_PX = 24;
const PLUS_DRAG_VELOCITY_WINDOW_MS = 100;
const PLUS_DRAG_SNAP_MS = 220;

function PlusModal({ closing, onClose, backRef, isPlus, plusInfo, uid, isGuest, familyMemberCount, onSync, onPurchased, onOpenAccount, onToggleTest }) {
  const { t } = useLanguage();
  const [testBusy, setTestBusy] = useState(false);
  const sheetRef = useRef(null);
  const contentRef = useRef(null);
  // Adımlar: "type" → "seats" (yalnızca aile) → "price" (bkz. PlusPlans.jsx).
  // Aile planı olan kişi doğrudan kişi sayısı adımında başlar.
  const ownPlan = plusInfo?.source === "own" ? plusInfo.plan : null;
  const [plan, setPlan] = useState(ownPlan || "individual");
  const [step, setStep] = useState(ownPlan === "family" ? "seats" : "type");
  const [phase, setPhase] = useState(""); // "", "out-fwd", "out-back", "in-fwd", "in-back"
  const [buying, setBuying] = useState(false);
  const stepTimerRef = useRef(null);
  const fromHeightRef = useRef(null);
  const resizeRef = useRef(null); // boy farkını kapatan sarmalayıcı
  const resizeAnimationRef = useRef(null);
  useEffect(() => () => clearTimeout(stepTimerRef.current), []);
  const goToStep = (next, direction = "fwd") => {
    if (stepTimerRef.current || buying) return; // geçiş ya da satın alma sürüyor
    setPhase(`out-${direction}`);
    stepTimerRef.current = setTimeout(() => {
      stepTimerRef.current = null;
      fromHeightRef.current = sheetRef.current?.offsetHeight ?? null;
      setStep(next);
      setPhase(`in-${direction}`);
      if (contentRef.current) contentRef.current.scrollTop = 0;
      // Dokunulan düğme ekrandan kalkıyor; odak diyalogda kalsın.
      sheetRef.current?.focus({ preventScroll: true });
    }, PLUS_STEP_OUT_MS);
  };
  useLayoutEffect(() => {
    const el = resizeRef.current;
    const from = fromHeightRef.current;
    fromHeightRef.current = null;
    if (!el || from == null || !el.animate || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return undefined;
    const diff = sheetRef.current.offsetHeight - from;
    if (!diff) return undefined;
    const animation = el.animate([{ transform: `translateY(${diff}px)` }, { transform: "translateY(0)" }], {
      duration: PLUS_STEP_IN_MS,
      easing: "cubic-bezier(0.22, 0.8, 0.24, 1)",
    });
    resizeAnimationRef.current = animation;
    return () => animation.cancel();
  }, [step]);
  const stepBack = previousStep(step, plan);
  useEffect(() => {
    if (!backRef) return undefined;
    backRef.current = stepBack ? () => goToStep(stepBack, "back") : null;
    return () => {
      backRef.current = null;
    };
  }, [backRef, stepBack, buying]); // eslint-disable-line react-hooks/exhaustive-deps

  // Arka plan kaymasın; açılınca odak X'e gelsin; Escape (web) kapatır.
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const previouslyFocused = document.activeElement;
    // Odak diyaloğun kendisine (X'e değil): X etrafında odak halkası açılışta görünmesin.
    sheetRef.current?.focus({ preventScroll: true });
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKey);
      if (previouslyFocused && typeof previouslyFocused.focus === "function") previouslyFocused.focus({ preventScroll: true });
    };
  }, [onClose]);

  const handleTestToggle = async () => {
    setTestBusy(true);
    try {
      await onToggleTest(!isPlus);
    } finally {
      setTestBusy(false);
    }
  };

  // Üstteki tutamaçtan aşağı sürükleyerek kapatma. Hareket yalnızca tutamaç
  // bölgesinden başlar (touch-action: none yalnızca orada), içerik kaydırması
  // etkilenmez. Sürükleme kaydırması iç sheet'e (sheetRef) yazılır; açılış/
  // kapanış animasyonu dış sarmalayıcıda kaldığı için ikisi çakışmaz. Kapanış
  // her zamanki onClose() → closeModal() yolundan gider.
  const dragRef = useRef(null); // { pointerId, startY, dy, height, samples: [{ y, t }] }
  const setSheetOffset = (dy, animate) => {
    const el = sheetRef.current;
    if (!el) return;
    el.style.transition = animate ? `transform ${PLUS_DRAG_SNAP_MS}ms cubic-bezier(0.22, 0.8, 0.24, 1)` : "none";
    el.style.transform = dy > 0 ? `translateY(${dy}px)` : "";
  };
  const onHandlePointerDown = (e) => {
    if (closing || (e.pointerType === "mouse" && e.button !== 0)) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch (err) {
      // Yakalama desteklenmiyorsa hareket yine tutamaç üzerinde izlenir.
    }
    resizeAnimationRef.current?.cancel();
    const now = performance.now();
    dragRef.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      dy: 0,
      height: sheetRef.current?.getBoundingClientRect().height || window.innerHeight,
      samples: [{ y: e.clientY, t: now }],
    };
    setSheetOffset(0, false);
  };
  const onHandlePointerMove = (e) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    // Yukarı çekmek sheet'i başlangıç konumunun üstüne taşımaz.
    drag.dy = Math.max(0, e.clientY - drag.startY);
    const now = performance.now();
    drag.samples.push({ y: e.clientY, t: now });
    while (drag.samples.length > 2 && now - drag.samples[0].t > PLUS_DRAG_VELOCITY_WINDOW_MS) drag.samples.shift();
    setSheetOffset(drag.dy, false);
  };
  const endDrag = (e, cancelled) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    const first = drag.samples[0];
    const last = drag.samples[drag.samples.length - 1];
    const elapsed = last.t - first.t;
    const velocity = elapsed > 0 ? (last.y - first.y) / elapsed : 0; // px/ms, aşağı pozitif
    const farEnough = drag.dy >= drag.height * PLUS_DRAG_CLOSE_RATIO;
    const fastSwipe = velocity >= PLUS_DRAG_CLOSE_VELOCITY && drag.dy >= PLUS_DRAG_MIN_SWIPE_PX;
    if (!cancelled && (farEnough || fastSwipe)) {
      // Sheet bulunduğu yerden aşağı kayarak kapanır (dış sarmalayıcının çıkış animasyonu).
      onClose();
    } else {
      setSheetOffset(0, true);
    }
  };

  const benefits = [
    { icon: "notebookPen", text: t("plusModal.benefitUnlimited") },
    { icon: "lockKeyhole", text: t("plusModal.benefitUnlock") },
    { icon: "users", text: t("plusModal.benefitFamilies") },
  ];
  const linkButton = {
    background: "transparent",
    border: "none",
    padding: "6px 4px",
    fontSize: "15px",
    textDecoration: "underline",
    textUnderlineOffset: "3px",
    cursor: "pointer",
    alignSelf: "center",
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 90,
        display: "flex",
        alignItems: "flex-end",
        justifyContent: "center",
      }}
    >
      <style>{`
        @keyframes plusBackdropIn { from { opacity: 0; } to { opacity: 1; } }
        @keyframes plusBackdropOut { from { opacity: 1; } to { opacity: 0; } }
        @keyframes plusSheetIn { from { transform: translateY(105%); } to { transform: translateY(0); } }
        @keyframes plusSheetOut { from { transform: translateY(0); } to { transform: translateY(105%); } }
        .plus-backdrop-enter { animation: plusBackdropIn ${PLUS_SHEET_IN_MS}ms ease-out both; }
        .plus-backdrop-exit { animation: plusBackdropOut ${SCREEN_EXIT_MS}ms ease-in both; }
        .plus-sheet-enter { animation: plusSheetIn ${PLUS_SHEET_IN_MS}ms cubic-bezier(0.22, 0.8, 0.24, 1) both; }
        .plus-sheet-exit { animation: plusSheetOut ${SCREEN_EXIT_MS}ms ease-in both; }
        @keyframes plusStepInFwd { from { opacity: 0; transform: translateX(36px); } to { opacity: 1; transform: none; } }
        @keyframes plusStepInBack { from { opacity: 0; transform: translateX(-36px); } to { opacity: 1; transform: none; } }
        @keyframes plusStepOutFwd { from { opacity: 1; transform: none; } to { opacity: 0; transform: translateX(-28px); } }
        @keyframes plusStepOutBack { from { opacity: 1; transform: none; } to { opacity: 0; transform: translateX(28px); } }
        @keyframes plusFade { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
        @keyframes plusPop { 0% { opacity: 0.3; transform: scale(0.8); } 60% { opacity: 1; transform: scale(1.07); } 100% { transform: scale(1); } }
        .plus-step-in-fwd { animation: plusStepInFwd ${PLUS_STEP_IN_MS}ms cubic-bezier(0.22, 0.8, 0.24, 1) both; }
        .plus-step-in-back { animation: plusStepInBack ${PLUS_STEP_IN_MS}ms cubic-bezier(0.22, 0.8, 0.24, 1) both; }
        .plus-step-out-fwd { animation: plusStepOutFwd ${PLUS_STEP_OUT_MS}ms ease-in both; pointer-events: none; }
        .plus-step-out-back { animation: plusStepOutBack ${PLUS_STEP_OUT_MS}ms ease-in both; pointer-events: none; }
        .plus-fade { animation: plusFade 220ms ease-out both; }
        .plus-pop { animation: plusPop 220ms ease-out both; }
        .plus-seat { transition: background 200ms ease, color 200ms ease, box-shadow 200ms ease, transform 200ms ease; }
        .plus-plan-btn { transition: background 180ms ease, box-shadow 180ms ease, transform 120ms ease; }
        .plus-cta { transition: opacity 180ms ease, transform 120ms ease; }
        .plus-plan-btn:active:not(:disabled), .plus-cta:active:not(:disabled) { transform: scale(0.97); }
        .plus-scroll { scrollbar-width: none; }
        .plus-scroll::-webkit-scrollbar { display: none; }
        @media (prefers-reduced-motion: reduce) {
          .plus-step-in-fwd, .plus-step-in-back, .plus-step-out-fwd, .plus-step-out-back, .plus-fade, .plus-pop { animation: none; }
          .plus-seat, .plus-plan-btn, .plus-cta { transition: none; }
          .plus-backdrop-enter, .plus-backdrop-exit, .plus-sheet-enter, .plus-sheet-exit { animation: none; }
        }
        .plus-plan-btn:focus-visible, .plus-close-btn:focus-visible, .plus-cta:focus-visible { outline: 2px solid ${COLORS.forest}; outline-offset: 2px; }
      `}</style>
      <div
        onClick={onClose}
        className={closing ? "plus-backdrop-exit" : "plus-backdrop-enter"}
        style={{
          position: "absolute",
          inset: 0,
          // backdrop-filter yok: pencere hareket ederken her karede yeniden hesaplanıyordu.
          background: "rgba(42,38,32,0.62)",
        }}
      />
      {/* Dış sarmalayıcı: açılış/kapanış (slide) animasyonu. İç sheet: sürükleme kaydırması. */}
      <div className={closing ? "plus-sheet-exit" : "plus-sheet-enter"} style={{ position: "relative", width: "100%", display: "flex" }}>
      <div ref={resizeRef} style={{ position: "relative", width: "100%", display: "flex", willChange: "transform" }}>
      {/* Pencere kısalırken kısa süre yukarıda durur; altındaki boşluğu bu zemin kapatır. */}
      <div aria-hidden="true" style={{ position: "absolute", top: "calc(100% - 1px)", left: 0, right: 0, height: "90vh", background: COLORS.paper, zIndex: 1 }} />
      <div
        ref={sheetRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="plus-modal-title"
        style={{
          position: "relative",
          width: "100%",
          maxHeight: "90dvh",
          background: COLORS.paper,
          // Tam genişlik alt sayfa: sol/sağ/alt kenara yapışık, yalnızca üst köşeler yuvarlak.
          borderRadius: "28px 28px 0 0",
          boxShadow: "0 -8px 40px rgba(0,0,0,0.3)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          outline: "none",
          willChange: "transform",
        }}
      >
        {/* Sürükleme tutamacı: görünen çizgi küçük, dokunma alanı 120×32 px.
            touch-action: none yalnızca burada → içerik kaydırmasıyla çakışmaz. */}
        <div
          aria-hidden="true"
          onPointerDown={onHandlePointerDown}
          onPointerMove={onHandlePointerMove}
          onPointerUp={(e) => endDrag(e, false)}
          onPointerCancel={(e) => endDrag(e, true)}
          style={{
            position: "absolute",
            top: 0,
            left: "calc(50% - 60px)",
            width: "120px",
            height: "32px",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
            touchAction: "none",
            cursor: "grab",
            zIndex: 2,
          }}
        >
          <span style={{ width: "44px", height: "5px", borderRadius: "9999px", background: step === "type" ? "rgba(248,245,236,0.45)" : COLORS.line, transition: "background 200ms ease" }} />
        </div>
        {/* Geri: sol üstte yalnızca ok (ilk adımda yok). */}
        {stepBack && (
          <button
            onClick={() => goToStep(stepBack, "back")}
            disabled={buying}
            aria-label={t("common.back")}
            className="plus-close-btn plus-fade"
            style={{
              position: "absolute",
              top: "16px",
              left: "10px",
              width: "44px",
              height: "44px",
              padding: 0,
              border: "none",
              borderRadius: "9999px",
              background: "transparent",
              color: COLORS.forestDark,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: buying ? "default" : "pointer",
              opacity: buying ? 0.4 : 1,
              zIndex: 2,
            }}
          >
            <ArrowLeft size={22} />
          </button>
        )}
        {/* Görünen yalnızca X; 44×44 px dokunma alanı korunuyor. */}
        <button
          onClick={onClose}
          aria-label={t("common.close")}
          className="plus-close-btn"
          style={{
            position: "absolute",
            top: "16px",
            right: "10px",
            width: "44px",
            height: "44px",
            padding: 0,
            border: "none",
            borderRadius: "9999px",
            background: "transparent",
            boxShadow: "none",
            color: step === "type" ? "#F8F5EC" : COLORS.forestDark,
            transition: "color 200ms ease",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
            zIndex: 2,
          }}
        >
          {/* Küçük ekranda içerik X'in altına kayabilir; koyu zemin okunur tutar. */}
          <span style={{ width: "34px", height: "34px", borderRadius: "9999px", display: "flex", alignItems: "center", justifyContent: "center", background: step === "type" ? "rgba(20,32,26,0.45)" : "transparent", transition: "background 200ms ease" }}>
            <X size={20} />
          </span>
        </button>

        {/* Alt boşluk içeriğe veriliyor (sheet'in kendisine değil): krem zemin
            ekranın en altına kadar uzanır, içerik gezinme çubuğunun üstünde kalır.
            Geniş ekranlarda içerik sütunu ortada, sheet yine kenardan kenara. */}
        <div
          ref={contentRef}
          className="plus-scroll"
          style={{
            overflowY: "auto",
            overflowX: "hidden",
            overscrollBehavior: "contain",
            paddingBottom: "calc(20px + env(safe-area-inset-bottom, 0px))",
            textAlign: "center",
          }}
        >
          {/* PlusPlans adım değişince yeniden kurulmaz (seçilen kişi sayısı ve
              yüklenen fiyatlar korunur); yalnızca sınıf değişip animasyon oynar. */}
          <div className={phase ? `plus-step-${phase}` : undefined} style={{ willChange: "transform, opacity" }}>
          {step !== "type" && (
            <h2 id="plus-modal-title" style={{ fontFamily: SERIF, fontSize: "24px", lineHeight: 1.2, fontWeight: 700, color: COLORS.forestDark, margin: 0, padding: "26px 60px 20px", textAlign: "center" }}>
              {t(step === "seats" ? "plusModal.stepSeats" : "plusModal.stepPrice")}
            </h2>
          )}
          {step === "type" && (
            <div style={{ background: `linear-gradient(165deg, ${COLORS.forest}, ${COLORS.forestDark})`, color: "#F8F5EC", padding: "38px 22px 22px", marginBottom: "22px" }}>
              <div style={{ maxWidth: "520px", margin: "0 auto" }}>
                {/* PNG en-boy oranı korunur; translateX şapka gövdesini tam ortaya alır. */}
                <img
                  src={PLUS_HERO_IMAGE}
                  alt=""
                  width={84}
                  height={Math.round(84 * PLUS_HERO_ASPECT)}
                  draggable={false}
                  style={{ display: "block", margin: "0 auto 12px", transform: `translateX(${PLUS_HERO_HAT_CENTER_SHIFT})` }}
                />
                <h2 id="plus-modal-title" style={{ fontFamily: SERIF, fontSize: "28px", lineHeight: 1.18, fontWeight: 700, color: "#F8F5EC", margin: "0 auto 22px", maxWidth: "320px", textWrap: "balance" }}>
                  {t("plusModal.title")}
                </h2>
                <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "8px" }}>
                  {benefits.map(({ icon, text }) => (
                    <li key={icon} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "8px", fontSize: "13px", lineHeight: 1.35, fontWeight: 600 }}>
                      <span aria-hidden="true" style={{ width: "46px", height: "46px", borderRadius: "15px", background: "rgba(248,245,236,0.1)", display: "flex", alignItems: "center", justifyContent: "center" }}>
                        <PlusDuoIcon name={icon} size={24} strokeWidth={1.8} primary="#F8F5EC" />
                      </span>
                      {text}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
          <div style={{ maxWidth: "520px", margin: "0 auto", padding: "0 22px", display: "flex", flexDirection: "column", alignItems: "stretch" }}>
          <PlusPlans
            colors={COLORS}
            step={step}
            onStep={goToStep}
            plan={plan}
            onPlan={setPlan}
            plusInfo={plusInfo}
            uid={uid}
            isGuest={isGuest}
            familyMemberCount={familyMemberCount}
            onSync={onSync}
            onPurchased={onPurchased}
            onOpenAccount={onOpenAccount}
            onBusyChange={setBuying}
          />
          {step === "type" && billingAvailability() === "ready" && (
            <a href={PROMO_REDEEM_URL} target="_blank" rel="noopener noreferrer" style={{ ...linkButton, color: COLORS.mustardDark }}>
              {t("plusModal.promo")}
            </a>
          )}
          {/* Yalnızca sunucu test modunda (PLUS_TEST_MODE); production'da görünmez. */}
          {step === "type" && plusInfo?.testMode && (
            <button onClick={handleTestToggle} disabled={testBusy} style={{ ...linkButton, color: COLORS.inkSoft }}>
              {t(isPlus ? "plusModal.testOff" : "plusModal.testOn")}
            </button>
          )}
          </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: "10px", marginTop: "12px", fontSize: "13px" }}>
            <a href={PRIVACY_POLICY_URL} target="_blank" rel="noopener noreferrer" style={{ color: COLORS.ink, textDecoration: "none", padding: "6px 2px" }}>
              {t("settings.privacyPolicy")}
            </a>
            <span aria-hidden="true" style={{ color: COLORS.inkSoft }}>•</span>
            <a href={TERMS_URL} target="_blank" rel="noopener noreferrer" style={{ color: COLORS.ink, textDecoration: "none", padding: "6px 2px" }}>
              {t("plusModal.terms")}
            </a>
          </div>
        </div>
      </div>
      </div>
      </div>
    </div>
  );
}

function AccountView({ authUser, personName, onSignOut, onImportPersonal, guestMerge, onRetryMerge, onAccountDeleted, plusInfo }) {
  const { t } = useLanguage();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [linking, setLinking] = useState(false);
  const [linkError, setLinkError] = useState("");
  const [importState, setImportState] = useState(null);
  const [emailMode, setEmailMode] = useState(null); // "create" | "login" | null
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailError, setEmailError] = useState("");
  // Grup 5: misafirden mevcut hesaba geçiş. switchPrompt: onay bekleyen geçiş
  // ({ signIn }). Taşıma durumu üst bileşenden gelir (guestMerge).
  const [switchPrompt, setSwitchPrompt] = useState(null);
  const merge = guestMerge;

  // Onaydan sonra (B1, dayanıklı): 1) misafir oturumuyla sunucudan taşıma bileti
  // alınır ve cihazda kalıcı depoya yazılır - yazılamazsa hesaba GEÇİLMEZ;
  // 2) hesaba geçilir; 3) taşımayı uygulama genelindeki eşitleme yapar (oturum
  // değişince bileti talep eder; uygulama kapansa da sonraki açılışta, başka
  // cihazda da devam eder). Giriş başarısızsa misafir olarak kalınır.
  const confirmSwitch = async () => {
    const prompt = switchPrompt;
    if (!prompt) return;
    setSwitchPrompt({ ...prompt, busy: true });
    const guestUid = authUser.uid;
    const storage = safeLocalStorage();
    let ticket;
    try {
      ({ ticket } = await guestMergeCall({ action: "createGuestMergeTicket" }));
      saveGuestMergeTicket(storage, { ticket, guestUid });
    } catch (e) {
      setSwitchPrompt(null);
      setLinkError(t("account.mergeTicketFailed"));
      return;
    }
    try {
      await prompt.signIn();
    } catch (e) {
      // Hâlâ aynı misafirsek hiçbir şey değişmedi: bilet gereksiz.
      if (auth.currentUser?.uid === guestUid) clearGuestMergeTicket(storage, ticket);
      setSwitchPrompt(null);
      setLinkError(mapAuthError(e.code, t) || e.message || t("account.linkFailed"));
      return;
    }
    setSwitchPrompt(null);
    setEmailMode(null);
  };

  const handleLinkGoogle = async () => {
    setLinkError("");
    setLinking(true);
    try {
      await googleLink(authUser);
    } catch (e) {
      if (e.code === "account_exists") setSwitchPrompt({ signIn: e.signIn });
      else setLinkError(e.message || mapAuthError(e.code, t) || t("account.linkFailed"));
    } finally {
      setLinking(false);
    }
  };

  const openEmailForm = (mode) => {
    setEmailMode(mode);
    setEmail("");
    setPassword("");
    setEmailError("");
  };

  const handleEmailSubmit = async (e) => {
    e.preventDefault();
    if (!email.trim() || !password) {
      setEmailError(t("auth.errorEmailRequired"));
      return;
    }
    setEmailError("");
    setEmailBusy(true);
    try {
      const addr = email.trim();
      if (emailMode === "create") {
        // Misafirin uid'i korunuyor (linkWithCredential) - tüm tarifleri kalıyor.
        try {
          await linkWithCredential(authUser, EmailAuthProvider.credential(addr, password));
          setEmailMode(null);
        } catch (e2) {
          if (e2.code === "auth/email-already-in-use") {
            // Bu e-posta zaten başka bir hesapta: sessizce geçilmez, önce sorulur.
            setSwitchPrompt({ signIn: () => signInWithEmailAndPassword(auth, addr, password) });
          } else {
            throw e2;
          }
        }
      } else {
        // Giriş Yap: mevcut bir hesaba geçiş — misafir verisi için önce sorulur.
        setSwitchPrompt({ signIn: () => signInWithEmailAndPassword(auth, addr, password) });
      }
    } catch (e2) {
      setEmailError(mapAuthError(e2.code, t) || e2.message);
    } finally {
      setEmailBusy(false);
    }
  };

  const handleImport = async () => {
    setImportState("checking");
    try {
      const results = await importLegacyInto(PERSONAL);
      await onImportPersonal();
      setImportState(results);
    } catch (e) {
      setImportState(e.code === "legacy_not_eligible" ? "none" : "hata");
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
      <div style={{ borderRadius: "14px", border: `1px solid ${COLORS.line}`, background: COLORS.panel, padding: "24px", boxShadow: CARD_SHADOW }}>
        <h2 style={{ fontFamily: SERIF, fontSize: "20px", color: COLORS.ink, margin: "0 0 4px", display: "flex", alignItems: "center", gap: "8px" }}>
          <UserCircle size={19} color={COLORS.forest} />
          {t("account.title")}
        </h2>
        <p style={{ fontSize: "14px", color: COLORS.ink, margin: "12px 0 4px" }}>
          {authUser?.isAnonymous ? t("families.guestUser") : authUser?.email || t("account.accountFallback")}
        </p>
        {personName && <p style={{ fontSize: "13px", color: COLORS.inkSoft, margin: "0 0 16px" }}>{t("account.displayName", { name: personName })}</p>}

        {merge && (
          <div role="status" style={{ padding: "12px 14px", borderRadius: "10px", background: "#EFE9D8", marginBottom: "16px", fontSize: "13px", color: COLORS.ink }}>
            {merge.status === "merging" && (
              <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                <Loader2 size={14} className="animate-spin" /> {t("account.merging")}
              </span>
            )}
            {(merge.status === "done" || merge.status === "deferred") && <span>{guestMergeText(merge, t)}</span>}
            {merge.status !== "merging" && merge.status !== "done" && merge.status !== "deferred" && (
              <span style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px", color: COLORS.danger }}>
                {guestMergeText(merge, t)}
                <button
                  type="button"
                  onClick={() => onRetryMerge?.()}
                  style={{ padding: "4px 10px", borderRadius: "8px", border: `1px solid ${COLORS.forest}`, background: COLORS.panel, color: COLORS.ink, fontWeight: 700, cursor: "pointer" }}
                >
                  {t("common.retry")}
                </button>
              </span>
            )}
          </div>
        )}

        {authUser?.isAnonymous && (
          <div style={{ padding: "14px", borderRadius: "10px", background: "#EFE9D8", marginBottom: "16px" }}>
            <p style={{ fontSize: "13px", color: COLORS.ink, margin: "0 0 10px" }}>
              {t("account.guestWarning")}
            </p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
              <button
                onClick={handleLinkGoogle}
                disabled={linking}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                  padding: "8px 14px",
                  borderRadius: "8px",
                  fontWeight: 700,
                  fontSize: "13px",
                  background: COLORS.forest,
                  color: "#F3EFE6",
                  border: "none",
                  cursor: linking ? "default" : "pointer",
                  opacity: linking ? 0.6 : 1,
                }}
              >
                <LogIn size={13} />
                {t("account.linkGoogle")}
              </button>
              <button
                type="button"
                onClick={() => openEmailForm(emailMode === "create" ? null : "create")}
                style={{
                  padding: "8px 14px",
                  borderRadius: "8px",
                  fontWeight: 700,
                  fontSize: "13px",
                  background: emailMode === "create" ? COLORS.forest : COLORS.panel,
                  color: emailMode === "create" ? "#F3EFE6" : COLORS.ink,
                  border: `1px solid ${COLORS.forest}`,
                  cursor: "pointer",
                }}
              >
                {t("account.createAccount")}
              </button>
              <button
                type="button"
                onClick={() => openEmailForm(emailMode === "login" ? null : "login")}
                style={{
                  padding: "8px 14px",
                  borderRadius: "8px",
                  fontWeight: 600,
                  fontSize: "13px",
                  background: emailMode === "login" ? COLORS.forest : "transparent",
                  color: emailMode === "login" ? "#F3EFE6" : COLORS.inkSoft,
                  border: `1px solid ${COLORS.line}`,
                  cursor: "pointer",
                }}
              >
                {t("auth.login")}
              </button>
            </div>
            {linkError && <div style={{ fontSize: "12px", color: COLORS.danger, marginTop: "8px" }}>{linkError}</div>}

            {switchPrompt && (
              <div role="alertdialog" aria-label={t("account.switchTitle")} style={{ marginTop: "12px", padding: "12px", borderRadius: "10px", border: `1px solid ${COLORS.forest}`, background: COLORS.panel }}>
                <p style={{ fontSize: "13px", fontWeight: 700, color: COLORS.ink, margin: "0 0 6px" }}>{t("account.switchTitle")}</p>
                <p style={{ fontSize: "12px", color: COLORS.ink, margin: "0 0 10px" }}>{t("account.switchBody")}</p>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                  <button
                    type="button"
                    onClick={confirmSwitch}
                    disabled={switchPrompt.busy}
                    style={{ padding: "8px 14px", borderRadius: "8px", fontWeight: 700, fontSize: "13px", background: COLORS.forest, color: "#F3EFE6", border: "none", cursor: "pointer", opacity: switchPrompt.busy ? 0.6 : 1 }}
                  >
                    {t("account.switchConfirm")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSwitchPrompt(null)}
                    disabled={switchPrompt.busy}
                    style={{ padding: "8px 14px", borderRadius: "8px", fontWeight: 600, fontSize: "13px", background: "transparent", color: COLORS.inkSoft, border: `1px solid ${COLORS.line}`, cursor: "pointer" }}
                  >
                    {t("account.switchCancel")}
                  </button>
                </div>
              </div>
            )}

            {emailMode && (
              <form onSubmit={handleEmailSubmit} style={{ marginTop: "12px" }}>
                {emailMode === "login" && (
                  <p style={{ fontSize: "12px", color: COLORS.inkSoft, margin: "0 0 8px" }}>
                    {t("account.loginHint")}
                  </p>
                )}
                <input
                  type="email"
                  placeholder={t("auth.emailPlaceholder")}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  style={{
                    width: "100%",
                    borderRadius: "8px",
                    border: `1px solid ${COLORS.line}`,
                    background: COLORS.paper,
                    color: COLORS.ink,
                    padding: "9px 11px",
                    fontSize: "13px",
                    outline: "none",
                    boxSizing: "border-box",
                    marginBottom: "8px",
                  }}
                />
                <input
                  type="password"
                  placeholder={t("auth.passwordPlaceholder")}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  style={{
                    width: "100%",
                    borderRadius: "8px",
                    border: `1px solid ${COLORS.line}`,
                    background: COLORS.paper,
                    color: COLORS.ink,
                    padding: "9px 11px",
                    fontSize: "13px",
                    outline: "none",
                    boxSizing: "border-box",
                    marginBottom: "8px",
                  }}
                />
                {emailError && <div style={{ fontSize: "12px", color: COLORS.danger, marginBottom: "8px" }}>{emailError}</div>}
                <button
                  type="submit"
                  disabled={emailBusy}
                  style={{
                    padding: "8px 14px",
                    borderRadius: "8px",
                    fontWeight: 700,
                    fontSize: "13px",
                    background: COLORS.mustard,
                    color: COLORS.forestDark,
                    border: "none",
                    cursor: emailBusy ? "default" : "pointer",
                    opacity: emailBusy ? 0.6 : 1,
                  }}
                >
                  {emailBusy ? "…" : emailMode === "create" ? t("account.createAccount") : t("auth.login")}
                </button>
              </form>
            )}
          </div>
        )}

        {!authUser?.isAnonymous && (
          <button
            onClick={onSignOut}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "6px",
              padding: "8px 14px",
              borderRadius: "8px",
              fontSize: "13px",
              fontWeight: 600,
              background: "transparent",
              color: COLORS.danger,
              border: `1px solid ${COLORS.danger}`,
              cursor: "pointer",
            }}
          >
            <LogOut size={13} /> {t("account.signOut")}
          </button>
        )}
      </div>

      <div style={{ borderRadius: "14px", border: `1px solid ${COLORS.line}`, background: COLORS.panel, padding: "24px", boxShadow: CARD_SHADOW }}>
        <h3 style={{ fontFamily: SERIF, fontSize: "16px", color: COLORS.ink, margin: "0 0 8px" }}>{t("account.legacyTitle")}</h3>
        <p style={{ fontSize: "13px", color: COLORS.inkSoft, margin: "0 0 12px" }}>
          {t("account.legacyBody")}
        </p>
        <button
          onClick={handleImport}
          disabled={importState === "checking"}
          style={{
            fontSize: "13px",
            color: COLORS.forest,
            background: "transparent",
            border: `1px solid ${COLORS.forest}`,
            borderRadius: "8px",
            padding: "8px 14px",
            cursor: "pointer",
          }}
        >
          {importState === "checking" ? t("common.checking") : t("account.importToPersonal")}
        </button>
        {importState && typeof importState === "object" && <LegacyImportResult results={importState} />}
        {importState === "hata" && <div style={{ fontSize: "12px", color: COLORS.danger, marginTop: "8px" }}>{t("families.importFailed")}</div>}
        {importState === "none" && <div style={{ fontSize: "12px", color: COLORS.inkSoft, marginTop: "8px" }}>{t("families.legacyNotEligible")}</div>}
      </div>

      <div style={{ borderRadius: "14px", border: `1px solid ${COLORS.line}`, background: COLORS.panel, padding: "24px", boxShadow: CARD_SHADOW }}>
        <h3 style={{ fontFamily: SERIF, fontSize: "16px", color: COLORS.danger, margin: "0 0 8px" }}>{t("account.deleteTitle")}</h3>
        <p style={{ fontSize: "13px", color: COLORS.inkSoft, margin: "0 0 12px" }}>{t("account.deleteBody")}</p>
        <button
          onClick={() => setDeleteOpen(true)}
          style={{
            display: "flex",
            alignItems: "center",
            gap: "6px",
            padding: "8px 14px",
            borderRadius: "8px",
            fontSize: "13px",
            fontWeight: 600,
            background: "transparent",
            color: COLORS.danger,
            border: `1px solid ${COLORS.danger}`,
            cursor: "pointer",
          }}
        >
          <Trash2 size={13} /> {t("account.deleteButton")}
        </button>
      </div>

      {deleteOpen && <DeleteAccountModal onClose={() => setDeleteOpen(false)} onDeleted={onAccountDeleted} plusInfo={plusInfo} />}
    </div>
  );
}

// "Hesabı Sil" onayı. Silme sunucuda (DELETE /api/account) yapılıyor; başarılı
// olunca onDeleted cihazdaki hesap verisini temizleyip oturumu kapatıyor.
function DeleteAccountModal({ onClose, onDeleted, plusInfo }) {
  const { t } = useLanguage();
  const ownPlan = plusInfo?.source === "own" && plusInfo.store === "play_store" ? plusInfo : null;
  const [state, setState] = useState("idle"); // idle | busy | error | done

  const handleDelete = async () => {
    setState("busy");
    try {
      await authedFetch("/api/account", { method: "DELETE" });
    } catch (e) {
      setState("error");
      return;
    }
    setState("done");
    setTimeout(() => onDeleted(), 1200);
  };

  const busy = state === "busy" || state === "done";
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 80, display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }}>
      <div
        onClick={busy ? undefined : onClose}
        style={{ position: "absolute", inset: 0, background: "rgba(42,38,32,0.45)", backdropFilter: "blur(4px)", WebkitBackdropFilter: "blur(4px)" }}
      />
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="delete-account-title"
        style={{
          position: "relative",
          width: "100%",
          maxWidth: "380px",
          background: COLORS.panel,
          borderRadius: "16px",
          boxShadow: "0 8px 40px rgba(0,0,0,0.3)",
          padding: "20px",
        }}
      >
        {state === "done" ? (
          <p style={{ fontSize: "15px", color: COLORS.ink, margin: "8px 0", textAlign: "center" }}>{t("account.deleteDone")}</p>
        ) : (
          <>
            <h3 id="delete-account-title" style={{ fontFamily: SERIF, fontSize: "17px", color: COLORS.danger, margin: "0 0 10px" }}>
              {t("account.deleteConfirmTitle")}
            </h3>
            <p style={{ fontSize: "13px", color: COLORS.ink, margin: "0 0 6px" }}>{t("account.deleteConfirmIntro")}</p>
            <ul style={{ fontSize: "13px", color: COLORS.ink, margin: "0 0 10px", paddingLeft: "18px" }}>
              <li>{t("account.deleteConfirmItem1")}</li>
              <li>{t("account.deleteConfirmItem2")}</li>
              <li>{t("account.deleteConfirmItem3")}</li>
            </ul>
            <p style={{ fontSize: "12px", color: COLORS.inkSoft, margin: "0 0 16px" }}>{t("account.deleteConfirmFamilies")}</p>
            {ownPlan && (
              <div style={{ fontSize: "13px", lineHeight: 1.45, color: COLORS.ink, background: "#F5E4E0", borderRadius: "10px", padding: "10px 12px", margin: "0 0 16px" }}>
                {ownPlan.willRenew && <p style={{ margin: "0 0 6px", fontWeight: 600 }}>{t("account.deleteSubscription")}</p>}
                {ownPlan.plan === "family" && <p style={{ margin: "0 0 6px" }}>{t("account.deleteSubscriptionFamily")}</p>}
                <a href={manageSubscriptionUrl(ownPlan.productId)} target="_blank" rel="noopener noreferrer" style={{ color: COLORS.danger, fontWeight: 700 }}>
                  {t("plusModal.manage")}
                </a>
              </div>
            )}
            {state === "error" && <div style={{ fontSize: "12px", color: COLORS.danger, marginBottom: "12px" }}>{t("account.deleteFailed")}</div>}
            <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
              <button
                onClick={handleDelete}
                disabled={busy}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: "6px",
                  padding: "10px 14px",
                  borderRadius: "8px",
                  fontSize: "14px",
                  fontWeight: 700,
                  background: COLORS.danger,
                  color: "#F3EFE6",
                  border: "none",
                  cursor: busy ? "default" : "pointer",
                  opacity: busy ? 0.7 : 1,
                }}
              >
                {state === "busy" ? <Loader2 size={14} className="spin" /> : <Trash2 size={14} />}
                {state === "busy" ? t("account.deleteInProgress") : t("account.deleteConfirmButton")}
              </button>
              <button
                onClick={onClose}
                disabled={busy}
                style={{
                  padding: "10px 14px",
                  borderRadius: "8px",
                  fontSize: "14px",
                  fontWeight: 600,
                  background: "transparent",
                  color: COLORS.ink,
                  border: `1px solid ${COLORS.line}`,
                  cursor: busy ? "default" : "pointer",
                }}
              >
                {t("common.cancel")}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function SettingsView({ personName, nameDraft, setNameDraft, onSaveName, languageModalOpenRef, languageModalCloseRef }) {
  const { t, language, setLanguage } = useLanguage();
  const [saved, setSaved] = useState(false);
  const [langModalOpen, setLangModalOpen] = useState(false);

  useEffect(() => {
    if (!nameDraft && personName) setNameDraft(personName);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Dil seçim modalı açıkken Header ←/Android backButton önce SADECE bu modalı
  // kapatsın (bkz. TarifKutusu'ndaki languageModalOpenRef/-CloseRef ve
  // pantryModalOpenRef ile aynı desen).
  useEffect(() => {
    languageModalOpenRef.current = langModalOpen;
    languageModalCloseRef.current = () => setLangModalOpen(false);
  }, [langModalOpen, languageModalOpenRef, languageModalCloseRef]);

  const handleSave = () => {
    if (!nameDraft.trim()) return;
    onSaveName();
    setSaved(true);
    setTimeout(() => setSaved(false), 1800);
  };

  const currentLanguageLabel = LANGUAGES.find((l) => l.code === language)?.label || language;

  return (
    <div style={{ borderRadius: "14px", border: `1px solid ${COLORS.line}`, background: COLORS.panel, padding: "24px", boxShadow: CARD_SHADOW }}>
      <h2 style={{ fontFamily: SERIF, fontSize: "20px", color: COLORS.ink, margin: "0 0 4px", display: "flex", alignItems: "center", gap: "8px" }}>
        <Settings size={19} color={COLORS.forest} />
        {t("settings.title")}
      </h2>
      <p style={{ fontSize: "14px", color: COLORS.inkSoft, margin: "12px 0 6px" }}>{t("settings.displayNameLabel")}</p>
      <div style={{ display: "flex", gap: "8px" }}>
        <input
          value={nameDraft}
          onChange={(e) => setNameDraft(e.target.value)}
          style={{
            flex: 1,
            borderRadius: "8px",
            border: `1px solid ${COLORS.line}`,
            background: COLORS.paper,
            color: COLORS.ink,
            padding: "10px 12px",
            fontSize: "14px",
            outline: "none",
            boxSizing: "border-box",
          }}
        />
        <button
          onClick={handleSave}
          style={{ padding: "10px 16px", borderRadius: "8px", fontWeight: 700, background: COLORS.mustard, color: COLORS.forestDark, border: "none", cursor: "pointer" }}
        >
          {t("common.save")}
        </button>
      </div>
      {saved && <div style={{ fontSize: "12px", color: COLORS.forest, marginTop: "8px" }}>{t("common.saved")}</div>}

      <div style={{ height: "1px", background: COLORS.line, margin: "20px 0 16px" }} />

      <p style={{ fontSize: "14px", color: COLORS.inkSoft, margin: "0 0 6px" }}>{t("settings.languageLabel")}</p>
      <button
        onClick={() => setLangModalOpen(true)}
        style={{
          width: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "10px 12px",
          borderRadius: "8px",
          border: `1px solid ${COLORS.line}`,
          background: COLORS.paper,
          color: COLORS.ink,
          fontSize: "14px",
          fontWeight: 600,
          cursor: "pointer",
        }}
      >
        {currentLanguageLabel}
        <ChevronDown size={16} color={COLORS.inkSoft} style={{ transform: "rotate(-90deg)" }} />
      </button>

      <div style={{ height: "1px", background: COLORS.line, margin: "20px 0 16px" }} />

      <a
        href={PRIVACY_POLICY_URL}
        target="_blank"
        rel="noopener noreferrer"
        style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "14px", fontWeight: 600, color: COLORS.forest }}
      >
        <FileText size={15} />
        {t("settings.privacyPolicy")}
        <ExternalLink size={13} />
      </a>

      {langModalOpen && (
        <LanguagePickerModal
          value={language}
          onSelect={(code) => {
            setLanguage(code);
            setLangModalOpen(false);
          }}
          onClose={() => setLangModalOpen(false)}
        />
      )}
    </div>
  );
}

function LanguagePickerModal({ value, onSelect, onClose }) {
  const { t } = useLanguage();
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 80, display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }}>
      <div
        onClick={onClose}
        style={{ position: "absolute", inset: 0, background: "rgba(42,38,32,0.45)", backdropFilter: "blur(4px)", WebkitBackdropFilter: "blur(4px)" }}
      />
      <div
        style={{
          position: "relative",
          width: "100%",
          maxWidth: "360px",
          background: COLORS.panel,
          borderRadius: "16px",
          boxShadow: "0 8px 40px rgba(0,0,0,0.3)",
          padding: "20px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "14px" }}>
          <h3 style={{ fontFamily: SERIF, fontSize: "17px", color: COLORS.ink, margin: 0 }}>{t("settings.languageModalTitle")}</h3>
          <button
            onClick={onClose}
            aria-label={t("common.close")}
            style={{ background: "transparent", border: "none", cursor: "pointer", color: COLORS.inkSoft, padding: "4px", display: "flex" }}
          >
            <X size={18} />
          </button>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
          {LANGUAGES.map((lang) => {
            const selected = value === lang.code;
            return (
              <button
                key={lang.code}
                onClick={() => onSelect(lang.code)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "10px",
                  padding: "12px 14px",
                  borderRadius: "10px",
                  border: `1px solid ${selected ? COLORS.forest : COLORS.line}`,
                  background: selected ? "#EFE9D8" : "transparent",
                  color: COLORS.ink,
                  fontSize: "14px",
                  fontWeight: selected ? 700 : 500,
                  cursor: "pointer",
                  textAlign: "left",
                }}
              >
                <span
                  style={{
                    width: "16px",
                    height: "16px",
                    borderRadius: "9999px",
                    border: `2px solid ${selected ? COLORS.forest : COLORS.line}`,
                    background: selected ? COLORS.forest : "transparent",
                    flexShrink: 0,
                    boxShadow: selected ? `inset 0 0 0 3px ${COLORS.panel}` : "none",
                  }}
                />
                {lang.label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
