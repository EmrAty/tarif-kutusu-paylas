// i18n.jsx JSX içerdiği için node ile doğrudan yüklenemiyor; testler yalnızca
// anahtar listesini kaynaktan okur (TR ve EN blokları: her anahtar iki kez).
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../../src/i18n.jsx", import.meta.url), "utf8");
export const STRINGS_FOR_TEST = [...source.matchAll(/^\s*"([^"]+)":/gm)].map((m) => m[1]);
