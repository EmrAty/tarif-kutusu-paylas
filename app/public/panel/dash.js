// Panelin claude.ai dışında çalışması için küçük veri/çizim katmanı.
// Sayfadaki dash.calc / dash.data / dash.draw çağrılarını karşılar.
(function () {
  const P = (window.PANEL = window.PANEL || {});
  const calcs = {}, draws = {};
  const HEAVY = /\btk-(chart|week|dist|ver|rv-list|detail-body)\b/;
  let cache = {}, ready = false;
  const base = {
    updates: () => P.updates, installs: () => P.installs, reviews: () => P.reviews,
    live_stats: () => (P.live ? [P.live] : null),
  };
  function data(id) {
    if (cache[id]) return cache[id];
    let r;
    if (base[id]) {
      const d = base[id]();
      r = d ? { status: "ok", data: d } : { status: "error", data: [] };
    } else if (calcs[id]) {
      const ins = calcs[id].inputs.map(data);
      const bad = ins.find((x) => x.status !== "ok");
      if (bad) r = { status: bad.status, data: [] };
      else try { r = { status: "ok", data: calcs[id].fn(...ins.map((x) => x.data)) }; }
      catch (e) { console.error("calc", id, e); r = { status: "error", data: [] }; }
    } else r = { status: "missing", data: [] };
    return (cache[id] = r);
  }
  function run(name) {
    const d = draws[name];
    if (!d || !ready) return;
    document.querySelectorAll(`[data-draw="${name}"]`).forEach((el) => {
      // Kapalı kartın içindeki grafikler, kart açılınca çizilir.
      if (HEAVY.test(el.className) && !el.getClientRects().length) return;
      try {
        if (typeof d === "function") return d(el);
        if (d.mount && !el.__mounted) { el.__mounted = true; el.__state = d.mount(el); }
        d.update(el, el.__state);
      } catch (e) { console.error("draw", name, e); }
    });
  }
  const all = () => Object.keys(draws).forEach(run);
  window.dash = {
    data,
    calc(id, o) { calcs[id] = o; },
    draw(name, fn) { if (fn) draws[name] = fn; else run(name); },
  };
  P.redraw = () => { cache = {}; all(); };
  P.start = function () {
    ready = true; all();
    if (window.TK && TK.intro) TK.intro();
    let t, w = innerWidth, h = innerHeight;
    addEventListener("resize", () => { clearTimeout(t); t = setTimeout(() => {
      if (w !== innerWidth || Math.abs(h - innerHeight) > 120) { w = innerWidth; h = innerHeight; all(); }
    }, 150); });
    // Canlı sayılar: live.js'i yeniden yükle, değiştiyse çiz.
    if (location.protocol !== "file:") return;
    const poll = () => {
      const old = P.live && P.live.generatedAt;
      const s = document.createElement("script");
      s.src = "live.js?" + Date.now();
      s.onload = () => { s.remove(); if (P.live && P.live.generatedAt !== old) { cache = {}; all(); } };
      s.onerror = () => s.remove();
      document.body.append(s);
    };
    [4000, 10000, 20000].forEach((ms) => setTimeout(poll, ms));
    setInterval(poll, 60000);
  };
})();
