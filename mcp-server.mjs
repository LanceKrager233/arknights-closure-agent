import { MCPServer } from "@mastra/mcp";
import { lookupTool } from "./assistant.mjs";
import { copilotSearchTool } from "./copilot-search.mjs";
import { knowledgeTool } from "./knowledge.mjs";
import { describeTaskTool, planTool } from "./maa-chat.mjs";
import { maaSourceTool } from "./maa-source.mjs";
import { penguinFarmingTool } from "./penguin-stats.mjs";
import { roles, localFacts, listGoals } from "./player-store.mjs";
import { projectSearchTool } from "./project-search.mjs";
import { recruitCalcTool } from "./recruit-calc.mjs";
import { estimateSanity, scheduleReminderTool } from "./scheduler.mjs";
import { forgetMemoryTool, recallMemoryTool, rememberFactTool } from "./long-term-memory.mjs";
import { captureScreenTool, inspectMaaConfigTool, planDailyRoutineTool, prepareCopilotTool } from "./maa-engine.mjs";
import { loadDotEnv } from "./runtime-paths.mjs";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";

loadDotEnv();

const listRolesTool = createTool({
  id: "list_doctor_profiles",
  description: "列出本机保存的博士游戏账号与各自当前推算理智、养成目标数量。",
  inputSchema: z.object({}),
  execute: async () => ({
    roles: roles().map((r) => ({
      ...r,
      sanity: r.game === "arknights" ? estimateSanity(r.id) : null,
      goals: listGoals(r.id).length,
    })),
  }),
});

const queryFactsTool = createTool({
  id: "query_saved_profile",
  description: "根据角色 ID 查询本机保存的仓库材料、干员练度快照、养成目标或可攒抽数。",
  inputSchema: z.object({
    roleId: z.string().trim().min(1),
    question: z.string().trim().min(1),
  }),
  execute: async ({ roleId, question }) => ({
    roleId,
    text: localFacts(roleId, question) || "没有对应的已保存记录。",
  }),
});

const server = new MCPServer({
  id: "arknights-closure-agent",
  name: "arknights-closure-agent",
  version: "1.0.0",
  description: "明日方舟个人桌宠助手（可露希尔）MCP 服务：提供企鹅物流最优刷图、PRTS Copilot 抄作业、公招词条计算、基建干员图鉴、本地知识库检索及博士档案查询。",
  tools: {
    find_farming_stages: penguinFarmingTool,
    search_maa_copilot: copilotSearchTool(),
    calculate_recruit_tags: recruitCalcTool,
    lookup_base_skills: lookupTool,
    search_knowledge: knowledgeTool(),
    search_maa_source: maaSourceTool,
    search_project: projectSearchTool(),
    describe_maa_task: describeTaskTool,
    prepare_maa_tasks: planTool,
    inspect_maa_config: inspectMaaConfigTool,
    prepare_maa_copilot_run: prepareCopilotTool(null),
    plan_maa_daily_routine: planDailyRoutineTool(null),
    capture_and_read_screen: captureScreenTool,
    remember_fact: rememberFactTool(null),
    recall_long_term_memory: recallMemoryTool(null),
    forget_memory: forgetMemoryTool(null),
    list_doctor_profiles: listRolesTool,
    query_saved_profile: queryFactsTool,
    manage_schedules: scheduleReminderTool(null),
  },
});

await server.startStdio();
