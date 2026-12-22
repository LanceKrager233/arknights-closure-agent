import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const POOL_PATH = path.join(DIR, "data", "recruit-pool.json");

const TAG_ALIASES = new Map([
  ["高资", "高级资深干员"],
  ["高资词条", "高级资深干员"],
  ["高级资深", "高级资深干员"],
  ["资深", "资深干员"],
  ["快活", "快速复活"],
  ["快速复活", "快速复活"],
  ["小车", "支援机械"],
  ["支援车", "支援机械"],
  ["机械", "支援机械"],
  ["机器人", "支援机械"],
  ["近战", "近战位"],
  ["近战位", "近战位"],
  ["远程", "远程位"],
  ["远程位", "远程位"],
  ["回费", "费用回复"],
  ["费用回复", "费用回复"],
  ["先锋", "先锋干员"],
  ["近卫", "近卫干员"],
  ["重装", "重装干员"],
  ["狙击", "狙击干员"],
  ["术师", "术师干员"],
  ["术士", "术师干员"],
  ["医疗", "医疗干员"],
  ["奶", "医疗干员"],
  ["辅助", "辅助干员"],
  ["特种", "特种干员"],
]);

let cachedPool = null;
function loadPool() {
  if (cachedPool) return cachedPool;
  cachedPool = JSON.parse(readFileSync(POOL_PATH, "utf8"));
  return cachedPool;
}

export function normalizeRecruitTag(raw) {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().normalize("NFKC");
  if (!cleaned) return null;
  const pool = loadPool();
  if (pool.tags.includes(cleaned)) return cleaned;
  return TAG_ALIASES.get(cleaned) || null;
}

export function parseRecruitQuery(input) {
  const pool = loadPool();
  const rawList = Array.isArray(input) ? input : String(input || "").split(/[,，、/;；|\s]+/u);
  const found = new Set();
  for (const piece of rawList) {
    const tag = normalizeRecruitTag(piece);
    if (tag) found.add(tag);
  }
  if (!Array.isArray(input) && found.size < 5) {
    const normalized = String(input || "").normalize("NFKC");
    const known = [...pool.tags, ...TAG_ALIASES.keys()].sort((a, b) => b.length - a.length);
    let cursor = normalized;
    for (const token of known) {
      if (!cursor.includes(token)) continue;
      const mapped = normalizeRecruitTag(token);
      if (mapped) found.add(mapped);
      cursor = cursor.replaceAll(token, " ");
    }
  }
  return [...found].slice(0, 6);
}

function tagCombos(tags, maxLen = 3) {
  const out = [];
  const n = tags.length;
  for (let i = 0; i < n; i++) {
    out.push([tags[i]]);
    if (maxLen < 2) continue;
    for (let j = i + 1; j < n; j++) {
      out.push([tags[i], tags[j]]);
      if (maxLen < 3) continue;
      for (let k = j + 1; k < n; k++) {
        out.push([tags[i], tags[j], tags[k]]);
      }
    }
  }
  return out;
}

export function calculateRecruitTags(inputTags) {
  const tags = parseRecruitQuery(inputTags);
  const pool = loadPool();
  if (!tags.length) {
    return {
      tags: [],
      combos: [],
      source: pool.source,
      syncedAt: pool.syncedAt,
      error: "未识别到有效的公开招募词条（如：高级资深干员、资深干员、控场、快速复活、近战位 等）。",
    };
  }

  const combos = [];
  for (const combo of tagCombos(tags, 3)) {
    const hasTop = combo.includes("高级资深干员");
    const hasRobotTag = combo.includes("支援机械");
    // Arknights rule: 6★ operators only appear when "高级资深干员" is explicitly selected.
    const matched = pool.operators.filter((op) => {
      if (op.rarity === 6 && !hasTop) return false;
      return combo.every((t) => op.tags.includes(t));
    });
    if (!matched.length) continue;

    const nonOne = matched.filter((op) => op.rarity >= 3);
    const rarities9h = hasRobotTag
      ? matched.map((op) => op.rarity)
      : nonOne.length
        ? nonOne.map((op) => op.rarity)
        : matched.map((op) => op.rarity);
    const minRarity = Math.min(...rarities9h);
    const maxRarity = Math.max(...matched.map((op) => op.rarity));
    const robotOnly = matched.every((op) => op.rarity === 1);
    const priority =
      minRarity >= 6 ? 600 :
      minRarity === 5 ? 500 :
      minRarity === 4 ? 400 :
      robotOnly || (hasRobotTag && matched.some((op) => op.rarity === 1)) ? 350 :
      minRarity * 100;

    combos.push({
      tags: combo,
      minRarity,
      maxRarity,
      priority,
      recommendedHours: robotOnly || hasRobotTag ? "3:50" : "9:00",
      guaranteed: minRarity >= 4 || robotOnly,
      operators: matched.map((op) => ({
        id: op.id,
        name: op.name,
        rarity: op.rarity,
        exclusive: op.exclusive,
      })),
    });
  }

  combos.sort((a, b) =>
    b.priority - a.priority ||
    b.maxRarity - a.maxRarity ||
    a.operators.length - b.operators.length ||
    a.tags.length - b.tags.length
  );

  return {
    tags,
    combos,
    highlights: combos.filter((c) => c.minRarity >= 4 || c.tags.includes("支援机械") || c.operators.every((o) => o.rarity === 1)).slice(0, 10),
    source: pool.source,
    syncedAt: pool.syncedAt,
  };
}

export function formatRecruitReply(result) {
  if (result.error) return result.error;
  const header = `识别到词条：**${result.tags.join(" / ")}**`;
  const list = result.highlights.length ? result.highlights : result.combos.slice(0, 5);
  if (!list.length) return `${header}\n当前词条组合没有匹配到公招干员。`;

  const lines = [header, ""];
  if (result.highlights.length) {
    lines.push("必出高星 / 稀有锁定组合：");
    for (const c of result.highlights.slice(0, 8)) {
      const badge = c.minRarity >= 4 ? `保底 ${c.minRarity}★` : `1★ 小车/限定`;
      const ops = c.operators.slice(0, 10).map((o) => `${o.name}(${o.rarity}★${o.exclusive ? "·公招限定" : ""})`).join("、");
      const tail = c.operators.length > 10 ? ` 等${c.operators.length}人` : "";
      lines.push(`- **${c.tags.join(" + ")}** 〔${badge} · 建议拉${c.recommendedHours}〕：${ops}${tail}`);
    }
  } else {
    lines.push("当前未锁出保底 4★ 以上或支援机械组合，常规可拉满 9:00（最高匹配示例）：");
    for (const c of list.slice(0, 4)) {
      const ops = c.operators.slice(0, 8).map((o) => `${o.name}(${o.rarity}★)`).join("、");
      lines.push(`- ${c.tags.join(" + ")}：${ops}${c.operators.length > 8 ? ` 等${c.operators.length}人` : ""}`);
    }
  }
  return lines.join("\n");
}

export const recruitCalcTool = createTool({
  id: "calculate_recruit_tags",
  description: "计算明日方舟公开招募（公招）词条组合，按国服官方最新可招募池准确筛选锁 6★（高级资深干员）、必出 5★/4★ 及支援机械组合，无需猜测。",
  inputSchema: z.object({
    tags: z.string().trim().min(1).max(200).describe("公招词条列表，如：高级资深干员 输出 近战位 控场 生存"),
  }),
  execute: async ({ tags }) => calculateRecruitTags(tags),
});
