// Telefon paneli: anahtarla giriş, sunucudan veri, çevrimdışıyken son veri.
(function () {
  const KEY = "tk-panel:key", LAST = "tk-panel:last", URL_ = "/api/profile?admin=panel";
  const P = (window.PANEL = window.PANEL || {});
  const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* dolu/kapalı */ } }, del: (k) => { try { localStorage.removeItem(k); } catch { /* kapalı */ } } };
  // Kurulum bağlantısı: /panel#k=<anahtar>. # sonrası sunucuya gitmez; hemen adresten silinir.
  const m = /^#k=(.+)$/.exec(location.hash);
  if (m) { store.set(KEY, decodeURIComponent(m[1])); history.replaceState(null, "", location.pathname); }

  const toLive = (s) => {
    const u = s.usage || {}, daily = Array.isArray(s.daily) ? s.daily : [];
    return {
      generatedAt: s.generatedAt,
      summary: { users: u.users, plus_users: u.plusUsers, families: u.families, personal_recipes: u.personalRecipes, family_recipes: u.familyRecipes, active_users_7d: u.activeUsers7d, recipes_7d: u.recipes7d, ai_calls_today: u.aiCallsToday },
      usage: daily.slice(-30).map((d) => ({ date: d.date, new_recipes: d.newRecipes || 0, active_users: d.activeUsers || 0, ai_calls: d.aiCalls })),
      jobs: daily.filter((d) => d.jobs != null).map((d) => ({ date: d.date, jobs: d.jobs, ok: d.jobsOk || 0, failed: d.jobsFailed || 0, via_caption: d.viaCaption || 0, via_subtitle: d.viaSubtitle || 0, via_audio: d.viaAudio || 0, median_seconds: d.medianSeconds })),
    };
  };
  const apply = (body) => {
    const c = body.content || {};
    P.live = toLive(body.stats); P.updates = c.updates || []; P.installs = c.installs || []; P.reviews = c.reviews || [];
  };
  // Ana ekrana ekleme: Android'de tek dokunuş, iPhone'da kısa tarif.
  const kur = document.getElementById("kur");
  const installed = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  let ask = null;
  // Android'de ana ekran kısayolu yerine uygulama: kısayolun ilk ekranını Chrome çizer, değiştirilemez.
  const ua = navigator.userAgent;
  if (/Android/.test(ua)) {
    if (!/; wv\)/.test(ua)) {
      addEventListener("beforeinstallprompt", (e) => e.preventDefault());
      document.getElementById("uygulama").hidden = false;
      document.getElementById("aktar").addEventListener("click", (e) => {
        e.preventDefault();
        const k = store.get(KEY);
        if (k) location.href = "intent://giris/#Intent;scheme=tkpanel;package=com.tarifkutusu.panel;S.k=" + encodeURIComponent(k) + ";end";
      });
    }
  } else if (!installed) {
    addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); ask = e; kur.hidden = false; });
    addEventListener("appinstalled", () => { kur.hidden = true; });
    if (/iPhone|iPad/.test(navigator.userAgent)) { kur.hidden = false; kur.textContent = "Ana ekrana eklemek için: Paylaş → Ana Ekrana Ekle"; }
    kur.addEventListener("click", async () => { if (!ask) return; const a = ask; ask = null; kur.hidden = true; a.prompt(); await a.userChoice; });
  }

  const login = document.getElementById("giris"), root = document.getElementById("dash-root"), err = document.getElementById("giris-hata");
  let started = false, lastLoad = 0, busy = false;
  // Açılış: simge çizilir, bitince ve veri hazır olunca panel görünür.
  const splash = document.getElementById("acilis");
  const drawn = new Promise((r) => setTimeout(r, matchMedia("(prefers-reduced-motion: no-preference)").matches ? 1650 : 0));
  const reveal = (then) => drawn.then(() => {
    if (then) then();
    if (splash.classList.contains("bitti")) return;
    document.documentElement.classList.remove("aciliyor");
    splash.classList.add("bitti"); setTimeout(() => splash.remove(), 500);
  });
  const show = () => { login.hidden = true; root.hidden = false; if (started) P.redraw(); else { started = true; reveal(() => P.start()); } };
  const askKey = (text) => { login.hidden = false; root.hidden = true; err.textContent = text || ""; reveal(); };

  async function load() {
    const key = store.get(KEY);
    if (!key) return askKey();
    if (busy) return;
    busy = true;
    try {
      const r = await fetch(URL_, { headers: { Authorization: "Bearer " + key }, cache: "no-store" });
      if (r.status === 401) { store.del(KEY); store.del(LAST); askKey("Anahtar geçersiz."); return; }
      if (!r.ok) throw new Error("HTTP " + r.status);
      const body = await r.json();
      store.set(LAST, JSON.stringify(body)); lastLoad = Date.now();
      apply(body); show();
    } catch {
      if (!started) askKey("Bağlantı kurulamadı, tekrar dene.");
    } finally { busy = false; }
  }
  login.addEventListener("submit", (e) => {
    e.preventDefault();
    const v = document.getElementById("giris-anahtar").value.trim();
    if (!v) return;
    let ok = true; try { new Headers({ Authorization: "Bearer " + v }); } catch { ok = false; }
    if (!ok) { err.textContent = "Anahtar geçersiz."; return; }
    store.set(KEY, v); load();
  });
  if (store.get(KEY)) { try { const last = JSON.parse(store.get(LAST) || "null"); if (last) { apply(last); show(); } } catch { store.del(LAST); } }
  load();
  document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - lastLoad > 60000) load(); });
  setInterval(() => { if (!document.hidden) load(); }, 300000);
})();
