import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(DIR, "data");
const GAMEDATA_BASE = "https://raw.githubusercontent.com/Kengxxiao/ArknightsGameData/master/zh_CN/gamedata/excel";

const PROFESSION_TAGS = {
  PIONEER: "先锋干员",
  WARRIOR: "近卫干员",
  TANK: "重装干员",
  SNIPER: "狙击干员",
  CASTER: "术师干员",
  MEDIC: "医疗干员",
  SUPPORT: "辅助干员",
  SPECIAL: "特种干员",
};

const POSITION_TAGS = {
  MELEE: "近战位",
  RANGED: "远程位",
};

function parseRarity(rarity) {
  if (typeof rarity === "number") return rarity <= 6 ? rarity : Math.max(1, rarity - 0);
  const match = String(rarity || "").match(/TIER_(\d+)/);
  return match ? Number(match[1]) : 0;
}

export function buildRecruitPool(gachaTable, characterTable) {
  const byName = new Map();
  for (const [id, char] of Object.entries(characterTable || {})) {
    if (!char || char.profession === "TOKEN" || char.profession === "TRAP" || !char.name) continue;
    if (!byName.has(char.name)) byName.set(char.name, { id, ...char });
  }

  const operators = [];
  const seenNames = new Set();
  const detail = String(gachaTable?.recruitDetail || "");
  for (const rawSection of detail.split(/-{5,}/)) {
    const clean = rawSection.replace(/<[^>]+>/g, "").trim();
    const match = clean.match(/^(★+)\s*(?:\\n|\n)([\s\S]+)$/);
    if (!match) continue;
    const stars = match[1].length;
    const names = match[2].split("/").map((item) => item.trim()).filter(Boolean);
    for (const name of names) {
      if (seenNames.has(name)) continue;
      seenNames.add(name);
      const char = byName.get(name);
      if (!char) continue;
      const rarity = parseRarity(char.rarity) || stars;
      const tags = new Set();
      if (PROFESSION_TAGS[char.profession]) tags.add(PROFESSION_TAGS[char.profession]);
      if (POSITION_TAGS[char.position]) tags.add(POSITION_TAGS[char.position]);
      if (rarity === 6) tags.add("高级资深干员");
      if (rarity === 5) tags.add("资深干员");
      if (rarity === 1) tags.add("支援机械");
      for (const t of char.tagList || []) {
        if (t) tags.add(t);
      }
      operators.push({
        id: char.id,
        name,
        rarity,
        profession: char.profession,
        position: char.position,
        exclusive: Boolean(char.isNotObtainable),
        tags: [...tags],
      });
    }
  }

  const allTags = (gachaTable?.gachaTags || [])
    .map((entry) => entry?.tagName)
    .filter((name) => name && name !== "男性干员" && name !== "女性干员");

  return {
    source: "Kengxxiao/ArknightsGameData",
    syncedAt: new Date().toISOString(),
    tags: allTags,
    operators: operators.sort((a, b) => b.rarity - a.rarity || a.name.localeCompare(b.name, "zh-CN")),
  };
}

export async function syncRecruitPool({ dataDir = DATA_DIR, fetchImpl = fetch } = {}) {
  const [gachaRes, charRes] = await Promise.all([
    fetchImpl(`${GAMEDATA_BASE}/gacha_table.json`),
    fetchImpl(`${GAMEDATA_BASE}/character_table.json`),
  ]);
  if (!gachaRes.ok) throw new Error(`gacha_table fetch failed: HTTP ${gachaRes.status}`);
  if (!charRes.ok) throw new Error(`character_table fetch failed: HTTP ${charRes.status}`);
  const [gachaTable, characterTable] = await Promise.all([gachaRes.json(), charRes.json()]);
  const pool = buildRecruitPool(gachaTable, characterTable);
  await mkdir(dataDir, { recursive: true });
  const target = path.join(dataDir, "recruit-pool.json");
  await writeFile(target, JSON.stringify(pool, null, 2) + "\n", "utf8");
  return { path: target, count: pool.operators.length, tags: pool.tags.length, syncedAt: pool.syncedAt };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const info = await syncRecruitPool();
  console.log(`Synced recruit-pool.json: ${info.count} operators, ${info.tags} tags (${info.syncedAt})`);
}
