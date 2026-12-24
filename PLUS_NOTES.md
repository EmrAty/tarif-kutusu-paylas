# Plus aboneliği (Google Play + RevenueCat)

Dal: `feature/plus-subscription` (`origin/main` `cbe512a` üstünde). 13 Aralık 2026.

## Kurallar
- **Bireysel:** herkes kendi öder; aile kurabilir/katılabilir. **Aile:** yalnızca reis öder, 2–6 kişi (reis dahil), tek aileyi kapsar; üyeler ücretsiz katılır ve Plus'ları açılır. İki planda da kişi başına en fazla 2 aile.
- Fiyatlar `app/shared/plans.js` (`LIST_PRICES_TRY`); uygulama gerçek fiyatı Play'den okur, tablo yalnızca web/eski sürüm gösterimi içindir. 3 günlük deneme yalnızca yıllık planda ve yalnızca Play teklif ederse görünür.
- Kişi artırma hemen geçerli (fark alınır), azaltma ve aylık→yıllık geçiş dönem sonunda. Plan küçülürse en son katılanların Plus'ı kapanır, aileden çıkarılmazlar; reis üye çıkararak kimin kalacağını seçer.

## Nasıl çalışır
- Plus'ı **yalnızca sunucu** açar: `user:<uid>:subscription` kaydı sadece RevenueCat'ten okunan veriyle yazılır (`api/_lib/subscription.js`). Webhook içeriğine ve istemcinin "satın aldım" demesine güvenilmez; ikisi de yalnızca yeniden okumayı tetikler.
- `getProfile().isPlus` hesaplanır: kendi aboneliği YA DA üyesi olduğu ailenin reisinin o aileye bağlı (`user:<uid>:plan-family`) etkin aile planı.
- Uçlar (Vercel 12 fonksiyon sınırı nedeniyle yeni dosya yok): `POST /api/profile?billing=webhook`, `POST /api/profile {action:"syncSubscription"}`, `POST /api/families {action:"setupPlan"}`.
- Eski bedava Plus anahtarı (`POST /api/profile {isPlus}`) yalnızca `PLUS_TEST_MODE=1` iken çalışır; `VERCEL_ENV=production`'da hiçbir zaman.
- İstemci: `src/billing.js` (eklenti köprüsü), `src/billingPlans.js` (saf mantık), `src/PlusPlans.jsx` (ekran; adımlar: Bireysel/Aile → kişi sayısı → aylık/yıllık fiyat; Android geri tuşu bir önceki adıma döner). Misafir satın alamaz; v16 "Uygulamayı Güncelle" görür; web'de satın alma yok.
- Android: `MainActivity` `singleTop` (banka onayı satın almayı iptal ettirmesin), `ShareActivity` `CLEAR_TOP | SINGLE_TOP`. v18 / 15.7.

## Vercel ortam değişkenleri (kullanıcı girer)
| Ad | Nerede | Ne |
|---|---|---|
| `REVENUECAT_SECRET_KEY` | Production + Preview | RevenueCat → API keys → gizli (V1) anahtar |
| `REVENUECAT_WEBHOOK_AUTH` | Production + Preview | Kullanıcının belirlediği uzun rastgele metin; RevenueCat webhook "Authorization header" ile aynı |
| `PLUS_TEST_MODE=1` | yalnızca Preview (isteğe bağlı) | Eski test anahtarı |

## Yayına kadar kalanlar (sırayla)
1. v17 AAB kapalı teste yüklenir (Play'de abonelik oluşturma ancak ondan sonra açılır).
2. Play'de 6 abonelik: `tk_plus_individual`, `tk_plus_family_2` … `tk_plus_family_6`; her birinde `monthly` ve `yearly` temel plan (otomatik yenilenen); yıllıklara 3 günlük ücretsiz deneme teklifi (yeni müşteri). **Kimlikler sonradan değiştirilemez.**
3. RevenueCat: ürünleri içe aktar, hepsini `tarif_kutusu_plus` hakkına bağla, webhook'u ekle (`https://tarifkutusu.app/api/profile?billing=webhook`), Google developer notifications'ı bağla (dönem sonu değişiklikleri için şart). _18 Aralık 2026: Google developer notifications bağlandı (topic `Play-Store-Notifications`, Play'e yazıldı, Pub/Sub Publisher izni verildi, test bildirimi RevenueCat'te alındı). Ürün içe aktarma ve webhook hâlâ bekliyor._ _18 Aralık 2026: Play'de 6 abonelik + 12 temel plan (yıllıklarda 3 gün `free-trial-3d` teklifi) etkin; RevenueCat'e 12 ürün içe aktarıldı ve `tarif_kutusu_plus` hakkına bağlandı. Kalan: webhook (Authorization değerini kullanıcı girer) + Vercel env'leri._
4. Env'ler girilir, Preview'da lisanslı test hesabıyla satın alma / artırma / azaltma / iptal / geri yükleme denenir.
5. Vercel Pro (Hobby ticari kullanıma kapalı), Play Data Safety formunda satın alma geçmişi beyanı.
6. Web yayını v17 ile aynı zamana denk getirilir: **yayınla birlikte test Plus'ı kullanan herkesin Plus'ı kapanır** (gerekirse RevenueCat panelinden hediye hak verilebilir).

## Yayın adayı `release/v19` (21 Aralık 2026)
- `feature/plus-subscription` + `feature/qr-offline` birleştirildi; `versionCode 19` / `16.1`. 658 test (1 atlandı), lint, derleme, yerel tarayıcı testi 19/19.
- AAB: `android-capacitor-builds\tarif-kutusu-v19-plus.aab` (Play alpha kanalında TASLAK sürüm olarak duruyor, incelemeye gönderilmedi).
- Play Data Safety'ye "İşlem geçmişi" eklendi (kaydedildi, incelemeye gönderilmedi). Play imza SHA-1'i Firebase'de kayıtlı.
- Kalan: Vercel env'leri + RevenueCat webhook'u (oturum açılmalı) → main (onay ister) → v19 kapalı test + lisanslı test hesabıyla satın alma → üretim. Yeni özelliklerin telefon testleri tamamlanmadı (`docs/qr-ve-cevrimdisi.md`, `docs/kategori-puf-elimde.md`).
- 21 Aralık (akşam): v19 kapalı test + Data Safety Google incelemesine gönderildi. Kullanıcı RevenueCat/Vercel anahtarlarını girdiğini bildirdi (doğrulanmadı; main yayınından sonra webhook ucu yanlış anahtarla 401 vermeli, 503 = env yok). Kullanıcı canlıya alma onayı VERMEDİ.
- 24 Aralık: `preview.tarifkutusu.app` → `release/v19`; Play lisans testi listesi ve yönetilen yayınlama açık; RevenueCat (12 ürün, webhook, V1 anahtar) ve Vercel env adları panelden doğrulandı. Telefon testleri (QR, çevrimdışı, aile) geçti **[kullanıcı]**. Bulunan hata: İngilizcede bir yapılış adımı Türkçe kalıyordu; olası neden katı sayı denetimi ("su bardağı" → "glass (200 ml)", sıra değişimi). Düzeltme: `sameProseNumbers` + kalan adımlara tek ek çeviri; tarif çeviri önbelleği `r:v3`. Telefonda yeniden kontrol bekliyor.
