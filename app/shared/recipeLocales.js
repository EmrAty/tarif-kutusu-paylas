// Tarif İÇERİĞİ dilleri (arayüz dilinden ayrı): kayıtlı tarif hangi dilde yazıldı,
// hangi alanları çevrilebilir, çeviride hangi sayılar korunmalı. Hem istemci
// (src/recipeLocale.js) hem sunucu (api/translate-recipe.js) buradan okur.
//
// Yeni dil eklemek (ör. "es"): CONTENT_LANGUAGES'e bir satır + src/recipeLocale.js'teki
// birim sözlüğüne o dilin karşılıkları. Başka yerde dil listesi yok.

export const CONTENT_LANGUAGES = {
  tr: { name: "Turkish", extractInstruction: "Tüm metinler Türkçe olsun." },
  en: {
    name: "English",
    extractInstruction:
      "Kullanıcıya görünen TÜM metinler (başlık, malzeme adları, malzeme miktarlarının yazılışı, yapılış adımları, püf noktaları, assumptions) İngilizce olsun; kaynak başka dilde olsa bile İngilizceye çevir. Sayıları ASLA değiştirme. Birimleri doğal İngilizceyle yaz (\"yemek kaşığı\" → \"tbsp\", \"çay kaşığı\" → \"tsp\", \"diş\" → \"clove\"); \"adet\" kelimesini hiç yazma (\"2 adet\" → \"2\"); Türk bardak ölçülerini \"cup\" diye YAZMA, \"glass (200 ml)\" (su bardağı) ve \"tea glass (100 ml)\" (çay bardağı) yaz.",
  },
};
export const DEFAULT_CONTENT_LANG = "tr";
export const isContentLanguage = (lang) => Object.prototype.hasOwnProperty.call(CONTENT_LANGUAGES, lang);

// Kayıtlı tarifin içerik dili. `content_lang` alanı bu özellikten önce yoktu; o
// tariflerin hepsi Türkçe üretildi (prompt "Tüm metinler Türkçe olsun" diyordu),
// bu yüzden alan yoksa Türkçe sayılır.
export function contentLangOf(recipe) {
  return recipe && isContentLanguage(recipe.content_lang) ? recipe.content_lang : DEFAULT_CONTENT_LANG;
}

// Porsiyon gerekçesi (servings_note) içerik dilinden bağımsız olarak her zaman
// shared/portionEstimate.js tarafından Türkçe üretilir.
export const SERVINGS_NOTE_LANG = "tr";

const str = (v) => (typeof v === "string" ? v : "");

// Malzeme bölüm adları, tarifte ilk görülüş sırasıyla, tekrarsız.
export function groupNamesOf(ingredients) {
  const out = [];
  for (const i of Array.isArray(ingredients) ? ingredients : []) {
    const g = str(i && i.group).trim();
    if (g && !out.includes(g)) out.push(g);
  }
  return out;
}

// Hedef dile çevrilmesi gereken alanlar. Çevrilecek bir şey yoksa null.
// Sayısal alanlar (porsiyon, besin değerleri, kimlikler, linkler) hiç dahil değil.
export function translationPayload(recipe, target) {
  if (!recipe || !isContentLanguage(target)) return null;
  const contentNeeds = contentLangOf(recipe) !== target;
  const noteNeeds = !!str(recipe.servings_note).trim() && SERVINGS_NOTE_LANG !== target;
  if (!contentNeeds && !noteNeeds) return null;
  const ingredients = Array.isArray(recipe.ingredients) ? recipe.ingredients : [];
  const instructions = Array.isArray(recipe.instructions) ? recipe.instructions : [];
  // Bölüm adları ("Sos", "Kaplama") ayrı bir listede çevrilir. Bölümü olmayan (eski) tarifte
  // anahtar hiç eklenmez: çevrilecek metin, dolayısıyla önbellek anahtarı eskisiyle aynı kalır.
  const groups = contentNeeds ? groupNamesOf(ingredients) : [];
  // Püf noktaları da aynı kural: alan yoksa anahtar eklenmez (eski önbellek anahtarı korunur).
  const tips = contentNeeds && Array.isArray(recipe.tips) ? recipe.tips.filter((t) => typeof t === "string" && t.trim()) : [];
  return {
    title: contentNeeds ? str(recipe.title) : "",
    ingredients: contentNeeds ? ingredients.map((i) => ({ name: str(i && i.name), amount: str(i && i.amount) })) : [],
    ...(groups.length ? { groups } : {}),
    instructions: contentNeeds ? instructions.map(str) : [],
    assumptions: contentNeeds ? str(recipe.assumptions) : "",
    servings_note: noteNeeds ? str(recipe.servings_note) : "",
    ...(tips.length ? { tips } : {}),
  };
}

// Metindeki sayılar (sıralı, ondalık virgül/nokta aynı sayılır, kesir glifleri dahil).
// Çeviri bir alanda sayıları değiştirmişse o alan kullanılmaz, asıl metin gösterilir.
const GLYPHS = { "½": "0.5", "¼": "0.25", "¾": "0.75", "⅓": "0.333", "⅔": "0.667", "⅛": "0.125" };
export function numbersOf(text) {
  const out = [];
  const re = /\d+(?:[.,]\d+)?|[½¼¾⅓⅔⅛]/g;
  let m;
  while ((m = re.exec(str(text)))) out.push(GLYPHS[m[0]] || String(Number(m[0].replace(",", "."))));
  return out.join("|");
}
export const sameNumbers = (a, b) => numbersOf(a) === numbersOf(b);

// Cümleler (adım, püf noktası, not) için sayı denetimi: anlam aynıysa yazım farkı kabul edilir.
//  - sıra değişebilir ("180 derecede 20 dakika" → "20 minutes at 180 degrees")
//  - kesir yazımı ("1/2" = "½" = "0.5", "1 1/2" = "1½" = "1.5")
//  - prompt'un istediği ölçü notları ("su bardağı" → "glass (200 ml)")
//  - yazıyla sayı ("iki dakika" → "2 minutes", "3 parts" ← "üç parça")
// Kaynakta karşılığı olmayan ya da kaybolan her sayı yine reddedilir.
const VOLUME_NOTES = /\(\s*(?:200|100|10|240)\s*ml\s*\)/gi;
const NUMBER_WORDS = {
  yarım: 0.5, half: 0.5, çeyrek: 0.25, quarter: 0.25,
  bir: 1, one: 1, iki: 2, ikiye: 2, two: 2, üç: 3, üçe: 3, three: 3, dört: 4, dörde: 4, four: 4,
  beş: 5, five: 5, altı: 6, six: 6, yedi: 7, seven: 7, sekiz: 8, eight: 8, dokuz: 9, nine: 9, ten: 10,
};
const round3 = (n) => String(Math.round(n * 1000) / 1000);
function proseNumbers(text) {
  const out = [];
  const rest = str(text).replace(
    /(?:(\d+)\s+)?(\d+)\s*[/⁄]\s*(\d+)|(\d+)?\s*([½¼¾⅓⅔⅛])|(\d+(?:[.,]\d+)?)/g,
    (m, whole, a, b, glyphWhole, glyph, plain) => {
      if (b) out.push(round3(Number(whole || 0) + (Number(b) ? Number(a) / Number(b) : 0)));
      else if (glyph) out.push(round3(Number(glyphWhole || 0) + Number(GLYPHS[glyph])));
      else out.push(round3(Number(plain.replace(",", "."))));
      return " ";
    }
  );
  const words = (rest.toLocaleLowerCase("tr").match(/\p{L}+/gu) || []).filter((w) => Object.hasOwn(NUMBER_WORDS, w)).map((w) => round3(NUMBER_WORDS[w]));
  return { digits: out, words };
}
// a'da olup b'de karşılığı olmayanlar (tekrar sayısı dahil).
function without(a, b) {
  const left = [...b];
  return a.filter((x) => {
    const i = left.indexOf(x);
    if (i < 0) return true;
    left.splice(i, 1);
    return false;
  });
}
export function sameProseNumbers(source, translated) {
  const check = (a, b) => {
    const s = proseNumbers(a);
    const t = proseNumbers(b);
    return !without(without(t.digits, s.digits), s.words).length && !without(without(s.digits, t.digits), t.words).length;
  };
  return check(source, translated) || check(str(source).replace(VOLUME_NOTES, ""), str(translated).replace(VOLUME_NOTES, ""));
}
