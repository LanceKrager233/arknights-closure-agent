import { readFile } from "node:fs/promises";
import path from "node:path";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { checkBoxCompatibility, downloadCopilotJson } from "./copilot-search.mjs";
import { findMaaEntry } from "./desktop-maa.mjs";
import { recallMemories } from "./long-term-memory.mjs";
import { preparePlan } from "./maa-chat.mjs";
import { listGoals } from "./player-store.mjs";
import { resolveShortcutTarget } from "./runtime-paths.mjs";
import { estimateSanity } from "./scheduler.mjs";
import { captureLiveScreen, focusLiveGame } from "./screen-monitor.mjs";

export async function inspectMaaConfig() {
  const entry = await findMaaEntry().catch(() => null);
  if (!entry) return { configured: false, error: "未找到本机 MAA 入口。" };
  const target = await resolveShortcutTarget(entry);
  const root = path.dirname(target);
  try {
    const raw = JSON.parse((await readFile(path.join(root, "config", "gui.new.json"), "utf8")).replace(/^\uFEFF/, ""));
    const name = raw.Current || "Default";
    const gui = raw.Configurations?.[name]?.Gui || {};
    const conn = gui.ConnectSettings || {};
    const runtime = gui.RuntimeSettings || {};
    const taskOpts = gui.TaskOptions || {};
    return {
      configured: true,
      entry,
      root,
      profile: name,
      clientType: runtime.ClientType || "",
      connectMode: conn.Config || "",
      adbAddress: conn.Address || "",
      fightStage: taskOpts?.FightTask?.StageName || gui.MainFunctionSettings?.FightStage || "",
      infrastMode: taskOpts?.InfrastTask?.Mode ?? null,
      roguelikeTheme: taskOpts?.RoguelikeTask?.Theme || "",
    };
  } catch (err) {
    return { configured: true, entry, root, error: `读取 MAA 配置失败：${err.message}` };
  }
}

export const inspectMaaConfigTool = createTool({
  id: "inspect_maa_config",
  description: "只读检查本机 MAA 的客户端类型（官服/B服/外服）、连接方式（PC/MuMu模拟器）、ADB 地址与默认作战/肉鸽配置（自动脱敏）。",
  inputSchema: z.object({}),
  execute: async () => inspectMaaConfig(),
});

export function prepareCopilotTool(roleId = null) {
  return createTool({
    id: "prepare_maa_copilot_run",
    description: "下载 PRTS Copilot 作业 JSON 并按博士当前账号干员库校对，生成可直接确认运行的嵌入式 MaaCore Copilot 执行计划（不直接开打，需博士确认后运行）。",
    inputSchema: z.object({
      copilotId: z.number().int().positive().describe("PRTS Copilot 编号，例如 20304"),
      loopTimes: z.number().int().min(1).max(99).optional().describe("重复循环次数，默认 1"),
      formation: z.boolean().optional().describe("是否自动编队，默认 true"),
    }),
    execute: async ({ copilotId, loopTimes, formation }, { abortSignal } = {}) => {
      const downloaded = await downloadCopilotJson(copilotId, { signal: abortSignal });
      const box = checkBoxCompatibility(downloaded.operators.map((name) => ({ name })), roleId);
      const opts = { formation: formation ?? true, ...(loopTimes && loopTimes > 1 ? { loop_times: loopTimes } : {}) };
      const plan = preparePlan({
        steps: [{ action: "Copilot", copilotId: downloaded.id, optionsJson: JSON.stringify(opts) }],
      });
      return {
        ...plan,
        downloaded,
        boxCheck: box,
      };
    },
  });
}

export function planDailyRoutineTool(roleId = null) {
  return createTool({
    id: "plan_maa_daily_routine",
    description: "结合本机 MAA 配置、推算理智与长期记忆偏好，为博士一键编排完整日常任务链（唤醒 -> 基建换班 -> 自动公招 -> 信用收支 -> 领奖励 -> 可选刷图），生成待确认任务计划。",
    inputSchema: z.object({
      stage: z.string().trim().regex(/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)+$/).optional().describe("如需要清体力，填写目标关卡如 1-7、CE-6"),
      times: z.number().int().min(1).max(99).optional().describe("作战次数"),
      includeWakeUp: z.boolean().optional().describe("是否包含 StartUp 开始唤醒，默认 true"),
      includeInfrast: z.boolean().optional().describe("是否包含基建换班，默认 true"),
      includeRecruit: z.boolean().optional().describe("是否包含自动公招，默认 false"),
      includeMallAward: z.boolean().optional().describe("是否收信用与领日常奖励，默认 true"),
    }),
    execute: async ({ stage, times, includeWakeUp = true, includeInfrast = true, includeRecruit = false, includeMallAward = true }) => {
      const [maaCfg, sanity, prefs] = await Promise.all([
        inspectMaaConfig(),
        Promise.resolve(roleId ? estimateSanity(roleId) : null),
        Promise.resolve(recallMemories("刷图 日常 基建 偏好", { roleId, limit: 4, touch: false })),
      ]);
      const goals = roleId ? listGoals(roleId) : [];
      const steps = [];
      if (includeWakeUp) steps.push({ action: "LinkStart-WakeUp" });
      if (includeInfrast) steps.push({ action: "LinkStart-Base" });
      if (includeRecruit) steps.push({ action: "LinkStart-Recruiting" });
      if (includeMallAward) {
        steps.push({ action: "LinkStart-Mall" }, { action: "LinkStart-Mission" });
      }
      if (stage) {
        steps.push({ action: "Fight", stage: stage.toUpperCase(), times: times || 1 });
      }
      if (!steps.length) steps.push({ action: "LinkStart" });
      const plan = preparePlan({ steps });
      return {
        ...plan,
        context: {
          maaClient: maaCfg.clientType || "未读到",
          estimatedSanity: sanity,
          goalTitles: goals.map((g) => g.title),
          rememberedPreferences: prefs.map((p) => p.content),
        },
      };
    },
  });
}

export const captureScreenTool = createTool({
  id: "capture_and_read_screen",
  description: "实时抓取当前明日方舟游戏画面（仅只读抓屏，不点击游戏），推送到监控小窗展示，并用 RapidOCR 识别屏幕上的文字与坐标（如理智、按钮、所在界面），让助手看清当前游戏画面。",
  inputSchema: z.object({
    withOcr: z.boolean().optional().describe("是否运行 OCR 提取文字坐标，默认 true"),
  }),
  execute: async ({ withOcr = true }) => captureLiveScreen({ withOcr }),
});

export const focusGameTool = createTool({
  id: "focus_arknights_window",
  description: "将已经打开但被遮挡或最小化的明日方舟 PC 客户端窗口立即切到前台，并刷新实时画面小窗截图。仅在用户要求切前台、显示/前置已开启的游戏窗口时使用。",
  inputSchema: z.object({}),
  execute: async () => focusLiveGame(),
});

export function stopMaaTaskTool(stopper) {
  return createTool({
    id: "stop_active_maa_task",
    description: "立即停止当前正在运行的嵌入式 MaaCore 或 MAA 远程任务。",
    inputSchema: z.object({}),
    execute: async () => stopper(),
  });
}
