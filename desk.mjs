import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";

import { asksGameStatus, inspectGame } from "./game-status.mjs";
import {
  roles,
  roleById,
  addRole,
  eraseRole,
  listGoals,
  addGoal,
  removeGoal,
  saveScans,
  snapshot,
  localFacts,
  reserveInput,
  closePlayerStore,
} from "./player-store.mjs";
import { modelHistory } from "./chat-context.mjs";
import { gachaAction, gachaReply, discardGachaPreview } from "./gacha-service.mjs";
import { modelErrorText } from "./model-reply.mjs";
import { endfieldChat } from "./endfield-agent.mjs";
import { accountAction } from "./riic-account.mjs";
import { createChatRunner, prepareReadQueries, localPlan } from "./maa-chat.mjs";
import { searchKnowledge } from "./knowledge.mjs";
import { parseInventoryRequest, inventorySubject, readInventory } from "./inventory.mjs";
import { connectMaa, connectionNote, nativeCommand, nativeActions, maaConnected } from "./maa-connection.mjs";
import { createMaaBridge, maaActions } from "./maa-bridge.mjs";
import { chatWithModel, streamWithModel, makeAssistant } from "./assistant.mjs";
import { manualGameEntry } from "./desktop-game.mjs";
import { manualMaaEntry } from "./desktop-maa.mjs";
import { clearModelSettings, publicModelSettings, readModelSettings, saveModelSettings } from "./model-settings.mjs";
import {
  closeMemoryStores,
  deleteMemoryThread,
  listMemoryThreads,
  readMemoryThread,
  readWorkingMemory,
  writeWorkingMemory,
} from "./memory-store.mjs";
import {
  addRemoteMcpServer,
  disconnectMcpHub,
  listMcpStatus,
  removeMcpServer,
  toggleMcpPreset,
} from "./mcp-hub.mjs";
import { calculateRecruitTags, formatRecruitReply } from "./recruit-calc.mjs";
import { findFarmingStages, formatFarmingReply } from "./penguin-stats.mjs";
import { searchCopilots, downloadCopilotJson, formatCopilotReply } from "./copilot-search.mjs";
import {
  createSchedule,
  deleteSchedule,
  estimateSanity,
  listSchedules,
  recordSanity,
  startScheduler,
  stopScheduler,
  subscribeSchedulerEvents,
  toggleSchedule,
  validateCron,
} from "./scheduler.mjs";
import { loadDotEnv } from "./runtime-paths.mjs";
import { autoDiscoverSetup, getSetupStatus } from "./setup-wizard.mjs";
import {
  captureLiveScreen,
  clickLiveScreen,
  focusLiveGame,
  getLatestFrameBytes,
  getScreenTelemetry,
  setMonitorMode,
  stopScreenMonitor,
  updateLiveFrame,
} from "./screen-monitor.mjs";
import {
  exportMemoryBundle,
  forgetMemory,
  importMemoryBundle,
  listMemories,
  recallMemories,
  rememberFact,
} from "./long-term-memory.mjs";
import { inspectMaaConfig } from "./maa-engine.mjs";

loadDotEnv();

import skills from "./data/building-skill-catalog.json" with { type: "json" };
import operators from "./data/operator-catalog.json" with { type: "json" };
import aliasCatalog from "./data/operator-aliases.json" with { type: "json" };

let port = Number(process.env.RIIC_BUTLER_PORT || 5218);
let origin = "";
let chatRunner;
let nativeBusy = false;

const maaBridge = createMaaBridge();
const allActions = { ...maaActions, ...nativeActions };
const assistant = makeAssistant();

const operatorAliases = new Map(
  aliasCatalog.entries.flatMap(({ aliases, names }) => aliases.map((alias) => [alias.toLowerCase(), names]))
);
const aliasPattern = new RegExp(
  [...operatorAliases.keys()].sort((a, b) => b.length - a.length).join("|"),
  "giu"
);

function proposal(plan, role) {
  const job = chatRunner.propose(plan, role);
  return { source: "MAA 任务", text: "已准备：" + job.summary + "。回复「开始」或「执行」运行，回复「取消」放弃。", job };
}

const files = new Map([
  ...["gacha-ui.mjs", "gacha-analysis.mjs", "gacha.css"].map((name) => [
    "/" + name,
    [name.endsWith(".css") ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8", new URL("./" + name, import.meta.url)],
  ]),
  ["/chat-context.mjs", ["text/javascript; charset=utf-8", new URL("./chat-context.mjs", import.meta.url)]],
  ["/workspace-ui.mjs", ["text/javascript; charset=utf-8", new URL("./workspace-ui.mjs", import.meta.url)]],
  ["/closure-enhancements.mjs", ["text/javascript; charset=utf-8", new URL("./closure-enhancements.mjs", import.meta.url)]],
  ["/closure-theme.css", ["text/css; charset=utf-8", new URL("./closure-theme.css", import.meta.url)]],
  ["/vendor/marked.esm.js", ["text/javascript; charset=utf-8", new URL("./node_modules/marked/lib/marked.esm.js", import.meta.url)]],
  ["/vendor/purify.es.mjs", ["text/javascript; charset=utf-8", new URL("./node_modules/dompurify/dist/purify.es.mjs", import.meta.url)]],
  ...[
    "catalog-ui.js",
    "catalog.css",
    "data/item-names.json",
    "data/material-aliases.json",
    "data/operator-aliases.json",
    "data/recruit-pool.json",
  ].map((file) => [
    "/" + file,
    [file.endsWith(".js") ? "text/javascript; charset=utf-8" : file.endsWith(".css") ? "text/css; charset=utf-8" : "application/json; charset=utf-8", new URL("./" + file, import.meta.url)],
  ]),
  ["/", ["text/html; charset=utf-8", new URL("./desk.html", import.meta.url)]],
  ["/closure.webp", ["image/webp", new URL("./public/closure.webp", import.meta.url)]],
]);

const portraits = new Map(
  operators.map((op) => [
    op.id,
    new URL("./public/operator-portraits/" + path.basename(new URL(op.portrait, "http://local").pathname), import.meta.url),
  ])
);

const catalog = Buffer.from(JSON.stringify({ operators, skills }));
const compressedCatalog = gzipSync(catalog);
const catalogTag = 'W/"' + createHash("sha256").update(catalog).digest("base64url") + '"';

const app = new Hono();

function jsonRes(c, status, payload, cache = "no-store") {
  return c.newResponse(typeof payload === "string" ? payload : JSON.stringify(payload), status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": cache,
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
  });
}

function fail(c, status, text, source = "请求失败") {
  return jsonRes(c, status, { text, error: text, source });
}

function textRes(c, status, body, type = "text/plain; charset=utf-8", cache = "no-store") {
  return c.newResponse(body, status, {
    "Content-Type": type,
    "Cache-Control": cache,
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
  });
}

app.use("*", async (c, next) => {
  if (c.req.header("host") !== "127.0.0.1:" + port) {
    return textRes(c, 403, "Forbidden");
  }
  await next();
  c.header("X-Frame-Options", "DENY");
  c.header("X-Content-Type-Options", "nosniff");
  if (!c.res.headers.has("Cache-Control")) c.header("Cache-Control", "no-store");
});

function requireBrowserOriginJson(c) {
  if (c.req.header("origin") !== origin || c.req.header("content-type")?.split(";")[0]?.trim() !== "application/json") {
    return fail(c, 403, "请从本机助手页面操作。");
  }
  return null;
}

const originJsonGuard = async (c, next) => requireBrowserOriginJson(c) ?? next();

function limitBytes(maxSize, overMessage, asJson = true) {
  return bodyLimit({
    maxSize,
    onError: (c) => (asJson ? fail(c, 413, overMessage) : textRes(c, 413, overMessage)),
  });
}

async function parseJsonObject(c) {
  try {
    const data = await c.req.json();
    if (!data || typeof data !== "object" || Array.isArray(data)) return { error: "请求格式错误。" };
    return { data };
  } catch {
    return { error: "请求格式错误。" };
  }
}

// Static assets & callbacks
app.get("/account/callback", async (c) => {
  const args = c.req.query();
  try {
    await accountAction("callback", args, port);
    return new Response(null, {
      status: 303,
      headers: {
        Location: "/#account",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "X-Frame-Options": "DENY",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    return textRes(c, 400, e.message);
  }
});

app.get("/skill-catalog", (c) => {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "private, no-cache",
    ETag: catalogTag,
    Vary: "Accept-Encoding",
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
  };
  if (c.req.header("if-none-match") === catalogTag) {
    return c.newResponse(null, 304, headers);
  }
  const gzip = c.req.header("accept-encoding")?.split(",").some((v) => v.trim() === "gzip");
  if (gzip) headers["Content-Encoding"] = "gzip";
  return c.newResponse(gzip ? compressedCatalog : catalog, 200, headers);
});

app.get("/item-icons/:file", async (c) => {
  const match = /^([a-z0-9_-]+)\.webp$/i.exec(c.req.param("file"));
  if (!match) return textRes(c, 404, "Not found");
  const bytes = await readFile(new URL("./public/item-icons/" + match[1] + ".webp", import.meta.url)).catch(() => null);
  return bytes ? textRes(c, 200, bytes, "image/webp", "private, max-age=86400") : textRes(c, 404, "Not found");
});

app.get("/operator-portrait/:id", async (c) => {
  const id = c.req.param("id");
  const file =
    portraits.get(id) || (/^char_\d+_amiya\d*$/.test(id) ? portraits.get("char_002_amiya") : undefined);
  const bytes = file ? await readFile(file).catch(() => null) : null;
  return bytes ? textRes(c, 200, bytes, "image/webp", "private, max-age=86400") : textRes(c, 404, "Not found");
});

for (const [routePath, [type, file]] of files.entries()) {
  app.get(routePath, async (c) => textRes(c, 200, await readFile(file), type));
}

// MAA endpoints
app.get("/maa/chat-export/:id/:fmt", (c) => {
  const { id, fmt } = c.req.param();
  if (!/^[a-f0-9-]{36}$/.test(id) || !["csv", "markdown", "arkplanner", "lolicon"].includes(fmt)) {
    return textRes(c, 404, "导出已过期");
  }
  const file = chatRunner.exportFile(id, fmt);
  if (file === undefined) return textRes(c, 404, "导出已过期");
  const ext = { csv: "csv", markdown: "md" }[fmt] || "json";
  return c.newResponse(file, 200, {
    "Content-Type": "application/octet-stream",
    "Content-Disposition": `attachment; filename="Arknights_Depot_${fmt}.${ext}"`,
    "Cache-Control": "no-store",
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
  });
});

app.get("/maa/chat-image/:id", (c) => {
  const id = c.req.param("id");
  if (!/^[a-f0-9-]{36}$/.test(id)) return textRes(c, 404, "结果已过期");
  const bytes = chatRunner.artifact(id, "image");
  return bytes ? textRes(c, 200, bytes, "image/png") : textRes(c, 404, "结果已过期");
});

app.get("/maa/chat-result/:id", (c) => {
  const id = c.req.param("id");
  if (!/^[a-f0-9-]{36}$/.test(id)) return textRes(c, 404, "结果已过期");
  const bytes = chatRunner.artifact(id, "result");
  return bytes ? jsonRes(c, 200, bytes) : textRes(c, 404, "结果已过期");
});

app.get("/maa/chat-status/:id", (c) => {
  const id = c.req.param("id");
  if (!/^[a-f0-9-]{36}$/.test(id)) return jsonRes(c, 404, {});
  const job = chatRunner.inspect(id);
  return jsonRes(c, job ? 200 : 404, job || {});
});

app.get("/maa/state", (c) => jsonRes(c, 200, { ...maaBridge.state(), connectionNote: connectionNote(), actions: allActions }));

app.get("/maa/screenshot", (c) => {
  const image = maaBridge.image();
  return image ? textRes(c, 200, image, "image/png") : textRes(c, 404, "暂无截图");
});

for (const endpoint of ["/maa/poll", "/maa/report", "/maa/queue", "/maa/connect"]) {
  const maxBytes = endpoint === "/maa/report" ? 32 * 1024 * 1024 : 8192;
  const maaPreCheck = async (c, next) => {
    const browserOrigin = c.req.header("origin");
    if ((["/maa/queue", "/maa/connect"].includes(endpoint) || browserOrigin) && browserOrigin !== origin) {
      return textRes(c, 403, "Forbidden");
    }
    if (c.req.header("content-type")?.split(";")[0]?.trim() !== "application/json") {
      return textRes(c, 415, "Expected JSON");
    }
    return next();
  };
  app.post(endpoint, maaPreCheck, limitBytes(maxBytes, "Too large", false), async (c) => {
    try {
      const data = await c.req.json();
      if (endpoint === "/maa/connect") {
        return jsonRes(c, 200, maaBridge.state().online ? { message: "MAA 已连接。" } : await connectMaa(port));
      }
      if (endpoint === "/maa/queue" && chatRunner.waking && !["HeartBeat", "StopTask"].includes(data.type)) {
        throw Error("正在唤醒游戏，请等唤醒结束后再执行游戏任务。");
      }
      if (endpoint === "/maa/queue" && Object.hasOwn(nativeActions, data.type)) {
        if (nativeBusy) throw Error("正在操作 MAA，请稍候。");
        nativeBusy = true;
        try {
          await nativeCommand("run", port, nativeActions[data.type]);
        } catch {
          throw Error("未能调用 MAA 的单次运行。请确认 MAA 空闲、任务名称匹配，并使用相同权限运行可露希尔。");
        } finally {
          nativeBusy = false;
        }
        return jsonRes(c, 200, { message: "已调用 MAA 单次运行：" + nativeActions[data.type] + "，进度见 MAA。" });
      }
      const result =
        endpoint === "/maa/poll"
          ? maaBridge.poll(data)
          : endpoint === "/maa/report"
            ? maaBridge.report(data)
            : maaBridge.enqueue(data);
      if (endpoint === "/maa/poll" && maaBridge.state().online) maaConnected();
      if (endpoint === "/maa/report" && data?.status === "SUCCESS") {
        const snap = maaBridge.image();
        if (snap) updateLiveFrame({ bytes: snap, source: "maa-bridge", actionText: "MAA 远程回传截图" });
      }
      return jsonRes(c, 200, result ?? {});
    } catch (error) {
      return jsonRes(c, 400, { error: error.message });
    }
  });
}

// Model settings, entries, player, gacha, account
app.get("/model-settings", async (c) => jsonRes(c, 200, await publicModelSettings()));

app.delete("/model-settings", originJsonGuard, async (c) => {
  await clearModelSettings();
  return jsonRes(c, 200, { configured: false });
});

app.post("/model-settings", originJsonGuard, limitBytes(32768, "请求过长，请缩短内容或新建会话。"), async (c) => {
  const { data, error } = await parseJsonObject(c);
  if (error) return fail(c, 400, error);
  try {
    return jsonRes(c, 200, await saveModelSettings(data));
  } catch (e) {
    return fail(c, 400, /^(请填写|更换服务商|模型地址|模型密钥)/.test(e.message) ? e.message : "保存失败，请检查密钥和本机配置。");
  }
});

app.post("/game-entry/:kind", originJsonGuard, async (c) => {
  const rawKind = c.req.param("kind");
  if (!["official", "emulator"].includes(rawKind)) return textRes(c, 404, "Not found");
  const entry = await manualGameEntry(rawKind);
  return jsonRes(c, 200, { entry, kind: rawKind });
});

app.post("/maa-entry", originJsonGuard, async (c) => {
  const entry = await manualMaaEntry();
  return jsonRes(c, 200, { entry });
});

app.post("/gacha", originJsonGuard, limitBytes(16 * 1024 * 1024 + 1024, "请使用 16 MB 以内的文件。"), async (c) => {
  const { data, error } = await parseJsonObject(c);
  if (error) return fail(c, 400, error);
  try {
    return jsonRes(c, 200, { value: await gachaAction(data) });
  } catch (err) {
    return fail(c, 400, err.code?.startsWith("ERR_SQLITE") ? "本机抽卡数据库暂时无法访问，请重试。" : err.message, "抽卡分析");
  }
});

app.post("/player", originJsonGuard, limitBytes(32768, "请求过长，请缩短内容或新建会话。"), async (c) => {
  const { data, error } = await parseJsonObject(c);
  if (error) return fail(c, 400, error);
  try {
    let value;
    switch (data.action) {
      case "roles":
        value = roles();
        break;
      case "addRole":
        value = addRole(data.game, data.server, data.uid);
        break;
      case "eraseRole":
        eraseRole(data.role);
        discardGachaPreview(data.role);
        break;
      case "goals":
        value = listGoals(data.role);
        break;
      case "addGoal":
        addGoal(data.role, data.title, data.reserves ?? reserveInput(data.item, data.count));
        break;
      case "removeGoal":
        removeGoal(data.role, data.id);
        break;
      case "saveScan": {
        const scans = chatRunner.scans(data.job);
        if (!scans.length) throw Error("没有可归档的完整识别结果。");
        const role = roleById(data.role);
        if (!role || scans.some((scan) => scan.role !== role.id || role.server !== scan.client)) {
          throw Error("识别客户端与所选角色不匹配，请检查区服和角色。");
        }
        saveScans(role.id, scans);
        break;
      }
      case "summary": {
        if (!roleById(data.role)) throw Error("请选择角色。");
        value = Object.fromEntries(
          ["OperBox", "Depot"].map((k) => {
            const s = snapshot(data.role, k);
            return [k, s ? { observed: s.observed, count: Object.keys(s.data).length } : null];
          })
        );
        break;
      }
      default:
        throw Error("未知档案操作。");
    }
    return jsonRes(c, 200, { value: value ?? true });
  } catch (e) {
    return jsonRes(c, 400, { error: e.message });
  }
});

app.post("/account", originJsonGuard, limitBytes(32768, "请求过长，请缩短内容或新建会话。"), async (c) => {
  const { data, error } = await parseJsonObject(c);
  if (error) return fail(c, 400, error);
  if (!["login", "profile", "wallet", "order", "logout"].includes(data.action)) return jsonRes(c, 400, {});
  try {
    return jsonRes(c, 200, await accountAction(data.action, data, port));
  } catch (e) {
    return jsonRes(c, 400, { error: e.message });
  }
});

// Personal Agent features: Memory / Threads / MCP / Scheduler / Sanity / Recruit / Copilot
app.get("/memory", async (c) => {
  try {
    const roleId = c.req.query("role") || null;
    const threadId = c.req.query("thread") || "main";
    return jsonRes(c, 200, await readWorkingMemory(roleId, threadId));
  } catch (e) {
    return fail(c, 500, e.message);
  }
});

app.post("/memory", originJsonGuard, limitBytes(32768, "记忆内容过长。"), async (c) => {
  const { data, error } = await parseJsonObject(c);
  if (error) return fail(c, 400, error);
  try {
    return jsonRes(c, 200, await writeWorkingMemory(data.content || "", data.role || null, data.thread || "main"));
  } catch (e) {
    return fail(c, 400, e.message);
  }
});

app.get("/threads", async (c) => {
  try {
    const roleId = c.req.query("role") || null;
    return jsonRes(c, 200, await listMemoryThreads(roleId));
  } catch (e) {
    return fail(c, 500, e.message);
  }
});

app.get("/threads/:id", async (c) => {
  try {
    const roleId = c.req.query("role") || null;
    return jsonRes(c, 200, await readMemoryThread(c.req.param("id"), roleId));
  } catch (e) {
    return fail(c, 500, e.message);
  }
});

app.delete("/threads/:id", originJsonGuard, async (c) => {
  try {
    return jsonRes(c, 200, await deleteMemoryThread(c.req.param("id")));
  } catch (e) {
    return fail(c, 400, e.message);
  }
});

app.get("/mcp", async (c) => {
  try {
    const refresh = c.req.query("refresh") === "1";
    return jsonRes(c, 200, await listMcpStatus({ refresh }));
  } catch (e) {
    return fail(c, 500, e.message);
  }
});

app.post("/mcp", originJsonGuard, limitBytes(32768, "配置内容过长。"), async (c) => {
  const { data, error } = await parseJsonObject(c);
  if (error) return fail(c, 400, error);
  try {
    if (data.action === "togglePreset") await toggleMcpPreset(data.id, data.enabled);
    else if (data.action === "addServer") await addRemoteMcpServer(data);
    else if (data.action === "removeServer") await removeMcpServer(data.id);
    return jsonRes(c, 200, await listMcpStatus({ refresh: data.action !== "removeServer" }));
  } catch (e) {
    return fail(c, 400, e.message);
  }
});

app.get("/sanity", (c) => {
  const roleId = c.req.query("role") || null;
  if (!roleId) return jsonRes(c, 200, { estimate: null });
  return jsonRes(c, 200, { estimate: estimateSanity(roleId) });
});

app.post("/sanity", originJsonGuard, limitBytes(4096, "请求过长。"), async (c) => {
  const { data, error } = await parseJsonObject(c);
  if (error) return fail(c, 400, error);
  try {
    const saved = recordSanity(data.role, Number(data.current), Number(data.max || 135));
    return jsonRes(c, 200, { saved, estimate: estimateSanity(data.role) });
  } catch (e) {
    return fail(c, 400, e.message);
  }
});

app.get("/schedules", (c) => {
  const roleId = c.req.query("role") || null;
  return jsonRes(c, 200, { schedules: listSchedules(roleId) });
});

app.post("/schedules", originJsonGuard, limitBytes(16384, "请求过长。"), async (c) => {
  const { data, error } = await parseJsonObject(c);
  if (error) return fail(c, 400, error);
  try {
    if (data.action === "create") {
      const created = createSchedule({
        roleId: data.role || null,
        name: data.name,
        cron: data.cron,
        kind: data.kind || "reminder",
        message: data.message,
      });
      return jsonRes(c, 200, { schedule: created, schedules: listSchedules(data.role || null) });
    }
    if (data.action === "toggle") {
      const updated = toggleSchedule(data.id, data.enabled);
      return jsonRes(c, 200, { schedule: updated, schedules: listSchedules(data.role || null) });
    }
    if (data.action === "delete") {
      deleteSchedule(data.id);
      return jsonRes(c, 200, { schedules: listSchedules(data.role || null) });
    }
    if (data.action === "validate") {
      return jsonRes(c, 200, validateCron(data.cron));
    }
    throw Error("未知定时操作。");
  } catch (e) {
    return fail(c, 400, e.message);
  }
});

app.post("/copilot/download", originJsonGuard, limitBytes(4096, "请求过长。"), async (c) => {
  const { data, error } = await parseJsonObject(c);
  if (error) return fail(c, 400, error);
  try {
    return jsonRes(c, 200, await downloadCopilotJson(data.id));
  } catch (e) {
    return fail(c, 400, e.message);
  }
});

app.post("/recruit/calc", originJsonGuard, limitBytes(4096, "请求过长。"), async (c) => {
  const { data, error } = await parseJsonObject(c);
  if (error) return fail(c, 400, error);
  const res = calculateRecruitTags(data.tags);
  return jsonRes(c, 200, { ...res, text: formatRecruitReply(res) });
});

// Setup & Portability endpoints
app.get("/setup", async (c) => {
  try {
    return jsonRes(c, 200, await getSetupStatus());
  } catch (e) {
    return fail(c, 500, e.message);
  }
});

app.post("/setup/discover", originJsonGuard, async (c) => {
  try {
    return jsonRes(c, 200, await autoDiscoverSetup());
  } catch (e) {
    return fail(c, 500, e.message);
  }
});

// Embedded MAA Config & Emergency Stop
app.post("/riic/dispatch",originJsonGuard,limitBytes(512*1024,"排班文件过大。"),async c=>{
  if(!process.env.RIIC_SCHEDULE_KEY||c.req.header("x-riic-schedule")!==process.env.RIIC_SCHEDULE_KEY)
    return fail(c,403,"请从桌面版确认排班。");
  const {data,error}=await parseJsonObject(c);
  if(error)return fail(c,400,error);
  if(data.role!=null&&roleById(data.role)?.game!=="arknights")return fail(c,409,"角色已失效。");
  try{
    const {default:protocol}=await import("./riic-schedule.cjs");
    const options=protocol.shiftOptions(data.document,data.index);
    const job=chatRunner.runSchedule(data.document,options,data.role??null);
    return jsonRes(c,200,{job,text:"已提交第 "+(data.index+1)+" 班给 MaaCore，正在等待游戏回执。"});
  }catch(e){return fail(c,400,e.message)}
});

app.get("/maa/config", async (c) => jsonRes(c, 200, await inspectMaaConfig()));

app.post("/maa/stop-active", originJsonGuard, async (c) => {
  const stoppedLocal = await chatRunner.stopActive();
  for (const job of maaBridge.state().jobs || []) {
    if (["等待领取", "已下发"].includes(job.status)) maaBridge.cancel(job.id);
  }
  return jsonRes(c, 200, { ok: true, stoppedLocal });
});

// Live Screen Monitor & Visual Control PiP endpoints
app.get("/screen/telemetry", (c) => jsonRes(c, 200, getScreenTelemetry()));

app.get("/screen/frame", (c) => {
  const bytes = getLatestFrameBytes() || maaBridge.image();
  return bytes ? textRes(c, 200, bytes, "image/png") : textRes(c, 404, "暂无游戏画面");
});

app.post("/screen/capture", originJsonGuard, limitBytes(4096, "请求过长。"), async (c) => {
  const { data } = await parseJsonObject(c);
  const res = await captureLiveScreen({ withOcr: Boolean(data?.withOcr), fallbackBridgeImage: maaBridge.image() });
  return jsonRes(c, 200, res);
});

app.post("/screen/monitor", originJsonGuard, limitBytes(4096, "请求过长。"), async (c) => {
  const { data } = await parseJsonObject(c);
  const state = setMonitorMode({
    enabled: Boolean(data?.enabled),
    intervalMs: data?.intervalMs,
    getBridgeImage: () => maaBridge.image(),
  });
  return jsonRes(c, 200, state);
});

app.post("/screen/click", originJsonGuard, limitBytes(4096, "请求过长。"), async (c) => {
  const { data, error } = await parseJsonObject(c);
  if (error) return fail(c, 400, error);
  const res = await clickLiveScreen({
    x: data?.x,
    y: data?.y,
    preferSeize: data?.preferSeize ?? true,
  });
  return jsonRes(c, res.status || (res.ok ? 200 : 400), res);
});

app.post("/screen/focus", originJsonGuard, limitBytes(4096, "请求过长。"), async (c) => {
  const res = await focusLiveGame();
  return jsonRes(c, res.status || (res.ok ? 200 : 400), res);
});

// True Long-Term Memory (Archival + Hybrid Recall + Export/Import)
app.get("/long-term-memory", (c) => {
  const roleId = c.req.query("role") || null;
  const category = c.req.query("category") || null;
  const q = c.req.query("q")?.trim();
  const memories = q
    ? recallMemories(q, { roleId, category, limit: 30, touch: false })
    : listMemories({ roleId, category, limit: 120 });
  return jsonRes(c, 200, { memories });
});

app.post("/long-term-memory", originJsonGuard, limitBytes(32768, "内容过长。"), async (c) => {
  const { data, error } = await parseJsonObject(c);
  if (error) return fail(c, 400, error);
  try {
    const saved = await rememberFact({
      roleId: data.role || null,
      category: data.category || "note",
      content: data.content,
      importance: data.importance ?? 3,
      tags: Array.isArray(data.tags) ? data.tags : [],
      source: "user",
    });
    return jsonRes(c, 200, saved);
  } catch (e) {
    return fail(c, 400, e.message);
  }
});

app.get("/long-term-memory/export", async (c) => {
  const roleId = c.req.query("role") || null;
  return jsonRes(c, 200, await exportMemoryBundle(roleId));
});

app.post("/long-term-memory/import", originJsonGuard, limitBytes(1024 * 1024, "导入文件过大。"), async (c) => {
  const { data, error } = await parseJsonObject(c);
  if (error) return fail(c, 400, error);
  try {
    return jsonRes(c, 200, await importMemoryBundle(data.bundle || data, data.role || null));
  } catch (e) {
    return fail(c, 400, e.message);
  }
});

app.delete("/long-term-memory/:id", originJsonGuard, async (c) => {
  const roleId = c.req.query("role") || null;
  return jsonRes(c, 200, await forgetMemory({ id: c.req.param("id"), roleId }));
});

app.get("/events", (c) =>
  streamSSE(c, async (stream) => {
    const unsub = subscribeSchedulerEvents((event, payload) => {
      stream.writeSSE({ event, data: JSON.stringify(payload) }).catch(() => {});
    });
    const ping = setInterval(() => {
      stream.writeSSE({ event: "ping", data: String(Date.now()) }).catch(() => {});
    }, 25000);
    let closed = false;
    stream.onAbort(() => {
      closed = true;
      clearInterval(ping);
      unsub();
    });
    while (!closed) {
      await stream.sleep(1000);
    }
  })
);

// Shared Chat preparation pipeline (local fast paths + validation before model invocation)
async function prepareChatTurn(data) {
  if (typeof data.message !== "string" || !data.message.trim() || data.message.length > 500) {
    return { error: { status: 400, text: "请输入 1 至 500 个字符。" } };
  }
  if (data.game != null && !["arknights", "endfield"].includes(data.game)) {
    return { error: { status: 400, text: "未知游戏。" } };
  }
  data.message = data.message.trim();

  if (data.game !== "endfield") {
    if (/小黑盒|抽卡|寻访|六星|6星|出货率|抽了|抽到|heybox|xiaoheihe/i.test(data.message)) {
      const profile = roleById(data.role);
      const reply = gachaReply(data.message, profile?.game === "arknights" ? profile.id : null);
      if (reply) return { local: reply };
    }
    const query = /^(?:查|搜|搜索|查询)(?:本机|本地)?知识库[：:\s]*(.*)$/u.exec(data.message);
    const protocolQuestion = data.mode !== "model" && /MAA/i.test(data.message) && /排班协议|空数组|缺少字段/.test(data.message);
    if (query || protocolQuestion) {
      const term = (query?.[1] ?? data.message).trim();
      if (!term) return { local: { source: "本机知识库", text: "博士，想查什么？", action: "search_kb" } };
      let results;
      try {
        results = await searchKnowledge(term, { limit: 4 });
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        return { local: { source: "本机知识库", text: "本机没有找到知识库 docs 目录，请检查知识库位置。" } };
      }
      const text = results.length
        ? "博士，找到了「" + results[0].title + "」的「" + results[0].section + "」。展开下方来源可以看原文。"
        : "博士，知识库里没找到匹配段落。";
      return { local: { source: "本机知识库", text, tools: ["search_knowledge"], sources: results } };
    }
  }

  if (data.game !== "endfield") {
    const question = data.message.replace(/[？?！!。\s]+$/u, "");
    const subject = question
      .replace(/^(?:请问|想问一下)\s*/u, "")
      .replace(/^(?:谁是|哪个干员是)/u, "")
      .replace(/(?:指的是谁|是谁|是哪个干员|是哪个角色|是哪些干员|指谁)(?:呀|呢|啊)?$/u, "")
      .trim();
    const names = operatorAliases.get(subject.toLowerCase());
    if (names) {
      const cards = operators.filter((op) => names.includes(op.name)).map(({ id, name }) => ({ id, name }));
      return { local: { source: "外号图鉴", text: `博士，「${subject}」指的是${names.join("、")}。`, operators: cards } };
    }
    if (/干员|技能|基建|精[一二12]|练度|专精|天赋|模组|职业|怎么练|值得练|怎么用|强度|阵容/u.test(question)) {
      data.message = data.message.replace(aliasPattern, (alias, offset, input) => {
        if (/^\d+$/.test(alias) && (/[\d.-]/.test(input[offset - 1] || "") || /[\d.次个级点%-]/.test(input[offset + alias.length] || ""))) {
          return alias;
        }
        return operatorAliases.get(alias.toLowerCase()).join("、");
      });
    }
  }

  if (
    data.game !== "endfield" &&
    /基建技能/.test(data.message) &&
    !operators.some((op) => data.message.includes(op.name)) &&
    /^(?:请|帮我|我想|想|查询|查看|看看|查|看|一下|干员|的|基建技能|[？?！!。\s])+$/.test(data.message)
  ) {
    return { local: { source: "基建图鉴", text: "博士，想看谁的基建技能？可以按设施和技能效果筛选。", action: "choose_skill" } };
  }

  const game = data.game === "endfield" ? "endfield" : "arknights";
  const role = roleById(data.role);
  const roleId = role?.game === game ? role.id : null;
  if (data.role && !roleId) {
    return { error: { status: 409, text: "当前角色已删除或游戏不匹配，请重新选择角色。", source: "角色档案" } };
  }

  const prior = data.inventoryContext?.role === roleId ? data.inventoryContext : {};
  const recent = Array.isArray(prior.recent) ? prior.recent.map(inventorySubject).filter(Boolean).slice(-12) : [];

  function answerInventory(query) {
    const { subjects, full } = query;
    const inventoryContext = {
      role: roleId,
      recent: [...recent.filter((s) => !subjects.includes(s)), ...new Set(subjects)].slice(-12),
      last: subjects,
      full,
    };
    let scan = roleId ? snapshot(roleId, "Depot") : null;
    let observed = scan?.observed ?? 0;
    const candidates = [...new Set([prior.pendingJob, prior.scanJob, data.chatJob].filter((id) => typeof id === "string"))];
    for (const id of candidates) {
      const previous = chatRunner.scans(id).find((s) => s.kind === "Depot" && s.role === roleId);
      if (previous && (!roleId || previous.client === role.server) && previous.at >= observed) {
        scan = previous;
        observed = previous.at;
        inventoryContext.scanJob = id;
      }
    }
    for (const id of candidates) {
      const job = chatRunner.joinInventory(id, roleId, query);
      if (job) {
        return {
          source: "本机仓库查询",
          text: "博士，正在清点仓库，这次扫描会一起回答。",
          job,
          inventoryContext: { ...inventoryContext, pendingJob: id },
        };
      }
    }
    if (scan && !query.fresh) return { source: "仓库快照", ...readInventory(query, scan), inventoryContext };
    const step = subjects.length ? { action: "InspectMaterial", value: subjects[0] } : { action: "Depot" };
    const job = chatRunner.start(chatRunner.propose({ steps: [step] }, roleId, query).id);
    inventoryContext.pendingJob = job.id;
    return {
      source: "本机仓库查询",
      text: subjects.length ? "博士，我去仓库查一下" + subjects.join("、") + "。" : "博士，我去清点一下仓库。",
      job,
      inventoryContext,
    };
  }

  if (game === "arknights") {
    const query = parseInventoryRequest(data.message, prior);
    if (query) return { local: answerInventory(query) };
  }

  const rosterQuery = data.message.replace(/[\s，,。！？!?]/g, "");
  const sanity = rosterQuery.replace(
    /^(?:请|帮我|麻烦|查询|查查|查一下|查|看看|看下|查看|我|现在|当前|还有|剩余|多少|的|下|一下|点|剩多少|剩下|还剩|有多少|游戏里|呀|啊|呢|吗)*/,
    ""
  );
  if (data.mode !== "model" && game === "arknights" && /^理智(?:还有|还剩|剩下|是多少|多少|剩多少|了|点|呢|啊|呀|吗)*$/.test(sanity)) {
    const existing = data.chatJob && chatRunner.inspect(data.chatJob);
    const job =
      existing?.status === "running" && existing.role === roleId && existing.summary === "查询当前理智"
        ? existing
        : chatRunner.start(chatRunner.propose({ steps: [{ action: "ReadSanity" }] }, roleId).id);
    return { local: { source: "本机理智查询", text: "博士，我去看看游戏里现在有多少理智。", job } };
  }

  const countQuery = /^(?:请帮我|帮我|请)?(?:查询|查一下|查查|查|看看|看下|看一下|统计一下|统计|数一下|数数)?(?:一下)?(?:我|账号|帐号|当前|现在|目前|总共|一共|已拥有|拥有|已招募|的)*(?:有?多少(?:个|名|位)?干员|干员(?:的)?(?:总数|数量|人数)(?:是多少|多少)?|干员有多少)(?:了|啊|呀|呢|吗)?$/.test(
    rosterQuery
  );
  const listQuery = /^(?:请|帮我|请帮我)?(?:看看|查查|识别一下|扫描一下)(?:我(?:现在)?有哪些干员|我的干员(?:列表)?)$/.test(rosterQuery);
  if (data.mode !== "model" && game === "arknights" && (countQuery || listQuery)) {
    const action = countQuery ? "CountOperators" : "OperBox";
    const summary = countQuery ? "统计当前干员数量" : "识别干员";
    const existing = data.chatJob && chatRunner.inspect(data.chatJob);
    const job =
      existing?.status === "running" && existing.role === roleId && existing.summary === summary
        ? existing
        : chatRunner.start(chatRunner.propose({ steps: [{ action }] }, roleId).id);
    return {
      local: {
        source: "本机干员识别",
        text: countQuery ? "博士，我去数数你现在有多少名干员。" : "正在读取当前游戏账号的干员列表。",
        job,
      },
    };
  }

  // New local fast paths (Penguin Stats, PRTS Copilot, Recruit Tags) in local mode
  if (data.mode !== "model" && game === "arknights") {
    const recruitMatch = /^(?:公招|公开招募|算公招)[：:\s]*(.+)$/.exec(data.message);
    if (recruitMatch) {
      const res = calculateRecruitTags(recruitMatch[1]);
      return { local: { source: "ArknightsGameData 公招计算器", text: formatRecruitReply(res), tools: ["calculate_recruit_tags"] } };
    }
    const farmMatch =
      /^(?:去?哪(?:儿|里)?刷|刷什么(?:关|图)|推荐刷)[：:\s]*(.+)$/.exec(data.message) ||
      /^(.+?)(?:去?哪(?:关|儿)?刷|哪关掉率(?:最)?高|掉率最高|在哪刷)/.exec(data.message);
    if (farmMatch) {
      try {
        const res = await findFarmingStages(farmMatch[1].replace(/[？?！!。]+$/, ""));
        return { local: { source: "企鹅物流统计 v2", text: formatFarmingReply(res), tools: ["find_farming_stages"] } };
      } catch (e) {
        return { local: { source: "企鹅物流统计 v2", text: "企鹅物流查询失败：" + e.message } };
      }
    }
    const prepareCopilotMatch = /^(?:准备|运行|执行)\s*(?:抄?作业|copilot)\s*#?(\d+)$/i.exec(data.message.trim());
    if (prepareCopilotMatch) {
      try {
        const downloaded = await downloadCopilotJson(Number(prepareCopilotMatch[1]), {});
        return {
          local: proposal(
            {
              steps: [{ action: "Copilot", copilotId: downloaded.id, optionsJson: JSON.stringify({ formation: true }) }],
            },
            roleId,
          ),
        };
      } catch (e) {
        return { local: { source: "PRTS Copilot", text: "准备作业失败：" + e.message } };
      }
    }
    const copilotMatch =
      /^(?:搜|找|查)?(?:抄?作业|copilot)[：:\s]*(.+)$/i.exec(data.message) ||
      /^([A-Za-z0-9-]+)\s*(?:的)?(?:MAA)?(?:抄?作业|攻略)$/i.exec(data.message);
    if (copilotMatch) {
      try {
        const res = await searchCopilots({ stage: copilotMatch[1].trim(), roleId });
        return { local: { source: "PRTS Copilot", text: formatCopilotReply(res), tools: ["search_maa_copilot"] } };
      } catch (e) {
        return { local: { source: "PRTS Copilot", text: "PRTS Copilot 检索失败：" + e.message } };
      }
    }
  }

  if (roleId && (game === "endfield" || data.mode !== "model")) {
    const answer = localFacts(roleId, data.message);
    if (answer) return { local: { source: "本机角色档案", text: answer } };
  }

  if (game === "endfield" && data.mode !== "model") {
    return { local: await endfieldChat(data.message, [], null) };
  }

  if (game === "arknights") {
    const focusCmd = data.message.trim().normalize("NFKC").replace(/\s+/g, "").replace(/[？?！!。]+$/, "");
    if (/^(?:请|帮我|请帮我|麻烦)?(?:把|将)?(?:明日方舟|游戏|游戏窗口|这项目)?(?:切换?到?|放到?|置于?|移到?)(?:前台|前面|最前面|最前|显示)|^切前台$|^置前游戏$/.test(focusCmd)) {
      const res = await focusLiveGame();
      return {
        local: {
          source: "游戏窗口控制",
          text: res.ok
            ? (res.focused ? "博士，已将明日方舟游戏窗口切到前台，并同步刷新了小窗画面。" : "博士，已尝试前置明日方舟窗口并刷新画面。")
            : `切前台失败：${res.error || "请先打开明日方舟 PC 客户端。"}`,
          tools: ["focus_arknights_window"],
          toolResults: [{ tool: "focus_arknights_window", result: res }],
        },
      };
    }
    if (asksGameStatus(data.message)) {
      const result = await inspectGame();
      return {
        local: {
          source: "本机运行状态",
          text: result.text,
          tools: ["inspect_game_status"],
          toolResults: [{ tool: "inspect_game_status", result }],
        },
      };
    }
    if (/^(?:停止|取消|停止唤醒|取消唤醒)[！!。]?$/.test(data.message.trim()) && chatRunner.waking) {
      await chatRunner.stopActive();
      return { local: { source: "MAA · StartUp", text: "已发送停止唤醒信号，正在中止。" } };
    }
    if (/^(?:请|帮我|请帮我)?(?:MAA\s*)?开始唤醒[！!。]?$/i.test(data.message)) {
      const { client, connection } = data.wake ?? {};
      if (!["Official", "Bilibili", "txwy", "YoStarEN", "YoStarJP", "YoStarKR"].includes(client) || !["PC", "MuMuEmulator12"].includes(connection)) {
        return { local: { text: "请先选择客户端类型，再选择连接配置。", source: "唤醒设置", action: "choose_wake" } };
      }
      const bridge = maaBridge.state();
      if (nativeBusy || (bridge.online && bridge.jobs.some((job) => ["等待领取", "已下发", "已请求停止"].includes(job.status) && job.type !== "HeartBeat"))) {
        return { error: { status: 409, text: "MAA 还有任务未结束，请稍后再唤醒。", source: "MAA · StartUp" } };
      }
      return { local: { text: await chatRunner.wake(client, connection), source: "MAA · StartUp" } };
    }
    const cmd = data.message.replace(/[！!。]+$/, "").trim();
    if (/^(开始|开始吧|开始执行|开始执行吧|执行|执行吧|确认执行|确认|可以|取消|停止|进度|现在怎么样了)$/.test(cmd) && (data.chatJob || /^(开始|开始吧|开始执行|执行|确认执行)$/.test(cmd))) {
      const current = data.chatJob && chatRunner.inspect(data.chatJob);
      if (!current) {
        return { local: { source: "MAA 任务", job: null, text: "当前没有可继续的任务。请再说一次要做什么，例如「把仓库导出成表格」。" } };
      }
      if (current.status === "ready" && current.role !== roleId) {
        return { error: { status: 409, text: "角色已变更，请为当前角色重新准备任务。", source: "MAA 任务" } };
      }
      if (!["取消", "停止", "进度", "现在怎么样了"].includes(cmd) && current.status !== "ready") {
        return { local: { source: "MAA 任务", text: "当前没有等待确认的新任务。" } };
      }
      const job = ["取消", "停止"].includes(cmd)
        ? await chatRunner.stop(data.chatJob)
        : ["进度", "现在怎么样了"].includes(cmd)
          ? chatRunner.inspect(data.chatJob)
          : chatRunner.start(data.chatJob);
      return { local: { source: "MAA 任务", text: job?.text || "任务已过期。", job } };
    }
    if (["MAA 工作台", "MAA工作台"].includes(data.message)) {
      return { local: { source: "MAA 工作台", text: "已打开工作台。", action: "maa_workbench" } };
    }
    const known = localPlan(data.message.replace(/^MAA\s*/i, ""));
    if (known) return { local: proposal(known, roleId) };
  }

  return { modelTurn: { game, roleId, recent, answerInventory } };
}

function finalizeModelReply(reply, data, roleId, answerInventory) {
  if (reply.queries) {
    const { plan, inventory } = prepareReadQueries(reply.queries);
    if (!plan && inventory) return answerInventory(inventory);
    if (!plan) return { errorStatus: 400, errorText: "没有可执行的查询。" };
    const existing = data.chatJob && chatRunner.inspect(data.chatJob);
    const job =
      existing?.status === "running" && existing.role === roleId && existing.summary === plan.summary
        ? inventory
          ? chatRunner.joinInventory(existing.id, roleId, inventory)
          : existing
        : chatRunner.start(chatRunner.propose(plan, roleId, inventory).id);
    if (!job) return { errorStatus: 409, errorText: "已有任务在执行，请稍后再查。" };
    return { ...reply, source: "本机游戏查询", text: "博士，正在" + plan.summary + "。", job };
  }
  return reply.plan ? { ...reply, ...proposal(reply.plan, roleId) } : reply;
}

app.post("/chat", originJsonGuard, limitBytes(160 * 1024, "请求过长，请缩短内容或新建会话。"), async (c) => {
  const { data, error } = await parseJsonObject(c);
  if (error) return fail(c, 400, error);

  try {
    const prep = await prepareChatTurn(data);
    if (prep.error) return fail(c, prep.error.status, prep.error.text, prep.error.source);
    if (prep.local) return jsonRes(c, 200, prep.local);

    const { game, roleId, recent, answerInventory } = prep.modelTurn;
    if (data.mode !== "model") {
      const run = await assistant.createRun();
      const result = await run.start({ inputData: { message: data.message } });
      if (result.status !== "success") throw Error("tool failed");
      return jsonRes(c, 200, result.result);
    }

    const disconnect = new AbortController();
    const signal = AbortSignal.any([disconnect.signal, AbortSignal.timeout(120_000)]);
    const rawReq = c.env?.incoming;
    const cancel = () => disconnect.abort();
    rawReq?.once?.("close", cancel);
    try {
      const saved = await readModelSettings();
      if (!saved) return fail(c, 400, "请先保存模型和 API Key。", "模型设置");
      signal.throwIfAborted();
      const history = modelHistory(data.history);
      const model = { id: saved.model, apiKey: saved.apiKey, ...(saved.baseURL ? { url: saved.baseURL } : {}), api: "chat" };
      if (game === "endfield") {
        return jsonRes(c, 200, await endfieldChat(data.message, history, model, signal));
      }
      if (recent.length) history.push({ role: "assistant", content: "最近查询的仓库材料：" + recent.join("、") });
      const reply = await chatWithModel({
        model,
        messages: [...history, { role: "user", content: data.message }],
        roleId,
        threadId: data.threadId || null,
        markdown: Boolean(data.markdown),
        website: data.website===true,
        stopMaaTask: async () => {
          const stoppedLocal = await chatRunner.stopActive();
          return { ok: true, stoppedLocal };
        },
        abortSignal: signal,
      });
      const finalPayload = finalizeModelReply(reply, data, roleId, answerInventory);
      if (finalPayload.errorStatus) return fail(c, finalPayload.errorStatus, finalPayload.errorText);
      return jsonRes(c, 200, finalPayload);
    } catch (err) {
      return fail(c, signal.aborted ? 504 : 502, modelErrorText(signal.reason ?? err), "模型调用失败");
    } finally {
      rawReq?.off?.("close", cancel);
    }
  } catch (err) {
    return jsonRes(c, 500, { text: err?.message || "工具执行失败。请确认本机入口配置正确。", source: "执行失败" });
  }
});

app.post("/chat/stream", originJsonGuard, limitBytes(160 * 1024, "请求过长，请缩短内容或新建会话。"), async (c) => {
  const { data, error } = await parseJsonObject(c);
  if (error) return fail(c, 400, error);

  const prep = await prepareChatTurn(data);
  if (prep.error) return fail(c, prep.error.status, prep.error.text, prep.error.source);
  if (prep.local) return jsonRes(c, 200, prep.local);

  const { game, roleId, recent, answerInventory } = prep.modelTurn;
  if (data.mode !== "model") {
    const run = await assistant.createRun();
    const result = await run.start({ inputData: { message: data.message } });
    if (result.status !== "success") return fail(c, 500, "工具执行失败。");
    return jsonRes(c, 200, result.result);
  }

  const saved = await readModelSettings();
  if (!saved) return fail(c, 400, "请先保存模型和 API Key。", "模型设置");

  return streamSSE(c, async (stream) => {
    const disconnect = new AbortController();
    const signal = AbortSignal.any([disconnect.signal, AbortSignal.timeout(120_000)]);
    stream.onAbort(() => disconnect.abort());
    try {
      const history = modelHistory(data.history);
      const model = { id: saved.model, apiKey: saved.apiKey, ...(saved.baseURL ? { url: saved.baseURL } : {}), api: "chat" };
      if (game === "endfield") {
        const endfieldReply = await endfieldChat(data.message, history, model, signal);
        await stream.writeSSE({ event: "done", data: JSON.stringify(endfieldReply) });
        return;
      }
      if (recent.length) history.push({ role: "assistant", content: "最近查询的仓库材料：" + recent.join("、") });
      const reply = await streamWithModel({
        model,
        messages: [...history, { role: "user", content: data.message }],
        roleId,
        threadId: data.threadId || "main",
        markdown: true,
        website: data.website===true,
        stopMaaTask: async () => {
          const stoppedLocal = await chatRunner.stopActive();
          return { ok: true, stoppedLocal };
        },
        abortSignal: signal,
        onEvent: (evt) => {
          stream.writeSSE({ event: evt.type, data: JSON.stringify(evt) }).catch(() => {});
        },
      });
      const finalPayload = finalizeModelReply(reply, data, roleId, answerInventory);
      if (finalPayload.errorStatus) {
        await stream.writeSSE({ event: "error", data: JSON.stringify({ text: finalPayload.errorText, source: "请求失败" }) });
        return;
      }
      await stream.writeSSE({ event: "done", data: JSON.stringify(finalPayload) });
    } catch (err) {
      if (!signal.aborted) {
        await stream
          .writeSSE({ event: "error", data: JSON.stringify({ text: modelErrorText(err), source: "模型调用失败" }) })
          .catch(() => {});
      }
    }
  });
});

app.all("/chat", (c) => textRes(c, 405, "Method Not Allowed"));
app.all("/chat/stream", (c) => textRes(c, 405, "Method Not Allowed"));
app.notFound((c) => textRes(c, 404, "Not found"));

const server = serve(
  {
    fetch: app.fetch,
    port,
    hostname: "127.0.0.1",
  },
  (info) => {
    port = info.port;
    origin = "http://127.0.0.1:" + port;
    chatRunner = createChatRunner(maaBridge, port);
    startScheduler();
    if (process.env.RIIC_DESKTOP_CHILD === "1" && process.connected) {
      process.send({ type: "ready", origin });
    }
    console.log(origin);
  }
);

async function shutdown() {
  stopScreenMonitor();
  stopScheduler();
  closePlayerStore();
  await Promise.allSettled([closeMemoryStores(), disconnectMcpHub()]);
  server?.close?.();
}
if (process.env.RIIC_DESKTOP_CHILD === "1" && process.connected) {
  process.once("disconnect", () => {
    setTimeout(() => process.exit(1), 5000).unref();
    shutdown().then(() => process.exit(0), () => process.exit(1));
  });
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
