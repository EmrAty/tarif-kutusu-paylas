// Plus penceresinin adım adım satın alma bölümü:
//   type  → Bireysel mi, Aile mi?
//   seats → (yalnızca Aile) kaç kişi?
//   price → aylık / yıllık fiyat ve satın alma
// Fiyatlar Google Play'den okunur; Play'e ulaşılamayan ortamda (web, eski
// uygulama) liste fiyatı bilgi için gösterilir ve satın alma kapalıdır.
import React, { useEffect, useState, useCallback } from "react";
import { Loader2, Minus, Plus as PlusIcon, User } from "lucide-react";
import { useLanguage } from "./i18n.jsx";
import { PERIODS, MIN_FAMILY_SEATS, MAX_FAMILY_SEATS } from "../shared/plans.js";
import { billingAvailability, loadPlanProducts, purchasePlan, restorePlan, manageSubscriptionUrl, PLAY_STORE_URL } from "./billing.js";
import { productFor, listPrice, fullPrice, trialDays, planChange, isCurrentPlan, purchaseErrorKind, yearlySaving } from "./billingPlans.js";

// Bir adım geri; ilk adımda null.
export function previousStep(step, plan) {
  if (step === "price") return plan === "family" ? "seats" : "type";
  return step === "seats" ? "type" : null;
}

// plusInfo: /api/profile yanıtındaki `plus` (null = henüz bilinmiyor).
// onSync(): sunucuya "RevenueCat'ten yeniden oku" der, { isPlus, plus } döner.
// onPurchased(plus): satın alma / geri yükleme sunucuda doğrulandı.
export default function PlusPlans({ colors, step, onStep, plan, onPlan, plusInfo, uid, isGuest, familyMemberCount = 0, onSync, onPurchased, onOpenAccount, onBusyChange }) {
  const { t, language } = useLanguage();
  const own = plusInfo?.source === "own" ? plusInfo : null;
  const [seats, setSeats] = useState(own?.plan === "family" ? own.seats : 4);
  const [period, setPeriod] = useState(own?.period || "yearly");
  const [products, setProducts] = useState(null); // null = yükleniyor
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null); // { kind: "error" | "info", text }
  const availability = billingAvailability();
  const canBuy = availability === "ready" && !isGuest && !!uid;

  // Plan bilgisi pencere açıldıktan sonra gelirse seçim mevcut plana uyar.
  const ownKey = own ? `${own.productId}:${own.period}` : "";
  useEffect(() => {
    if (!own) return;
    if (own.plan === "family") setSeats(own.seats);
    if (own.period) setPeriod(own.period);
  }, [ownKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = useCallback(() => {
    if (!canBuy) return undefined;
    let cancelled = false;
    setProducts(null);
    loadPlanProducts(uid).then(
      (index) => !cancelled && setProducts(index),
      () => !cancelled && setProducts({})
    );
    return () => {
      cancelled = true;
    };
  }, [canBuy, uid]);
  useEffect(() => load(), [load]);

  const selection = { plan, seats: plan === "family" ? seats : 1, period };
  const product = productFor(products, plan, selection.seats, period);
  const change = planChange(own, products, selection);
  const current = isCurrentPlan(own, selection);
  // Başka mağazadan / hediye olarak açılmış plan uygulamadan değiştirilemez.
  const foreign = !!own && own.store !== "play_store";
  const trialOf = (key) => (own ? 0 : trialDays(productFor(products, plan, selection.seats, key)));
  const priceOf = (key) => (canBuy ? fullPrice(productFor(products, plan, selection.seats, key)) : listPrice(plan, selection.seats, key));
  const trial = trialOf(period);
  const price = priceOf(period);
  const saving = canBuy && !products ? null : yearlySaving(canBuy ? products : null, plan, selection.seats);
  const suffix = t(period === "yearly" ? "plusModal.perYear" : "plusModal.perMonth");
  const date = (ms) => new Date(ms).toLocaleDateString(language === "en" ? "en-US" : "tr-TR", { day: "numeric", month: "long", year: "numeric" });

  const run = async (action) => {
    setMessage(null);
    setBusy(true);
    onBusyChange?.(true);
    try {
      await action();
    } catch (e) {
      const kind = purchaseErrorKind(e);
      if (kind !== "cancelled") setMessage({ kind: kind === "pending" ? "info" : "error", text: t(`plusModal.error.${kind}`) });
    } finally {
      setBusy(false);
      onBusyChange?.(false);
    }
  };

  // Google ödemeyi aldıktan sonra sunucunun görmesi birkaç saniye sürebilir.
  const confirmOnServer = async (productId) => {
    for (const wait of [0, 2000, 5000]) {
      if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
      const result = await onSync().catch(() => null);
      if (result?.plus?.source === "own" && result.plus.productId === productId) return result.plus;
    }
    return null;
  };

  const buy = () =>
    run(async () => {
      await purchasePlan(uid, product, change);
      if (change?.replacementMode === "DEFERRED") {
        await onSync().catch(() => null);
        setMessage({ kind: "info", text: t("plusModal.changeScheduled", { date: date(own.expiresAt) }) });
        return;
      }
      const plus = await confirmOnServer(product.identifier.split(":")[0]);
      if (plus) await onPurchased(plus);
      else setMessage({ kind: "info", text: t("plusModal.confirming") });
    });

  const restore = () =>
    run(async () => {
      await restorePlan(uid);
      const result = await onSync().catch(() => {
        throw Object.assign(new Error("sync"), { kind: "network" });
      });
      if (result?.plus?.source === "own") await onPurchased(result.plus);
      else setMessage({ kind: "info", text: t("plusModal.nothingToRestore") });
    });

  const statusText = () => {
    const name = own.plan === "family" ? t("plusModal.familyOf", { count: own.seats }) : t("plusModal.individual");
    if (own.billingIssue) return t("plusModal.statusBillingIssue", { plan: name });
    if (!own.expiresAt) return t("plusModal.statusActive", { plan: name });
    const key = !own.willRenew ? "plusModal.statusEnds" : own.trial ? "plusModal.statusTrial" : "plusModal.statusRenews";
    return t(key, { plan: name, date: date(own.expiresAt) });
  };

  const note = { fontSize: "13px", lineHeight: 1.45, color: colors.inkSoft, margin: "0 0 12px", textAlign: "center" };
  const box = {
    fontSize: "14px",
    lineHeight: 1.45,
    color: colors.ink,
    background: "#F7F1E3",
    border: `1px solid ${colors.line}`,
    borderRadius: "14px",
    padding: "12px 14px",
    margin: "0 0 14px",
    textAlign: "left",
  };
  const ctaStyle = {
    width: "100%",
    minHeight: "54px",
    padding: "0 20px",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    boxSizing: "border-box",
    borderRadius: "9999px",
    border: "none",
    background: colors.mustard,
    color: colors.forestDark,
    fontSize: "18px",
    fontWeight: 700,
    textDecoration: "none",
    cursor: "pointer",
  };
  const link = {
    background: "transparent",
    border: "none",
    padding: "8px 4px",
    fontSize: "15px",
    textDecoration: "underline",
    textUnderlineOffset: "3px",
    color: colors.forestDark,
    cursor: "pointer",
    alignSelf: "center",
  };
  const stepper = (disabled) => ({
    width: "44px",
    height: "44px",
    padding: 0,
    borderRadius: "9999px",
    border: `1px solid ${colors.line}`,
    background: colors.panel,
    color: colors.forestDark,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: disabled ? "default" : "pointer",
    opacity: disabled ? 0.35 : 1,
  });

  const cta = () => {
    if (availability === "web") return <p style={box}>{t("plusModal.webOnly")}</p>;
    if (availability === "outdated") {
      return (
        <a href={PLAY_STORE_URL} target="_blank" rel="noopener noreferrer" className="plus-cta" style={ctaStyle}>
          {t("plusModal.updateApp")}
        </a>
      );
    }
    if (isGuest) {
      return (
        <>
          <p style={box}>{t("plusModal.guestNote")}</p>
          <button className="plus-cta" onClick={onOpenAccount} style={ctaStyle}>
            {t("plusModal.linkAccount")}
          </button>
        </>
      );
    }
    if (foreign) return null;
    if (products && !product) {
      return (
        <>
          <p style={box}>{t("plusModal.storeUnavailable")}</p>
          <button className="plus-cta" onClick={load} style={ctaStyle}>
            {t("common.retry")}
          </button>
        </>
      );
    }
    const disabled = busy || !products || current || !plusInfo;
    const label = current ? "plusModal.currentPlan" : own ? "plusModal.changePlan" : trial ? "plusModal.startTrial" : "plusModal.cta";
    return (
      <button className="plus-cta" onClick={buy} disabled={disabled} aria-busy={busy || undefined} style={{ ...ctaStyle, cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.6 : 1 }}>
        {busy || !products ? <Loader2 size={20} className="spin" /> : t(label)}
      </button>
    );
  };

  const choice = (selected) => ({
    width: "100%",
    minHeight: "72px",
    boxSizing: "border-box",
    padding: "14px 16px",
    marginBottom: "12px",
    display: "flex",
    alignItems: "center",
    gap: "14px",
    textAlign: "left",
    borderRadius: "18px",
    border: "none",
    boxShadow: selected ? `inset 0 0 0 2px ${colors.mustard}` : `inset 0 0 0 1px ${colors.line}`,
    background: selected ? "#F6ECD4" : colors.panel,
    color: colors.forestDark,
    cursor: "pointer",
  });
  const badge = { fontSize: "12px", fontWeight: 700, color: colors.forestDark, background: colors.mustard, borderRadius: "9999px", padding: "3px 9px", whiteSpace: "nowrap" };

  const status = (
    <>
      {own && <p style={box}>{statusText()}</p>}
      {own?.alsoCovered && <p style={box}>{t("plusModal.alsoCovered")}</p>}
      {plusInfo?.source === "family" && <p style={box}>{t("plusModal.coveredByFamily")}</p>}
    </>
  );
  const manageLinks = (
    <>
      {canBuy && (
        <button onClick={restore} disabled={busy} style={link}>
          {t("plusModal.restore")}
        </button>
      )}
      {own?.store === "play_store" && (
        <a href={manageSubscriptionUrl(own.productId)} target="_blank" rel="noopener noreferrer" style={link}>
          {t("plusModal.manage")}
        </a>
      )}
    </>
  );
  const messageBox = message && (
    <p key={message.text} className="plus-fade" role="status" style={{ ...box, margin: "12px 0 0", ...(message.kind === "error" ? { background: "#F5E4E0", color: colors.danger } : {}) }}>
      {message.text}
    </p>
  );

  // ---------- 1. adım: kimin için? ----------
  if (step === "type") {
    const person = (key, size, offset, filled) => (
      <span
        key={key}
        style={{
          width: `${size}px`,
          height: `${size}px`,
          marginLeft: offset ? "-12px" : 0,
          borderRadius: "9999px",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          boxSizing: "border-box",
          border: `2px solid ${colors.panel}`,
          background: filled ? colors.mustard : colors.forest,
          color: filled ? colors.forestDark : "#F8F5EC",
        }}
      >
        <User size={Math.round(size * 0.5)} strokeWidth={2.2} />
      </span>
    );
    const types = [
      { key: "individual", title: t("plusModal.individual"), text: t("plusModal.individualShort"), next: "price", art: [person("a", 48, false, true)] },
      { key: "family", title: t("plusModal.family"), text: t("plusModal.familyShort"), next: "seats", art: [person("a", 48, false, true), person("b", 48, true), person("c", 48, true)] },
    ];
    return (
      <div style={{ display: "flex", flexDirection: "column", alignItems: "stretch" }}>
        {status}
        <h3 style={{ fontSize: "18px", fontWeight: 700, color: colors.forestDark, margin: "0 0 14px" }}>{t("plusModal.stepType")}</h3>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px", marginBottom: "14px" }}>
          {types.map(({ key, title, text, next, art }) => (
            <button
              key={key}
              className="plus-plan-btn"
              disabled={busy}
              onClick={() => {
                setMessage(null);
                onPlan(key);
                onStep(next);
              }}
              style={{ ...choice(own?.plan === key), flexDirection: "column", justifyContent: "flex-start", gap: "12px", textAlign: "center", padding: "20px 10px 18px", marginBottom: 0, borderRadius: "22px" }}
            >
              <span aria-hidden="true" style={{ display: "flex", justifyContent: "center" }}>
                {art}
              </span>
              <span>
                <span style={{ display: "block", fontSize: "19px", fontWeight: 700 }}>{title}</span>
                <span style={{ display: "block", fontSize: "13px", lineHeight: 1.4, color: colors.inkSoft, marginTop: "3px" }}>{text}</span>
              </span>
            </button>
          ))}
        </div>
        {messageBox}
        {manageLinks}
      </div>
    );
  }

  // ---------- 2. adım (aile): kaç kişi? ----------
  if (step === "seats") {
    return (
      <div style={{ display: "flex", flexDirection: "column", alignItems: "stretch" }}>
        {status}
        <div aria-hidden="true" style={{ display: "flex", justifyContent: "center", gap: "8px", margin: "0 0 16px" }}>
          {Array.from({ length: MAX_FAMILY_SEATS }, (_, i) => {
            const on = i < seats;
            return (
              <span
                key={i}
                className="plus-seat"
                style={{
                  width: "40px",
                  height: "40px",
                  borderRadius: "9999px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  background: on ? (i === 0 ? colors.mustard : colors.forest) : "transparent",
                  color: on ? (i === 0 ? colors.forestDark : "#F8F5EC") : colors.line,
                  boxShadow: on ? "none" : `inset 0 0 0 1.5px ${colors.line}`,
                  transform: on ? "scale(1)" : "scale(0.86)",
                }}
              >
                <User size={20} strokeWidth={2.2} />
              </span>
            );
          })}
        </div>
        <div
          role="group"
          aria-label={t("plusModal.seatsLabel")}
          style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: "26px", border: `1px solid ${colors.line}`, borderRadius: "18px", background: colors.panel, padding: "22px 16px", marginBottom: "10px" }}
        >
          <button aria-label={t("plusModal.fewer")} disabled={seats <= MIN_FAMILY_SEATS} onClick={() => setSeats((n) => Math.max(MIN_FAMILY_SEATS, n - 1))} style={stepper(seats <= MIN_FAMILY_SEATS)}>
            <Minus size={20} />
          </button>
          <span aria-live="polite" style={{ minWidth: "104px", fontSize: "28px", fontWeight: 800, color: colors.forestDark }}>
            <span key={seats} className="plus-pop" style={{ display: "inline-block" }}>
              {t("plusModal.people", { count: seats })}
            </span>
          </span>
          <button aria-label={t("plusModal.more")} disabled={seats >= MAX_FAMILY_SEATS} onClick={() => setSeats((n) => Math.min(MAX_FAMILY_SEATS, n + 1))} style={stepper(seats >= MAX_FAMILY_SEATS)}>
            <PlusIcon size={20} />
          </button>
        </div>
        <p style={{ ...note, margin: "4px 0 16px" }}>{t("plusModal.familyNote")}</p>
        <button
          className="plus-cta"
          onClick={() => {
            setMessage(null);
            onStep("price");
          }}
          style={ctaStyle}
        >
          {t("plusModal.seePrices")}
        </button>
      </div>
    );
  }

  // ---------- 3. adım: aylık / yıllık fiyat ----------
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "stretch" }}>
      {status}
      {plan === "individual" && <p style={{ ...note, margin: "-6px 0 16px" }}>{t("plusModal.individualNote")}</p>}
      <div role="radiogroup" aria-label={t("plusModal.planLabel")}>
        {PERIODS.map((key) => {
          const selected = period === key;
          const days = trialOf(key);
          return (
            <button
              key={key}
              role="radio"
              aria-checked={selected}
              className="plus-plan-btn"
              disabled={busy}
              onClick={() => {
                setMessage(null);
                setPeriod(key);
              }}
              style={choice(selected)}
            >
              <span
                aria-hidden="true"
                style={{ width: "20px", height: "20px", boxSizing: "border-box", borderRadius: "9999px", flexShrink: 0, boxShadow: selected ? `inset 0 0 0 6px ${colors.forest}` : `inset 0 0 0 2px ${colors.line}`, background: colors.panel, transition: "box-shadow 180ms ease" }}
              />
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "2px 8px" }}>
                  <span style={{ fontSize: "17px", fontWeight: 700 }}>{t(`plusModal.${key}`)}</span>
                  {key === "monthly" && saving && (
                    <span style={{ maxWidth: "90px", fontSize: "12px", lineHeight: 1.3, color: colors.inkSoft }}>{t("plusModal.yearlyCheaper", { amount: saving.amount })}</span>
                  )}
                </span>
                {key === "yearly" && (saving?.months > 0 || days > 0) && (
                  <span style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginTop: "6px" }}>
                    {days > 0 && <span style={badge}>{t("plusModal.trialBadge", { days })}</span>}
                    {saving?.months > 0 && <span style={{ ...badge, background: "transparent", border: `1px solid ${colors.mustard}` }}>{t("plusModal.freeMonths", { count: saving.months })}</span>}
                  </span>
                )}
              </span>
              <span style={{ textAlign: "right", flexShrink: 0 }}>
                <span style={{ display: "block", fontSize: "20px", fontWeight: 800 }}>{priceOf(key) || "—"}</span>
                <span style={{ fontSize: "13px", color: colors.inkSoft }}>{t(key === "yearly" ? "plusModal.perYear" : "plusModal.perMonth")}</span>
              </span>
            </button>
          );
        })}
      </div>

      {trial > 0 && <p className="plus-fade" style={{ ...note, color: colors.ink }}>{t("plusModal.trialNote", { days: trial, price: `${price} ${suffix}` })}</p>}
      {change && !current && (
        <p key={`${period}:${change.replacementMode}`} className="plus-fade" style={note}>
          {change.replacementMode === "DEFERRED" ? t("plusModal.changeLater", { date: date(own.expiresAt) }) : t("plusModal.changeNow")}
          {own.plan === "family" && familyMemberCount > selection.seats
            ? ` ${t("plusModal.tooManyMembers", { count: familyMemberCount, seats: selection.seats })}`
            : ""}
        </p>
      )}

      {cta()}
      {messageBox}
      {message && canBuy && (
        <button onClick={restore} disabled={busy} style={link}>
          {t("plusModal.restore")}
        </button>
      )}
      <p style={{ ...note, margin: "10px 0 0", fontSize: "12px" }}>{t("plusModal.renewNote")}</p>
    </div>
  );
}
