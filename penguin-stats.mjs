import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { canonicalMaterialName } from "./inventory.mjs";

const PENGUIN_BASE = "https://penguin-stats.io/PenguinStats/api/v2";
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const memoryCache = new Map();

function cacheFilePath() {
  const root = path.join(process.env.LOCALAPPDATA || homedir(), "RIIC-Butler", "cache");
  return path.join(root, "penguin-cn.json");
}

async function fetchJson(url, signal) {
  const combined = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(12000)])
    : AbortSignal.timeout(12000);
  const res = await fetch(url, {
    headers: { "user-agent": "arknights-closure-agent/1.0 (+penguin-stats-v2)" },
    signal: combined,
  });
  if (!res.ok) throw new Error(`Penguin Stats HTTP ${res.status} for ${url}`);
  return res.json();
}

export async function loadPenguinData({ refresh = false, signal } = {}) {
  const file = cacheFilePath();
  const now = Date.now();
  const mem = memoryCache.get(file);
  if (!refresh && mem && now - mem.fetchedAt < CACHE_TTL_MS) return { ...mem, stale: false };

  let disk = null;
  try {
    disk = JSON.parse(await readFile(file, "utf8"));
    if (!refresh && disk?.fetchedAt && now - disk.fetchedAt < CACHE_TTL_MS) {
      memoryCache.set(file, disk);
      return { ...disk, stale: false };
    }
  } catch {}

  try {
    const [items, zones, stages, matrixRes] = await Promise.all([
      fetchJson(`${PENGUIN_BASE}/items`, signal),
      fetchJson(`${PENGUIN_BASE}/zones`, signal),
      fetchJson(`${PENGUIN_BASE}/stages?server=CN`, signal),
      fetchJson(`${PENGUIN_BASE}/result/matrix?server=CN&show_closed_zones=false`, signal),
    ]);
    const payload = {
      fetchedAt: now,
      items: items.map((i) => ({ itemId: i.itemId, name: i.name, rarity: i.rarity, itemType: i.itemType, alias: i.alias?.zh || [] })),
      zones: zones.map((zItem) => ({ zoneId: zItem.zoneId, type: zItem.type, zoneName: zItem.zoneName })),
      stages: stages.map((s) => ({
        stageId: s.stageId,
        zoneId: s.zoneId,
        stageType: s.stageType,
        code: s.code,
        apCost: s.apCost,
        minClearTime: s.minClearTime,
        existence: s.existence?.CN,
      })),
      matrix: Array.isArray(matrixRes?.matrix) ? matrixRes.matrix : [],
    };
    memoryCache.set(file, payload);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(payload), "utf8");
    return { ...payload, stale: false };
  } catch (error) {
    if (disk?.stages?.length) {
      memoryCache.set(file, disk);
      return { ...disk, stale: true, warning: error.message };
    }
    throw error;
  }
}

export async function resolveStageId(input, { signal } = {}) {
  const raw = String(input || "").trim();
  if (!raw) return null;
  if (/^(main|act\d+\w*|wk_\w+|tough|camp)_[A-Za-z0-9-]+$/i.test(raw)) return raw;

  const upper = raw.toUpperCase();
  try {
    const data = await loadPenguinData({ signal });
    const exact = data.stages.find(
      (s) => String(s.code || "").toUpperCase() === upper || s.stageId.toUpperCase() === upper
    );
    if (exact) return exact.stageId;
  } catch {}

  const mainMatch = upper.match(/^(?:MAIN_)?(\d+)-(\d+)$/);
  if (mainMatch) {
    return `main_${mainMatch[1].padStart(2, "0")}-${mainMatch[2].padStart(2, "0")}`;
  }
  return raw;
}

export function resolveItem(query, data) {
  const trimmed = String(query || "").trim();
  if (!trimmed) return null;
  const canonical = canonicalMaterialName(trimmed);
  const items = data.items || [];
  return (
    items.find((i) => i.name === canonical || i.name === trimmed || i.itemId === trimmed) ||
    items.find((i) => (i.alias || []).some((a) => a.toLowerCase() === trimmed.toLowerCase())) ||
    items.find((i) => i.name.includes(canonical) || i.name.includes(trimmed)) ||
    null
  );
}

export async function findFarmingStages(materialQuery, { limit = 6, minSamples = 30, includeClosed = false, signal } = {}) {
  const data = await loadPenguinData({ signal });
  const item = resolveItem(materialQuery, data);
  if (!item) {
    return {
      query: materialQuery,
      item: null,
      recommended: [],
      error: `企鹅物流中未找到材料“${materialQuery}”。`,
    };
  }

  const stageById = new Map(data.stages.map((s) => [s.stageId, s]));
  const zoneById = new Map(data.zones.map((zItem) => [zItem.zoneId, zItem]));
  const now = Date.now();
  const rows = [];

  for (const row of data.matrix) {
    if (row.itemId !== item.itemId || row.quantity <= 0 || row.times < minSamples) continue;
    const isClosed = row.end !== null && row.end !== undefined && row.end <= now;
    if (isClosed && !includeClosed) continue;
    const stage = stageById.get(row.stageId);
    if (!stage || !Number.isFinite(stage.apCost) || stage.apCost <= 0) continue;
    if (stage.stageId.startsWith("tough_") && !includeClosed) continue;

    const dropRate = row.quantity / row.times;
    const expectedSanity = stage.apCost / dropRate;
    const zone = zoneById.get(stage.zoneId);
    rows.push({
      stageId: stage.stageId,
      code: stage.code,
      zoneName: zone?.zoneName || stage.zoneId,
      stageType: stage.stageType,
      apCost: stage.apCost,
      samples: row.times,
      drops: row.quantity,
      dropRate: Math.round(dropRate * 1000) / 1000,
      dropPct: Math.round(dropRate * 1000) / 10,
      expectedSanity: Math.round(expectedSanity * 10) / 10,
      minClearSeconds: stage.minClearTime ? Math.round(stage.minClearTime / 1000) : null,
      open: !isClosed,
    });
  }

  rows.sort((a, b) => a.expectedSanity - b.expectedSanity || b.dropRate - a.dropRate || b.samples - a.samples);

  return {
    source: "Penguin Statistics v2 (CN)",
    fetchedAt: new Date(data.fetchedAt).toISOString(),
    stale: Boolean(data.stale),
    item: { itemId: item.itemId, name: item.name, rarity: item.rarity },
    recommended: rows.slice(0, Math.max(1, Math.min(limit, 12))),
  };
}

export function formatFarmingReply(result) {
  if (result.error) return result.error;
  if (!result.recommended.length) {
    return `企鹅物流国服当前开放关卡中暂无 **${result.item.name}** 的有效常规刷图样本（可能需在合成站或限定活动获取）。`;
  }
  const lines = [
    `**${result.item.name}** 企鹅物流刷图效率排行（国服开放关卡，单件期望理智越低越划算）：`,
    "",
    "| 关卡 | 章节/区域 | 单次理智 | 掉率 | 单件期望理智 | 样本数 |",
    "| :--- | :--- | ---: | ---: | ---: | ---: |",
  ];
  for (const r of result.recommended) {
    lines.push(`| **${r.code}** | ${r.zoneName} | ${r.apCost} | ${r.dropPct}% | **${r.expectedSanity}** | ${r.samples} |`);
  }
  const best = result.recommended[0];
  lines.push("", `最推荐优先刷 **${best.code}**（约 ${best.expectedSanity} 理智/个）。需要可直接叫我生成 MAA「${best.code}」刷图任务或搜索该关 MAA 作业。`);
  return lines.join("\n");
}

export const penguinFarmingTool = createTool({
  id: "find_farming_stages",
  description: "查询企鹅物流统计（Penguin Statistics API v2）实时掉率，计算某养成材料的国服最优刷图关卡与单件期望理智。",
  inputSchema: z.object({
    material: z.string().trim().min(1).max(80).describe("材料名称或常见别名，例如：扭转醇、固源岩组、异铁组、RMA70-12"),
    limit: z.number().int().min(1).max(10).optional().describe("返回推荐关卡数量，默认 6"),
  }),
  execute: async ({ material, limit }, { abortSignal } = {}) =>
    findFarmingStages(material, { limit: limit ?? 6, signal: abortSignal }),
});
