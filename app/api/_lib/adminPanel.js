import { redisCommand } from "./redis.js";
import { adminAuthorized, collectStats } from "./adminStats.js";

// /api/profile?admin=panel — telefondaki yönetim paneli (/panel) için.
//   GET  → { stats, content }: canlı sayılar + elle tutulan panel içeriği
//   POST → { updates, installs, reviews }: içeriği değiştirir (masaüstündeki
//          panelin yenileme betiği gönderir)
// İçerik depoya ya da herkese açık statik dosyaya konmaz; yalnızca
// ADMIN_STATS_KEY taşıyan istek okuyabilir/yazabilir.

export const PANEL_CONTENT_KEY = "admin:panel-content";
const MAX_BYTES = 200_000;
const LISTS = ["updates", "installs", "reviews"];

function cleanContent(body) {
  const out = {};
  for (const name of LISTS) {
    const list = body?.[name];
    if (!Array.isArray(list) || !list.every((x) => x && typeof x === "object" && !Array.isArray(x))) return null;
    out[name] = list;
  }
  return out;
}

export async function adminPanelHandler(req, res) {
  if (!adminAuthorized(req)) {
    res.status(401).json({ error: "Yetkisiz." });
    return;
  }
  try {
    if (req.method === "GET") {
      const [stats, raw] = await Promise.all([collectStats(), redisCommand(["GET", PANEL_CONTENT_KEY])]);
      res.status(200).json({ stats, content: raw ? JSON.parse(raw) : null });
      return;
    }
    if (req.method === "POST") {
      const content = cleanContent(req.body);
      if (!content) {
        res.status(400).json({ error: "Geçersiz içerik." });
        return;
      }
      const value = JSON.stringify(content);
      if (Buffer.byteLength(value) > MAX_BYTES) {
        res.status(413).json({ error: "İçerik çok büyük." });
        return;
      }
      await redisCommand(["SET", PANEL_CONTENT_KEY, value]);
      res.status(200).json({ ok: true });
      return;
    }
    res.status(405).json({ error: "Yalnızca GET ve POST." });
  } catch (e) {
    console.error(JSON.stringify({ tag: "admin-panel", error: e?.message, detail: e?.detail }));
    res.status(e.status || 502).json({ error: "Panel verisi okunamadı." });
  }
}
