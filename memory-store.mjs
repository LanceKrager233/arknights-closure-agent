import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { LibSQLStore } from "@mastra/libsql";
import { Memory } from "@mastra/memory";

const WORKING_MEMORY_TEMPLATE = `# 博士个人备忘录 (Working Memory)
- **当前主玩区服/客户端**:
- **主力干员与常用阵容**:
- **正在推进的养成目标**:
- **基建与日常习惯偏好**:
- **重要补充备注**:
`;

const stores = new Map();

function dbFilePath() {
  const dir = path.join(process.env.LOCALAPPDATA || homedir(), "RIIC-Butler");
  mkdirSync(dir, { recursive: true });
  return path.join(dir, "memory.db");
}

export function resourceIdFor(roleId) {
  return roleId ? `doctor:${roleId}` : "doctor:default";
}

export function getMemoryBundle() {
  const file = dbFilePath();
  const cached = stores.get(file);
  if (cached) return cached;

  const storage = new LibSQLStore({
    id: "closure-butler-memory",
    url: pathToFileURL(file).href,
  });
  const memory = new Memory({
    storage,
    options: {
      lastMessages: 24,
      workingMemory: {
        enabled: true,
        scope: "resource",
        template: WORKING_MEMORY_TEMPLATE,
      },
    },
  });
  const bundle = { file, storage, memory };
  stores.set(file, bundle);
  return bundle;
}

export function getMemory() {
  return getMemoryBundle().memory;
}

export async function listMemoryThreads(roleId = null, { perPage = 30 } = {}) {
  const { memory } = getMemoryBundle();
  const resourceId = resourceIdFor(roleId);
  const res = await memory.listThreads({ filter: { resourceId }, perPage });
  return {
    resourceId,
    threads: (res.threads || []).map((t) => ({
      id: t.id,
      title: t.title || "新对话",
      resourceId: t.resourceId,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
    })),
  };
}

export async function readMemoryThread(threadId, roleId = null, { perPage = 50 } = {}) {
  const { memory } = getMemoryBundle();
  const resourceId = resourceIdFor(roleId);
  const thread = await memory.getThreadById({ threadId, resourceId });
  if (!thread) return { thread: null, messages: [] };
  const recalled = await memory.recall({ threadId, resourceId, perPage });
  return {
    thread,
    messages: recalled.messages || [],
  };
}

export async function deleteMemoryThread(threadId) {
  const { memory } = getMemoryBundle();
  await memory.deleteThread(threadId);
  return { deleted: true, threadId };
}

export async function readWorkingMemory(roleId = null, threadId = "main") {
  const { memory } = getMemoryBundle();
  const resourceId = resourceIdFor(roleId);
  const text = await memory.getWorkingMemory({ threadId, resourceId });
  return {
    resourceId,
    threadId,
    content: text ?? WORKING_MEMORY_TEMPLATE,
    hasCustom: Boolean(text && text.trim()),
  };
}

export async function writeWorkingMemory(content, roleId = null, threadId = "main") {
  const { memory } = getMemoryBundle();
  const resourceId = resourceIdFor(roleId);
  const value = String(content ?? "").slice(0, 8000);
  await memory.updateWorkingMemory({ threadId, resourceId, workingMemory: value });
  return { resourceId, threadId, content: value, saved: true };
}

export async function closeMemoryStores() {
  for (const { storage } of stores.values()) {
    await storage?.close?.();
  }
  stores.clear();
}
