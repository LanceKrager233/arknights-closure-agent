import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { MCPClient } from "@mastra/mcp";

export const MCP_PRESETS = {
  penguin_stats: {
    id: "penguin_stats",
    label: "企鹅物流官方 MCP (Penguin Stats)",
    url: "https://mcp.penguin-stats.io/mcp",
    description: "企鹅物流官方远程 MCP 端点，提供结构化掉率与关卡通关统计工具（无需 API Key）。",
  },
};

const ALLOWED_STDIO_COMMANDS = new Set(["npx", "npx.cmd", "node", "uvx", "python", "python3"]);
const TOOL_CACHE_MS = 60_000;

let activeHub = null;
let cachedTools = { at: 0, configKey: "", tools: {}, errors: {}, servers: [] };

function configPath() {
  return path.join(process.env.LOCALAPPDATA || homedir(), "RIIC-Butler", "mcp.json");
}

function isLoopbackHost(hostname) {
  const host = String(hostname || "").toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
}

export function validateRemoteMcpUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error("MCP 地址不是合法 URL。");
  }
  if (parsed.protocol === "https:") {
    if (isLoopbackHost(parsed.hostname) || parsed.hostname === "169.254.169.254") {
      throw new Error("禁止指向本机/元数据 HTTPS 地址。");
    }
    return parsed.href;
  }
  if (parsed.protocol === "http:" && isLoopbackHost(parsed.hostname)) {
    return parsed.href;
  }
  throw new Error("远程 MCP 仅允许 HTTPS，或本机 http://127.0.0.1 / localhost。");
}

export async function readMcpConfig() {
  const file = configPath();
  try {
    const raw = JSON.parse(await readFile(file, "utf8"));
    return {
      presets: { penguin_stats: Boolean(raw?.presets?.penguin_stats) },
      servers: Array.isArray(raw?.servers) ? raw.servers : [],
    };
  } catch {
    return { presets: { penguin_stats: false }, servers: [] };
  }
}

export async function writeMcpConfig(config) {
  const file = configPath();
  await mkdir(path.dirname(file), { recursive: true });
  const normalized = {
    presets: { penguin_stats: Boolean(config?.presets?.penguin_stats) },
    servers: Array.isArray(config?.servers) ? config.servers : [],
  };
  await writeFile(file, JSON.stringify(normalized, null, 2) + "\n", "utf8");
  cachedTools = { at: 0, configKey: "", tools: {}, errors: {}, servers: [] };
  await disconnectMcpHub();
  return normalized;
}

export async function toggleMcpPreset(id, enabled) {
  if (!Object.hasOwn(MCP_PRESETS, id)) throw new Error(`未知的 MCP 预设: ${id}`);
  const current = await readMcpConfig();
  current.presets[id] = Boolean(enabled);
  return writeMcpConfig(current);
}

export async function addRemoteMcpServer({ id, name, url, enabled = true }) {
  const safeId = String(id || name || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .slice(0, 40);
  if (!safeId) throw new Error("请输入合法的 MCP 服务名称（字母/数字/下划线）。");
  if (Object.hasOwn(MCP_PRESETS, safeId)) throw new Error("该 ID 与内置预设重名。");
  const safeUrl = validateRemoteMcpUrl(url);

  const current = await readMcpConfig();
  const next = current.servers.filter((s) => s.id !== safeId);
  next.push({
    id: safeId,
    name: String(name || safeId).trim().slice(0, 60),
    url: safeUrl,
    enabled: Boolean(enabled),
  });
  current.servers = next;
  return writeMcpConfig(current);
}

export async function removeMcpServer(id) {
  const current = await readMcpConfig();
  current.servers = current.servers.filter((s) => s.id !== id);
  return writeMcpConfig(current);
}

function buildClientServers(config) {
  const map = {};
  for (const [id, preset] of Object.entries(MCP_PRESETS)) {
    if (config.presets?.[id]) {
      map[id] = { url: new URL(preset.url), timeout: 10000 };
    }
  }
  for (const srv of config.servers || []) {
    if (!srv?.enabled || !srv?.id) continue;
    if (srv.url) {
      try {
        map[srv.id] = { url: new URL(validateRemoteMcpUrl(srv.url)), timeout: 10000 };
      } catch {}
    } else if (
      process.env.RIIC_ALLOW_STDIO_MCP === "1" &&
      srv.command &&
      ALLOWED_STDIO_COMMANDS.has(path.basename(srv.command).toLowerCase())
    ) {
      map[srv.id] = {
        command: srv.command,
        args: Array.isArray(srv.args) ? srv.args.map(String) : [],
        timeout: 10000,
      };
    }
  }
  return map;
}

export async function discoverMcpTools({ force = false } = {}) {
  const config = await readMcpConfig();
  const configKey = JSON.stringify(config);
  const now = Date.now();
  if (!force && cachedTools.configKey === configKey && now - cachedTools.at < TOOL_CACHE_MS) {
    return cachedTools;
  }

  const servers = buildClientServers(config);
  const serverIds = Object.keys(servers);
  if (!serverIds.length) {
    cachedTools = { at: now, configKey, tools: {}, errors: {}, servers: [] };
    return cachedTools;
  }

  if (activeHub && activeHub.configKey !== configKey) {
    await disconnectMcpHub();
  }
  if (!activeHub) {
    activeHub = {
      configKey,
      client: new MCPClient({
        id: "closure-mcp-hub",
        servers,
        timeout: 10000,
        registerProcessHooks: false,
      }),
    };
  }

  try {
    const { tools, errors } = await activeHub.client.listToolsWithErrors({ perServerTimeoutMs: 6000 });
    cachedTools = {
      at: Date.now(),
      configKey,
      tools: tools || {},
      errors: errors || {},
      servers: serverIds,
    };
    return cachedTools;
  } catch (error) {
    return {
      at: Date.now(),
      configKey,
      tools: {},
      errors: { hub: error.message },
      servers: serverIds,
    };
  }
}

export async function listMcpStatus({ refresh = false } = {}) {
  const config = await readMcpConfig();
  const discovery = await discoverMcpTools({ force: refresh });
  const toolNames = Object.keys(discovery.tools || {});
  const presets = Object.values(MCP_PRESETS).map((p) => ({
    ...p,
    enabled: Boolean(config.presets?.[p.id]),
    tools: toolNames.filter((t) => t.startsWith(`${p.id}_`)),
    error: discovery.errors?.[p.id] || null,
  }));
  const servers = (config.servers || []).map((s) => ({
    ...s,
    tools: toolNames.filter((t) => t.startsWith(`${s.id}_`)),
    error: discovery.errors?.[s.id] || null,
  }));
  return {
    presets,
    servers,
    totalTools: toolNames.length,
    stdioEnabled: process.env.RIIC_ALLOW_STDIO_MCP === "1",
  };
}

export async function disconnectMcpHub() {
  if (!activeHub) return;
  const current = activeHub;
  activeHub = null;
  await current.client.disconnect().catch(() => {});
}
