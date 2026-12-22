import MiniSearch from "minisearch";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import {
  deleteLongTermMemoryRow,
  listGoals,
  listLongTermMemoryRows,
  roles,
  touchLongTermMemoryRows,
  upsertLongTermMemoryRow,
} from "./player-store.mjs";
import { readWorkingMemory, writeWorkingMemory } from "./memory-store.mjs";
import { appDataDir } from "./runtime-paths.mjs";

export const MEMORY_CATEGORIES = ["preference", "roster", "strategy", "episode", "goal", "note"];

const zhSegmenter = typeof Intl?.Segmenter === "function"
  ? new Intl.Segmenter("zh-CN", { granularity: "word" })
  : null;

function tokenizeMemoryText(value) {
  const text = String(value || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}_]+/gu, " ").trim();
  if (!text) return [];
  const out = new Set(text.match(/[a-z0-9_]+/g) ?? []);
  for (const group of text.match(/[\p{Script=Han}]+/gu) ?? []) {
    if (group.length === 1) {
      out.add(group);
      continue;
    }
    for (let i = 0; i < group.length - 1; i++) out.add(group.slice(i, i + 2));
    if (zhSegmenter) {
      for (const seg of zhSegmenter.segment(group)) {
        if (seg.isWordLike && seg.segment.length >= 2) out.add(seg.segment);
      }
    }
  }
  return [...out];
}

function tokenJaccard(a, b) {
  const setA = new Set(tokenizeMemoryText(a));
  const setB = new Set(tokenizeMemoryText(b));
  if (!setA.size || !setB.size) return 0;
  let inter = 0;
  for (const t of setA) if (setB.has(t)) inter++;
  return inter / (setA.size + setB.size - inter);
}

function cosineSim(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return 0;
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (!normA || !normB) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export async function syncMemoryMarkdown(roleId = null) {
  try {
    const dir = appDataDir();
    await mkdir(dir, { recursive: true });
    const rows = listLongTermMemoryRows(roleId);
    const working = await readWorkingMemory(roleId, "main").catch(() => null);
    const lines = [
      "# 可露希尔长期记忆档案 (OpenClaw-style MEMORY.md)",
      `> 生成时间：${new Date().toLocaleString("zh-CN", { hour12: false })} | 角色范围：${roleId || "global"}`,
      "",
      working?.content?.trim() || "",
      "",
      "## 结构化长期记忆条目",
      "",
    ];
    for (const row of rows) {
      const tags = row.tags?.length ? ` [${row.tags.join(", ")}]` : "";
      lines.push(`- **(重要度 ${row.importance}/5 · ${row.category})** ${row.content}${tags} _(调用 ${row.access_count} 次)_`);
    }
    const target = path.join(dir, roleId ? `MEMORY-${roleId.slice(0, 8)}.md` : "MEMORY.md");
    await writeFile(target, lines.join("\n") + "\n", "utf8");
    return target;
  } catch {
    return null;
  }
}

export async function rememberFact({ roleId = null, category = "note", content, importance = 3, tags = [], source = "assistant", embedding = null }) {
  const safeContent = String(content || "").trim().slice(0, 1200);
  if (!safeContent) throw new Error("记忆内容不能为空。");
  const safeCategory = MEMORY_CATEGORIES.includes(category) ? category : "note";
  const existing = listLongTermMemoryRows(roleId).filter((r) => (r.role || null) === (roleId || null) && r.category === safeCategory);

  // Deduplicate / consolidate overlapping assertions cleanly (Letta / LangMem pattern)
  let duplicate = existing.find((row) => row.content === safeContent || tokenJaccard(row.content, safeContent) >= 0.72);
  const mergedTags = duplicate
    ? [...new Set([...(duplicate.tags || []), ...(tags || [])])]
    : [...new Set(tags || [])];
  const mergedImportance = duplicate
    ? Math.max(duplicate.importance, Math.round(Number(importance) || 3))
    : Math.max(1, Math.min(5, Math.round(Number(importance) || 3)));

  const saved = upsertLongTermMemoryRow({
    ...(duplicate ? { id: duplicate.id } : {}),
    role: roleId,
    category: safeCategory,
    content: safeContent,
    tags: mergedTags,
    importance: mergedImportance,
    source,
    embedding,
  });
  await syncMemoryMarkdown(roleId);
  return {
    consolidated: Boolean(duplicate),
    id: saved.id,
    category: saved.category,
    content: saved.content,
    importance: saved.importance,
    tags: JSON.parse(saved.tags || "[]"),
  };
}

export function listMemories({ roleId = null, category = null, limit = 100 } = {}) {
  let rows = listLongTermMemoryRows(roleId);
  if (category && MEMORY_CATEGORIES.includes(category)) {
    rows = rows.filter((r) => r.category === category);
  }
  return rows.slice(0, Math.max(1, Math.min(limit, 300))).map(({ embedding, ...rest }) => rest);
}

export async function forgetMemory({ id = null, query = null, roleId = null }) {
  if (id) {
    const removed = deleteLongTermMemoryRow(id);
    if (removed) await syncMemoryMarkdown(roleId);
    return { removedCount: removed ? 1 : 0 };
  }
  if (query && String(query).trim()) {
    const hits = recallMemories(String(query), { roleId, limit: 3, touch: false });
    let count = 0;
    for (const h of hits) {
      if (h.score >= 0.45 && deleteLongTermMemoryRow(h.id)) count++;
    }
    if (count) await syncMemoryMarkdown(roleId);
    return { removedCount: count, matched: hits.slice(0, count).map((h) => h.content) };
  }
  return { removedCount: 0 };
}

export function recallMemories(query, { roleId = null, category = null, limit = 6, queryEmbedding = null, touch = true } = {}) {
  let rows = listLongTermMemoryRows(roleId);
  if (category && MEMORY_CATEGORIES.includes(category)) {
    rows = rows.filter((r) => r.category === category);
  }
  if (!rows.length) return [];

  const qTerms = tokenizeMemoryText(query);
  if (!qTerms.length) {
    return rows.slice(0, limit).map(({ embedding, ...r }) => ({ ...r, score: Math.round((r.importance / 5) * 100) / 100 }));
  }

  const mini = new MiniSearch({
    idField: "id",
    fields: ["content", "tagsText", "category"],
    storeFields: ["id"],
    tokenize: tokenizeMemoryText,
  });
  mini.addAll(rows.map((r) => ({ id: r.id, content: r.content, tagsText: (r.tags || []).join(" "), category: r.category })));

  const lexicalHits = mini.search(qTerms.join(" "), {
    boost: { tagsText: 1.8, content: 1.5, category: 1 },
    prefix: true,
    fuzzy: (t) => (/^[a-z0-9_]{4,}$/.test(t) ? 0.2 : false),
    combineWith: "OR",
  });
  const lexMap = new Map(lexicalHits.map((h) => [h.id, h.score]));
  const maxLex = Math.max(1, ...lexicalHits.map((h) => h.score));
  const now = Date.now();

  const ranked = rows.map((row) => {
    const lexNorm = (lexMap.get(row.id) || 0) / maxLex;
    const vecSim = queryEmbedding && row.embedding ? Math.max(0, cosineSim(queryEmbedding, row.embedding)) : 0;
    const relevance = queryEmbedding && row.embedding ? 0.55 * lexNorm + 0.45 * vecSim : lexNorm;
    const hoursAgo = Math.max(0, (now - (row.last_accessed || row.created_at || now)) / 3_600_000);
    const recency = Math.pow(0.995, hoursAgo);
    const importanceNorm = (row.importance || 3) / 5;
    const composite = relevance * 0.65 + importanceNorm * 0.22 + recency * 0.13;
    const { embedding, ...clean } = row;
    return {
      ...clean,
      lexMatch: lexNorm > 0,
      score: Math.round(composite * 1000) / 1000,
    };
  });

  const selected = ranked
    .filter((item) => item.lexMatch || item.importance >= 5)
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, Math.min(limit, 20)));

  if (touch && selected.length) {
    try {
      touchLongTermMemoryRows(selected.map((s) => s.id));
    } catch {}
  }
  return selected;
}

export async function recordEpisodeMemory(roleId, summaryText, tags = []) {
  if (!summaryText || String(summaryText).trim().length < 6) return null;
  const datePrefix = new Date().toLocaleDateString("zh-CN");
  return rememberFact({
    roleId: roleId || null,
    category: "episode",
    content: `[${datePrefix}] ${summaryText.trim().slice(0, 320)}`,
    importance: 3,
    tags: ["行动日志", ...tags],
    source: "maa_episode",
  });
}

export function formatLongTermMemoryBlock(memories) {
  if (!Array.isArray(memories) || !memories.length) return "";
  const lines = ["[长期记忆档案 · 博士偏好与历史经历（请在回答时自然参考）]"];
  for (const m of memories) {
    lines.push(`- (${m.category}, 重要度${m.importance}) ${m.content}`);
  }
  return lines.join("\n");
}

export async function exportMemoryBundle(roleId = null) {
  const working = await readWorkingMemory(roleId, "main").catch(() => null);
  const longTerm = listMemories({ roleId, limit: 300 });
  const roleProfiles = roles().map((r) => ({ ...r, goals: listGoals(r.id) }));
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    roleId,
    workingMemory: working?.content || "",
    longTermMemories: longTerm,
    roles: roleProfiles,
  };
}

export async function importMemoryBundle(bundle, roleId = null) {
  if (!bundle || typeof bundle !== "object" || !Array.isArray(bundle.longTermMemories)) {
    throw new Error("备份文件格式无效。");
  }
  if (typeof bundle.workingMemory === "string" && bundle.workingMemory.trim()) {
    await writeWorkingMemory(bundle.workingMemory, roleId, "main").catch(() => {});
  }
  let imported = 0;
  for (const item of bundle.longTermMemories) {
    if (!item?.content) continue;
    await rememberFact({
      roleId: roleId ?? item.role ?? null,
      category: item.category || "note",
      content: item.content,
      importance: item.importance || 3,
      tags: item.tags || [],
      source: item.source || "import",
    }).catch(() => {});
    imported++;
  }
  return { imported };
}

export function rememberFactTool(roleId = null) {
  return createTool({
    id: "remember_fact",
    description: "写入长期记忆（Letta/MemGPT 模式）。当博士明确表达持久偏好（如不碎石、常用阵容）、练度变化、未来计划或需要跨会话牢记的信息时主动调用，相同事实会自动合并去重。",
    inputSchema: z.object({
      category: z.enum(["preference", "roster", "strategy", "episode", "goal", "note"]).describe("记忆类别"),
      content: z.string().trim().min(3).max(800).describe("精炼的一句话长期记忆事实"),
      importance: z.number().int().min(1).max(5).optional().describe("重要度 1~5，核心习惯和硬性约束设为 4~5"),
      tags: z.array(z.string().trim().min(1).max(24)).max(8).optional(),
    }),
    execute: async ({ category, content, importance, tags }) =>
      rememberFact({ roleId, category, content, importance: importance ?? 3, tags: tags ?? [], source: "assistant" }),
  });
}

export function recallMemoryTool(roleId = null) {
  return createTool({
    id: "recall_long_term_memory",
    description: "检索博士跨会话的长期记忆（偏好、历史刷图/作业效果、干员练度变化、养成目标笔记）。当问题涉及以前聊过或做过的事时调用。",
    inputSchema: z.object({
      query: z.string().trim().min(1).max(200),
      category: z.enum(["preference", "roster", "strategy", "episode", "goal", "note"]).optional(),
      limit: z.number().int().min(1).max(12).optional(),
    }),
    execute: async ({ query, category, limit }) => ({
      memories: recallMemories(query, { roleId, category, limit: limit ?? 6 }),
    }),
  });
}

export function forgetMemoryTool(roleId = null) {
  return createTool({
    id: "forget_memory",
    description: "删除或清理已经过时、被博士否定的长期记忆条目（可通过 id 精准删除或按主题词清理）。",
    inputSchema: z.object({
      id: z.string().optional(),
      query: z.string().optional(),
    }),
    execute: async ({ id, query }) => forgetMemory({ id, query, roleId }),
  });
}
