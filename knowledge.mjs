import aliases from "./data/material-aliases.json" with { type: "json" };
import operatorAliases from "./data/operator-aliases.json" with { type: "json" };
import operators from "./data/operator-catalog.json" with { type: "json" };
import MiniSearch from "minisearch";
import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";

export const defaultKnowledgeRoot =
  process.env.RIIC_BUTLER_KB_DIR?.trim() ||
  path.join(homedir(), "Documents", "knowledge", "RIIC-knowledge");

const cache = new Map();
const indexLifetime = 15000;
const zhSegmenter = typeof Intl?.Segmenter === "function"
  ? new Intl.Segmenter("zh-CN", { granularity: "word" })
  : null;

function tokenizeText(value) {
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

const operatorNames = new Set(operators.map((op) => op.name).filter((name) => name.length > 1));
const stopWords = new Set(tokenizeText("为什么 怎么样 什么 是否 可以 有没有 怎么 我想 一下 请问 这个 那个 帮我 还有 哪些"));

const processSearchTerm = (term) => {
  if (!term || stopWords.has(term)) return false;
  return term;
};

let operatorSearchIndex = null;
function getOperatorIndex() {
  if (operatorSearchIndex) return operatorSearchIndex;
  const aliasMap = new Map();
  for (const entry of operatorAliases.entries || []) {
    for (const opName of entry.names || []) {
      const list = aliasMap.get(opName) || [];
      list.push(...(entry.aliases || []));
      aliasMap.set(opName, list);
    }
  }
  const index = new MiniSearch({
    idField: "id",
    fields: ["name", "aliases", "profession", "skills"],
    storeFields: ["id", "name", "rarity", "profession"],
    tokenize: tokenizeText,
    processTerm: processSearchTerm,
  });
  index.addAll(
    operators.map((op) => ({
      id: op.id,
      name: op.name,
      rarity: op.rarity,
      profession: op.profession,
      aliases: (aliasMap.get(op.name) || []).join(" "),
      skills: (op.buildingSkills || []).map((s) => `${s.name} ${s.roomType} ${s.description || ""}`).join(" "),
    }))
  );
  operatorSearchIndex = index;
  return index;
}

export function searchOperators(query, limit = 8) {
  const index = getOperatorIndex();
  const terms = tokenizeText(query).filter((t) => !stopWords.has(t));
  if (!terms.length) return [];
  return index
    .search(terms.join(" "), {
      boost: { name: 3, aliases: 2.5, skills: 1.2 },
      prefix: true,
      fuzzy: (term) => (term.length >= 4 && /^[a-z0-9_]+$/.test(term) ? 0.2 : false),
      combineWith: "OR",
    })
    .slice(0, limit)
    .map((hit) => ({ id: hit.id, name: hit.name, rarity: hit.rarity, profession: hit.profession, score: Math.round(hit.score * 10) / 10 }));
}

function chunksOf(relative, text) {
  const lines = text.split(/\r?\n/);
  const chunks = [];
  let title = path.basename(relative, ".md");
  let section = title;
  let body = [];
  let line = 1;
  let fence = "";

  function flush() {
    while (body.length && !body[0].trim()) {
      body.shift();
      line++;
    }
    while (body.length && !body.at(-1).trim()) body.pop();
    if (body.length) {
      const content = body.join("\n");
      let partLine = line;
      for (let offset = 0; offset < content.length; offset += 4500) {
        const part = content.slice(offset, offset + 5000);
        chunks.push({
          source: relative.replaceAll("\\", "/"),
          title,
          section,
          content: part,
          line: partLine,
        });
        if (offset + part.length === content.length) break;
        partLine += part.slice(0, 4500).match(/\n/g)?.length ?? 0;
      }
    }
    body = [];
  }

  let start = 0;
  if (lines[0]?.trim() === "---") {
    const end = lines.slice(1).findIndex((l) => l.trim() === "---");
    if (end >= 0) start = end + 2;
  }
  line = start + 1;
  for (let i = start; i < lines.length; i++) {
    const value = lines[i];
    const marker = /^\s*(`{3,}|~{3,})/.exec(value)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence)) fence = "";
    }
    const heading = !fence && /^(#{1,3})\s+(.+)/.exec(value);
    if (heading) {
      flush();
      if (heading[1] === "#") title = heading[2];
      section = heading[2];
      line = i + 2;
    } else {
      body.push(value);
    }
  }
  flush();
  return chunks;
}

async function indexFiles(root, previous) {
  const files = new Map();
  const docs = path.join(root, "docs");

  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(file);
        continue;
      }
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".md")) continue;
      const meta = await stat(file);
      const old = previous?.files.get(file);
      if (old?.mtime === meta.mtimeMs && old.size === meta.size) {
        files.set(file, old);
        continue;
      }
      files.set(file, {
        mtime: meta.mtimeMs,
        size: meta.size,
        chunks: chunksOf(path.relative(root, file), await readFile(file, "utf8")),
      });
    }
  }

  await walk(docs);
  if (
    previous &&
    files.size === previous.files.size &&
    [...files].every(([key, value]) => previous.files.get(key) === value)
  ) {
    return previous;
  }

  const mini = new MiniSearch({
    idField: "id",
    fields: ["title", "section", "content"],
    storeFields: ["source", "title", "section", "content", "line"],
    tokenize: tokenizeText,
    processTerm: processSearchTerm,
  });

  const allDocs = [];
  let seq = 0;
  for (const { chunks } of files.values()) {
    for (const chunk of chunks) {
      allDocs.push({ id: seq++, ...chunk });
    }
  }
  mini.addAll(allDocs);
  return { files, size: allDocs.length, mini };
}

async function load(root) {
  let entry = cache.get(root);
  if (!entry) {
    entry = { checked: 0, index: null, pending: null };
    cache.set(root, entry);
  }
  if (entry.index && Date.now() - entry.checked < indexLifetime) return entry.index;
  entry.pending ??= indexFiles(root, entry.index)
    .then((index) => {
      entry.index = index;
      entry.checked = Date.now();
      return index;
    })
    .finally(() => {
      entry.pending = null;
    });
  return entry.pending;
}

function queryConcepts(query) {
  const normalized = query.normalize("NFKC").toLowerCase();
  const names = new Set();
  for (const name of operatorNames) {
    if (normalized.includes(name.toLowerCase())) names.add(name);
  }
  for (const { aliases: aliasList, names: related } of operatorAliases.entries) {
    if (
      aliasList.some(
        (alias) => alias.length >= 2 && !/^\d+$/.test(alias) && normalized.includes(alias.toLowerCase())
      )
    ) {
      for (const name of related) names.add(name);
    }
  }
  const materials = [];
  for (const [alias, target] of Object.entries(aliases)) {
    if (normalized === alias.toLowerCase() || (alias.length >= 2 && normalized.includes(alias.toLowerCase()))) {
      materials.push(...[target].flat());
    }
  }
  const terms = tokenizeText([query, ...names, ...materials].join(" ")).filter((t) => !stopWords.has(t));
  return { names: [...names], terms };
}

function excerpt(lines, best, queryTerms, names) {
  const max = 2200;
  const line = lines[best];
  if (line.length > max) {
    const text = line.normalize("NFKC").toLowerCase();
    const candidates = [...names, ...queryTerms];
    const hit = candidates.map((term) => text.indexOf(term)).find((index) => index >= 0) ?? 0;
    const offset = Math.max(0, Math.min(hit - Math.floor(max / 2), line.length - max));
    return { start: best, content: line.slice(offset, offset + max) };
  }
  let start = best;
  let end = best + 1;
  let length = line.length;
  while (length < 1400) {
    const before = length;
    if (start > 0 && length + lines[start - 1].length + 1 <= max) length += lines[--start].length + 1;
    if (end < lines.length && length + lines[end].length + 1 <= max) length += lines[end++].length + 1;
    if (length === before) break;
  }
  return { start, content: lines.slice(start, end).join("\n") };
}

export async function searchKnowledge(query, { root = defaultKnowledgeRoot, limit = 4 } = {}) {
  const { size, mini } = await load(root);
  if (!size) return [];
  const { names, terms } = queryConcepts(query);
  if (!terms.length) return [];

  const rawHits = mini.search(terms.join(" "), {
    boost: { section: 2.7, title: 1.8, content: 1 },
    prefix: (term) => /^[a-z0-9_]{2,}$/.test(term),
    fuzzy: (term) => (/^[a-z0-9_]{4,}$/.test(term) ? 0.18 : false),
    combineWith: "OR",
  });

  const scored = rawHits.map((hit) => {
    let score = hit.score;
    if (names.length) {
      const matches = names.filter(
        (n) => hit.content.includes(n) || hit.section.includes(n) || hit.title.includes(n)
      );
      if (!matches.length) score *= 0.55;
      if (matches.length === names.length) score += 6 * names.length;
      if (names.some((n) => hit.section.includes(n))) score += 8;
    }
    return { score, chunk: hit, matchedTerms: hit.terms || terms };
  });

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      a.chunk.source.localeCompare(b.chunk.source, "zh") ||
      a.chunk.line - b.chunk.line
  );

  const results = [];
  const perFile = new Map();
  for (const { score, chunk } of scored) {
    if (results.length >= limit) break;
    const count = perFile.get(chunk.source) || 0;
    if (count >= 2 && limit > 2) continue;

    const lines = chunk.content.split("\n");
    let best = 0;
    let highest = -1;
    for (let i = 0; i < lines.length; i++) {
      const text = lines[i].normalize("NFKC").toLowerCase();
      const relevance =
        terms.reduce((sum, term) => sum + (text.includes(term) ? 1.5 : 0), 0) +
        names.filter((n) => text.includes(n.toLowerCase())).length * 4;
      if (relevance > highest) {
        best = i;
        highest = relevance;
      }
    }
    const { start, content } = excerpt(lines, best, terms, names);
    results.push({
      source: chunk.source,
      title: chunk.title,
      section: chunk.section,
      line: chunk.line + start,
      score: Math.round(score * 10) / 10,
      content,
    });
    perFile.set(chunk.source, count + 1);
  }
  return results;
}

export function knowledgeTool(root = defaultKnowledgeRoot) {
  return createTool({
    id: "search_knowledge",
    description:
      "检索本地 RIIC 与 MAA 知识库（MiniSearch BM25 + 同义词扩展）。机制、排班、组合、布局、MAA 连接/执行/协议问题必须先调用；返回带来源的正文片段。",
    inputSchema: z.object({ query: z.string().trim().min(1).max(200) }),
    execute: async ({ query }) => {
      try {
        return { results: await searchKnowledge(query, { root }) };
      } catch (error) {
        if (error.code === "ENOENT") return { results: [], error: "本机知识库 docs 目录未找到。" };
        throw error;
      }
    },
  });
}
