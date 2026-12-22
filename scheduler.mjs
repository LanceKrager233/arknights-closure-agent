import { Cron } from "croner";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { loadPenguinData } from "./penguin-stats.mjs";
import {
  deleteScheduleRow,
  insertScheduleRow,
  latestSanitySnapshot,
  listScheduleRows,
  markScheduleLastRun,
  saveSanitySnapshot,
  setScheduleEnabled,
} from "./player-store.mjs";

const SANITY_REGEN_MS = 6 * 60 * 1000;
const TIMEZONE = "Asia/Shanghai";

const jobs = new Map();
const eventSubscribers = new Set();

export function subscribeSchedulerEvents(listener) {
  eventSubscribers.add(listener);
  return () => eventSubscribers.delete(listener);
}

export function emitSchedulerEvent(event, data) {
  for (const listener of eventSubscribers) {
    try {
      listener(event, data);
    } catch {}
  }
}

export function recordSanity(roleId, current, max = 135, at = Date.now()) {
  if (!roleId) return null;
  const saved = saveSanitySnapshot(roleId, { current, max, at });
  if (saved) emitSchedulerEvent("sanity", estimateSanity(roleId));
  return saved;
}

export function estimateSanity(roleId, now = Date.now()) {
  const snap = latestSanitySnapshot(roleId);
  if (!snap) return null;
  const elapsed = Math.max(0, now - snap.observed);
  const gained = Math.floor(elapsed / SANITY_REGEN_MS);
  const estimated = Math.min(snap.max, snap.current + gained);
  const deficit = Math.max(0, snap.max - snap.current);
  const fullAt = snap.observed + deficit * SANITY_REGEN_MS;
  const remainingMs = Math.max(0, fullAt - now);
  return {
    observed: snap.current,
    observedAt: snap.observed,
    estimated,
    max: snap.max,
    isFull: estimated >= snap.max,
    remainingMinutes: Math.ceil(remainingMs / 60000),
    fullAt,
    fullAtText: new Date(fullAt).toLocaleString("zh-CN", { hour12: false }),
  };
}

export function validateCron(expression) {
  const expr = String(expression || "").trim();
  if (!expr) throw new Error("请输入 Cron 表达式（例如：0 8,20 * * *）。");
  const probe = new Cron(expr, { timezone: TIMEZONE, paused: true });
  const nextRun = probe.nextRun();
  probe.stop();
  return { expr, nextRun: nextRun ? nextRun.toISOString() : null };
}

function attachJob(row) {
  detachJob(row.id);
  if (!row.enabled) return null;
  const job = new Cron(
    row.cron,
    { timezone: TIMEZONE, protect: true },
    async () => {
      markScheduleLastRun(row.id, Date.now());
      if (row.kind === "refresh_penguin") {
        try {
          await loadPenguinData({ refresh: true });
          emitSchedulerEvent("schedule", {
            id: row.id,
            name: row.name,
            kind: row.kind,
            message: `${row.name}：已自动刷新企鹅物流国服最新掉率缓存。`,
            at: Date.now(),
          });
        } catch (err) {
          emitSchedulerEvent("schedule", {
            id: row.id,
            name: row.name,
            kind: "error",
            message: `${row.name} 刷新企鹅物流失败：${err.message}`,
            at: Date.now(),
          });
        }
        return;
      }
      const sanity = row.role ? estimateSanity(row.role) : null;
      const suffix = sanity ? `（当前推算理智约 ${sanity.estimated}/${sanity.max}）` : "";
      emitSchedulerEvent("schedule", {
        id: row.id,
        roleId: row.role,
        name: row.name,
        kind: row.kind,
        message: `${row.message}${suffix}`,
        at: Date.now(),
      });
    }
  );
  jobs.set(row.id, job);
  return job;
}

function detachJob(id) {
  const old = jobs.get(id);
  if (old) {
    old.stop();
    jobs.delete(id);
  }
}

export function listSchedules(roleId = null) {
  return listScheduleRows(roleId).map((row) => {
    const running = jobs.get(row.id);
    let nextRun = null;
    try {
      const next = running?.nextRun() ?? new Cron(row.cron, { timezone: TIMEZONE, paused: true }).nextRun();
      nextRun = next ? next.toISOString() : null;
    } catch {}
    return { ...row, nextRun };
  });
}

export function createSchedule({ roleId = null, name, cron, kind = "reminder", message, enabled = true }) {
  const safeName = String(name || "").trim().slice(0, 60);
  const safeMessage = String(message || safeName || "可露希尔定时提醒").trim().slice(0, 240);
  if (!safeName) throw new Error("请填写定时任务名称。");
  if (!["reminder", "refresh_penguin"].includes(kind)) throw new Error("仅支持 reminder 或 refresh_penguin 类型。");
  const { expr } = validateCron(cron);
  const row = insertScheduleRow({ role: roleId, name: safeName, cron: expr, kind, message: safeMessage, enabled });
  if (row.enabled) attachJob(row);
  return listSchedules(roleId).find((item) => item.id === row.id) || row;
}

export function toggleSchedule(id, enabled) {
  const row = setScheduleEnabled(id, enabled);
  if (row.enabled) attachJob(row);
  else detachJob(id);
  return listSchedules(row.role).find((item) => item.id === row.id) || row;
}

export function deleteSchedule(id) {
  detachJob(id);
  return deleteScheduleRow(id);
}

export function startScheduler() {
  stopScheduler();
  for (const row of listScheduleRows()) {
    if (row.enabled) {
      try {
        attachJob(row);
      } catch {}
    }
  }
}

export function stopScheduler() {
  for (const job of jobs.values()) job.stop();
  jobs.clear();
}

export function sanityStatusTool(roleId = null) {
  return createTool({
    id: "query_sanity_estimate",
    description: "根据本地最近一次 MAA/扫描保存的理智快照，按 6 分钟/点推算博士当前理智和回满时间。",
    inputSchema: z.object({}),
    execute: async () => {
      if (!roleId) return { ok: false, error: "当前未选中明日方舟角色。" };
      const est = estimateSanity(roleId);
      if (!est) return { ok: false, error: "尚无理智快照，请先询问一次理智或执行 MAA ReadSanity 后再推算。" };
      return { ok: true, ...est };
    },
  });
}

export function scheduleReminderTool(roleId = null) {
  return createTool({
    id: "manage_schedules",
    description: "查看、创建或删除本机可露希尔定时提醒（基于 croner，例如每日8点/20点基建换班提醒或刷新企鹅物流数据）。仅创建本地提醒与数据刷新，绝不自动启动游戏。",
    inputSchema: z.object({
      action: z.enum(["list", "create", "delete"]),
      name: z.string().trim().max(60).optional(),
      cron: z.string().trim().max(60).optional().describe("标准5段 Cron 表达式（北京时间），如 0 8,20 * * *"),
      message: z.string().trim().max(240).optional(),
      kind: z.enum(["reminder", "refresh_penguin"]).optional(),
      id: z.string().optional(),
    }),
    execute: async ({ action, name, cron, message, kind, id }) => {
      if (action === "list") return { schedules: listSchedules(roleId) };
      if (action === "delete") {
        if (!id) return { ok: false, error: "请提供要删除的任务 id。" };
        return { ok: deleteSchedule(id) };
      }
      if (!name || !cron) return { ok: false, error: "创建定时提醒需要 name 和 cron（如 0 8,20 * * *）。" };
      const created = createSchedule({ roleId, name, cron, message: message || name, kind: kind || "reminder" });
      return { ok: true, schedule: created };
    },
  });
}
