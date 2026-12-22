import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { loadPenguinData, resolveStageId } from "./penguin-stats.mjs";
import { snapshot } from "./player-store.mjs";

const COPILOT_API = "https://prts.maa.plus";

function copilotDir() {
  return path.join(process.env.LOCALAPPDATA || homedir(), "RIIC-Butler", "copilots");
}

async function fetchCopilotJson(url, signal) {
  const combined = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(12000)])
    : AbortSignal.timeout(12000);
  const res = await fetch(url, {
    headers: { "user-agent": "arknights-closure-agent/1.0 (+prts-copilot)" },
    signal: combined,
  });
  if (!res.ok) throw new Error(`PRTS Copilot HTTP ${res.status}`);
  return res.json();
}

function parseCopilotContent(raw) {
  if (!raw) return {};
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

export function extractCopilotOperators(doc) {
  const list = [];
  const seen = new Set();
  for (const op of doc?.opers || []) {
    if (op?.name && !seen.has(op.name)) {
      seen.add(op.name);
      list.push({ name: op.name, skill: op.skill ?? null, skillUsage: op.skill_usage ?? null });
    }
  }
  for (const group of doc?.groups || []) {
    for (const op of group?.opers || []) {
      if (op?.name && !seen.has(op.name)) {
        seen.add(op.name);
        list.push({ name: op.name, group: group.name || "", skill: op.skill ?? null });
      }
    }
  }
  return list;
}

export function checkBoxCompatibility(requiredOpers, roleId) {
  if (!roleId) return { checked: false, owned: [], missing: [] };
  const box = snapshot(roleId, "OperBox");
  if (!box?.data?.length) return { checked: false, observed: null, owned: [], missing: [] };
  const map = new Map(box.data.map((o) => [o.name, o]));
  const owned = [];
  const missing = [];
  for (const op of requiredOpers) {
    const mine = map.get(op.name);
    if (mine) owned.push({ name: op.name, elite: mine.elite ?? null, level: mine.level ?? null });
    else missing.push(op.name);
  }
  return {
    checked: true,
    observed: box.observed,
    ownedCount: owned.length,
    totalCount: requiredOpers.length,
    allOwned: missing.length === 0,
    owned,
    missing,
  };
}

export async function searchCopilots({ stage, keyword, orderBy = "hot", limit = 5, roleId = null, signal } = {}) {
  const stageCode = String(stage || "").trim();
  const docQuery = String(keyword || "").trim();
  let stageId = "";
  if (stageCode) {
    stageId = (await resolveStageId(stageCode, { signal })) || stageCode;
  }

  const params = new URLSearchParams({
    limit: String(Math.max(1, Math.min(limit, 10))),
    page: "1",
    order_by: orderBy === "views" ? "views" : "hot",
    desc: "true",
  });
  if (stageId) params.set("level_keyword", stageId);
  if (docQuery) params.set("document", docQuery);

  let payload = await fetchCopilotJson(`${COPILOT_API}/copilot/query?${params.toString()}`, signal);
  let rows = payload?.data?.data || [];

  // Fallback to document search when stage code isn't cleanly indexed as level_keyword
  if (!rows.length && stageCode && !docQuery) {
    const fallbackParams = new URLSearchParams({
      limit: String(Math.max(1, Math.min(limit, 10))),
      page: "1",
      order_by: orderBy === "views" ? "views" : "hot",
      desc: "true",
      document: stageCode,
    });
    payload = await fetchCopilotJson(`${COPILOT_API}/copilot/query?${fallbackParams.toString()}`, signal);
    rows = payload?.data?.data || [];
  }

  let stageMap = new Map();
  try {
    const penguin = await loadPenguinData({ signal });
    stageMap = new Map(penguin.stages.map((s) => [s.stageId, s.code]));
  } catch {}

  const items = rows.map((entry) => {
    const parsed = parseCopilotContent(entry.content);
    const opers = extractCopilotOperators(parsed);
    const boxCheck = checkBoxCompatibility(opers, roleId);
    const rawStage = parsed.stage_name || stageId || stageCode;
    return {
      id: entry.id,
      title: parsed.doc?.title || `作业 #${entry.id}`,
      details: (parsed.doc?.details || "").slice(0, 180),
      stageId: rawStage,
      stageCode: stageMap.get(rawStage) || stageCode || rawStage,
      views: entry.views ?? 0,
      hotScore: Math.round((entry.hot_score ?? 0) * 10) / 10,
      ratingRatio: entry.rating_ratio != null ? Math.round(entry.rating_ratio * 100) : null,
      uploader: entry.uploader || "",
      minimumRequired: parsed.minimum_required || "",
      operators: opers.map((o) => o.name),
      uri: `maa://copilot/${entry.id}`,
      webUrl: `https://zoot.plus/copilot/${entry.id}`,
      boxCheck,
    };
  });

  if (roleId) {
    items.sort((a, b) => Number(b.boxCheck.allOwned) - Number(a.boxCheck.allOwned) || b.hotScore - a.hotScore);
  }

  return {
    source: "PRTS Copilot (prts.maa.plus)",
    stage: stageCode || null,
    stageId: stageId || null,
    total: payload?.data?.total ?? items.length,
    items,
  };
}

export async function downloadCopilotJson(id, { signal } = {}) {
  const numId = Number(id);
  if (!Number.isSafeInteger(numId) || numId <= 0) throw new Error("无效的作业 ID。");
  const payload = await fetchCopilotJson(`${COPILOT_API}/copilot/get/${numId}`, signal);
  const raw = payload?.data?.content;
  const parsed = parseCopilotContent(raw);
  if (!parsed || typeof parsed !== "object" || !parsed.stage_name) {
    throw new Error(`未获取到作业 #${numId} 的有效 JSON 内容。`);
  }
  const dir = copilotDir();
  await mkdir(dir, { recursive: true });
  const filePath = path.join(dir, `maa-copilot-${numId}.json`);
  await writeFile(filePath, JSON.stringify(parsed, null, 2) + "\n", "utf8");
  return {
    id: numId,
    title: parsed.doc?.title || `作业 #${numId}`,
    stageId: parsed.stage_name,
    uri: `maa://copilot/${numId}`,
    filePath,
    operators: extractCopilotOperators(parsed).map((o) => o.name),
  };
}

export function formatCopilotReply(result) {
  if (!result.items.length) {
    return `在 MAA 神秘代码站（prts.maa.plus）暂未检索到“${result.stage || ""}”相关自动抄作业方案。`;
  }
  const lines = [`已在 **PRTS Copilot** 检索到 ${result.items.length} 份参考方案：`, ""];
  for (const item of result.items) {
    const rating = item.ratingRatio != null ? `好评率 ${item.ratingRatio}%` : "";
    const ops = item.operators.length ? item.operators.join(" / ") : "未知干员";
    let boxBadge = "";
    if (item.boxCheck.checked) {
      boxBadge = item.boxCheck.allOwned
        ? " · ✅ **你的干员库全员已持有**"
        : ` · ⚠️ 缺 ${item.boxCheck.missing.join("、")}`;
    }
    lines.push(
      `- **#${item.id} ${item.title}**（\`${item.stageCode}\` · ${item.views} 浏览${rating ? ` · ${rating}` : ""}${boxBadge}）`,
      `  干员：${ops} | MAA 神秘代码：\`${item.uri}\``
    );
  }
  lines.push("", "复制 `maa://copilot/编号` 到 MAA「自动抄作业」，或告诉我「下载作业 #编号」保存到本地。");
  return lines.join("\n");
}

export function copilotSearchTool(roleId = null) {
  return createTool({
    id: "search_maa_copilot",
    description: "从开源 PRTS Copilot (prts.maa.plus) 检索关卡自动战斗作业，返回 MAA 神秘代码 maa://copilot/ID，并对照博士本地干员库检查是否缺干员。",
    inputSchema: z.object({
      stage: z.string().trim().max(40).optional().describe("关卡代号或 ID，如 1-7、JT8-2、H7-4、SV-5"),
      keyword: z.string().trim().max(80).optional().describe("标题或干员关键词，如：羽毛笔单人、双核、少人"),
      orderBy: z.enum(["hot", "views"]).optional().describe("排序方式，hot(热门) 或 views(浏览量)"),
      limit: z.number().int().min(1).max(8).optional().describe("返回数量，默认 5"),
    }),
    execute: async ({ stage, keyword, orderBy, limit }, { abortSignal } = {}) =>
      searchCopilots({ stage, keyword, orderBy: orderBy ?? "hot", limit: limit ?? 5, roleId, signal: abortSignal }),
  });
}
