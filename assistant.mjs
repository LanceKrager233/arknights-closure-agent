import riicPages from "./riic-pages.cjs";
import aliases from "./data/material-aliases.json" with {type:"json"};
import {cleanDisplayText, cleanMarkdownReply} from "./model-reply.mjs";
import { localFacts } from "./player-store.mjs";
import { gameStatusTool } from "./game-status.mjs";
import { planTool,describeTaskTool,canonicalMaterialName } from "./maa-chat.mjs";
import { maaSourceTool } from "./maa-source.mjs";
import { Agent } from "@mastra/core/agent";
import { UnicodeNormalizer } from "@mastra/core/processors";
import { createStep, createWorkflow } from "@mastra/core/workflows";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import operators from "./data/operator-catalog.json" with {type:"json"};
import skills from "./data/building-skill-catalog.json" with {type:"json"};
import { gameTool, mumuArknightsTool, mumuTool } from "./desktop-game.mjs";
import { maaTool } from "./desktop-maa.mjs";
import { knowledgeTool } from "./knowledge.mjs";
import { projectSearchTool } from "./project-search.mjs";
import { getMemory, resourceIdFor } from "./memory-store.mjs";
import { discoverMcpTools } from "./mcp-hub.mjs";
import { penguinFarmingTool } from "./penguin-stats.mjs";
import { copilotSearchTool } from "./copilot-search.mjs";
import { recruitCalcTool } from "./recruit-calc.mjs";
import { sanityStatusTool, scheduleReminderTool } from "./scheduler.mjs";
import {
  formatLongTermMemoryBlock,
  forgetMemoryTool,
  recallMemories,
  recallMemoryTool,
  rememberFactTool,
} from "./long-term-memory.mjs";
import {
  captureScreenTool, focusGameTool,
  inspectMaaConfigTool,
  planDailyRoutineTool,
  prepareCopilotTool,
  stopMaaTaskTool,
} from "./maa-engine.mjs";

const SKILLS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "skills");
function configuredSkillPaths() {
  const dirs = [];
  if (existsSync(SKILLS_DIR)) dirs.push(SKILLS_DIR);
  const userSkills = path.join(homedir(), "Documents", "knowledge", "skills");
  if (existsSync(userSkills)) dirs.push(userSkills);
  return dirs;
}

const byName = new Map(operators.map(op => [op.name, op]));
export const lookupTool = createTool({
  id: "lookup_base_skills", description: "从干员图鉴查询基建技能和解锁条件",
  inputSchema: z.object({ name: z.string().optional() }),
  execute: async ({name}) => {
    const op = byName.get(name);
    if(!op)return {action:"choose_skill",text:"博士，想看谁的基建技能？",operators:[]};
    const lines = op.buildingSkills.map(s => {
      const skill = skills[s.id];
      return skill && `${skill.name} · 精${s.elite} Lv.${s.level}\n${skill.descriptionRich.replace(/<[^>]*>/g,"")}`;
    }).filter(Boolean);
    return { text: name + "的基建技能\n\n" + (lines.join("\n\n") || "图鉴暂无记录。"), source: "本地干员图鉴", operators:[{id:op.id,name:op.name,portrait:`/operator-portrait/${encodeURIComponent(op.id)}`}] };
  },
});
const input = z.object({ message: z.string().trim().min(1).max(500) });
const action = z.object({ tool: z.enum(["lookup_base_skills","open_arknights","open_mumu","open_mumu_arknights","open_maa","help"]), name: z.string().optional() });
const operatorCard=z.object({id:z.string(),name:z.string(),portrait:z.string()});
const output = z.object({ text:z.string(), source:z.string(), action:z.string().optional(),operators:z.array(operatorCard).optional() });
export function makeAssistant(launcher = gameTool(), maaLauncher = maaTool(), mumuGameLauncher=mumuArknightsTool(), mumuLauncher=mumuTool()) {
  const route = createStep({ id:"choose-tool", inputSchema:input, outputSchema:action, execute: async ({inputData}) => {
    const msg = inputData.message.trim();
    if(isExplicitMumuLaunch(msg))return{tool:"open_mumu_arknights"};
    if(isExplicitMumuOnlyLaunch(msg))return{tool:"open_mumu"};
    if (isExplicitLaunch(msg)) return { tool:"open_arknights" };
    if (isExplicitMaaLaunch(msg)) return {tool:"open_maa"};
    const subject=msg.replace(/^(?:请帮我|帮我|请)?(?:查询|查看|查一下|查|看看|看)?(?:干员)?\s*/,"")
      .replace(/(?:的)?(?:基建)?(?:技能|效果|图鉴)?(?:是什么|有哪些|怎么样)?[？?！!。\s]*$/,"").trim();
    const op = byName.get(subject) || operators.filter(o => o.name.length>1 && msg.includes(o.name)).sort((a,b)=>b.name.length-a.name.length)[0];
    if (op) return {tool:"lookup_base_skills", name:op.name};
    return {tool:"help"};
  }});
  const execute = createStep({ id:"run-tool", inputSchema:action, outputSchema:output, execute: async ({inputData:a}) => {
    if (a.tool === "lookup_base_skills") return lookupTool.execute({name:a.name});
    if (a.tool === "open_arknights") {
      const result=await launcher.execute({});
      if(result?.status==="needs_client_choice")return{text:"博士，你要使用哪种游戏客户端：明日方舟官方 PC 端，还是模拟器？",source:"本机游戏启动器",action:"choose_game_client"};
      return { text:"博士，已向 Windows 发送明日方舟启动请求。", source:"本机游戏启动器" };
    }
    if(a.tool==="open_mumu_arknights"){const result=await mumuGameLauncher.execute({});if(result?.status==="needs_mumu_entry")return{text:"博士，我没找到 MuMu 生成的明日方舟快捷方式。请先用“选择游戏入口…”指定它。",source:"MuMu 模拟器",action:"choose_game_client"};return{text:"博士，已请求通过 MuMu 模拟器启动明日方舟。",source:"MuMu 模拟器"};}
    if(a.tool==="open_mumu"){const result=await mumuLauncher.execute({});if(result?.status==="needs_mumu_entry")return{text:"博士，我没找到 MuMu 模拟器入口。",source:"MuMu 模拟器"};if(result?.status==="already_running")return{text:"博士，看到 MuMu 模拟器已经在运行啦。",source:"MuMu 模拟器进程检测"};if(result?.status==="running")return{text:"博士，看到 MuMu 模拟器已经启动啦。",source:"MuMu 模拟器进程检测"};return{text:"博士，已发送 MuMu 模拟器启动请求；暂时还没检测到主进程。",source:"MuMu 模拟器"};}
    if(a.tool==="open_maa"){await maaLauncher.execute({});return{text:"博士，已向 Windows 发送 MAA 启动请求。",source:"本机 MAA"};}
    return {text:"本地模式支持查干员、搜索知识库和准备 MAA 任务。试试「阿米娅的基建技能」「查知识库 换班」或「领取奖励」。", source:"本地指令"};
  }});
  return createWorkflow({id:"closure-desktop",inputSchema:input,outputSchema:output}).then(route).then(execute).commit();
}

function launchCommand(message) {
  return message.normalize("NFKC").replace(/\s+/g,"").toLowerCase()
    .replace(/^(?:请帮我|请|麻烦你帮我|麻烦帮我|帮我|给我|帮忙)?(?:现在|立即)?/,"")
    .replace(/[吧呀。!]+$/,"");
}
export function isExplicitLaunch(message) {
  return /^(?:打开|启动)(?:一下)?(?:官方|官服|官方pc端|pc端)?明日方舟(?:官方pc端|pc端|官服|客户端|启动器)?$/.test(launchCommand(message));
}

export function isExplicitMumuLaunch(message){
  return /^(?:(?:通过|用|在)?mumu(?:模拟器)?(?:12)?(?:里|中)?(?:打开|启动)(?:一下)?|(?:打开|启动)(?:一下)?mumu(?:模拟器)?(?:12)?(?:里面|里|中)?的?)明日方舟$/.test(launchCommand(message));
}
export function isExplicitMumuOnlyLaunch(message){
  return /^(?:打开|启动)(?:一下)?mumu(?:模拟器)?(?:12)?$/.test(launchCommand(message));
}

export function isExplicitMaaLaunch(message){return /^(?:请|帮我|请帮我)?(?:打开|启动)(?:一下)?\s*MAA[吧呀。！!\s]*$/i.test(message.trim());}

export function groundedActionReply(toolResults){
  const item=[...toolResults].reverse().find(value=>["inspect_game_status","focus_arknights_window","open_arknights","open_mumu","open_mumu_arknights","open_maa"].includes(value.tool));
  if(!item)return null;const status=item.result?.status;
  if(item.tool==="inspect_game_status")return item.result?.text;
  if(item.tool==="focus_arknights_window")return item.result?.ok?(item.result.focused?"博士，已将明日方舟窗口切到前台并同步更新了实时画面。":"博士，已刷新明日方舟窗口显示并更新画面。"):(item.result?.error||"切前台失败，请确认明日方舟 PC 客户端正在运行。");
  if(item.tool==="open_arknights")return status==="needs_client_choice"?"博士，请先选择明日方舟官方 PC 端或模拟器。":status==="launch_requested"?"博士，已发送明日方舟启动请求。":null;
  if(item.tool==="open_mumu")return status==="running"?"博士，看到 MuMu 模拟器已经启动啦。":status==="already_running"?"博士，看到 MuMu 模拟器已经在运行啦。":status==="needs_mumu_entry"?"博士，我没找到 MuMu 模拟器入口。":"博士，已发送 MuMu 模拟器启动请求；暂时还没检测到主进程。";
  if(item.tool==="open_mumu_arknights")return status==="needs_mumu_entry"?"博士，我没找到 MuMu 的明日方舟入口。":"博士，已请求通过 MuMu 模拟器启动明日方舟。";
  if(item.tool==="open_maa")return status==="launch_requested"?"博士，已发送 MAA 启动请求。":null;
  return null;
}
export {cleanDisplayText};

// These tools describe bounded reads. Only the local job runner touches the game.
const liveTools={
  query_roster:createTool({id:"query_roster",description:"读取当前游戏账号的干员。count 数人数，list 列名单，operator 查一名干员是否拥有及练度。",
    inputSchema:z.object({view:z.enum(["count","list","operator"]),name:z.string().trim().min(1).optional()}),
    execute:async({view,name})=>view==="operator"?(name?{action:"InspectOperator",value:name}:{error:"请说明干员名称"}):{action:view==="count"?"CountOperators":"OperBox"}}),
  query_sanity:createTool({id:"query_sanity",description:"查看玩家此刻剩余理智、体力和上限。",inputSchema:z.object({}),execute:async()=>({action:"ReadSanity"})}),
  query_depot:createTool({id:"query_depot",description:"读取当前游戏仓库：list 查看库存，item 查一种或多种材料数量。多个材料使用 items。玩家要求重扫时 refresh=true。材料俗称："+Object.entries(aliases).map(([a,n])=>a+"="+n).join("、")+"。export 导出材料清单。",
    inputSchema:z.object({view:z.enum(["list","item","export"]),item:z.string().trim().min(1).optional(),items:z.array(z.string().trim().min(1)).max(12).optional(),refresh:z.boolean().optional(),format:z.enum(["csv","markdown","arkplanner","lolicon"]).optional()}),
    execute:async({view,item,items,refresh,format})=>view==="item"?((items?.length||item)?{action:"InspectMaterial",value:canonicalMaterialName(items?.[0]??item),items:(items?.length?items:[item]).map(canonicalMaterialName),refresh:!!refresh}:{error:"请说明物品名称"}):view==="export"?{action:"DepotExport",value:format||"csv",refresh:!!refresh}:{action:"Depot",refresh:!!refresh}}),
};
export function makeModelAssistant(model, launcher = gameTool(), allowLaunch = true, maaLauncher = maaTool(), allowMaaLaunch = true, mumuGameLauncher=mumuArknightsTool(), allowMumuGameLaunch=false, mumuLauncher=mumuTool(),allowMumuLaunch=false, roleId=null, extra={}) {
  const knowledge=knowledgeTool();
  const projectSearch=projectSearchTool();
  const markdown=Boolean(extra?.markdown);
  const useMemory=Boolean(extra?.useMemory);
  const extraTools=extra?.extraTools||{};
  const longTermContext=extra?.longTermContext||"";
  const stopMaaTask=extra?.stopMaaTask;
  const skillPaths=configuredSkillPaths();
  return new Agent({
    id: "closure-desktop-model",
    name: "可露希尔",
    model,
    ...(useMemory ? { memory: getMemory() } : {}),
    ...(skillPaths.length ? { skills: skillPaths } : {}),
    inputProcessors: [new UnicodeNormalizer({ stripControlChars: true })],
    instructions: [
      "用户要求看游戏是否已打开时调用 inspect_game_status。只根据本次观测作答，区分游戏进程、窗口、模拟器与游戏主页。",
      "你是明日方舟玩家的独立个人助手可露希尔。用中文简洁准确回答。",
      markdown
        ? "可使用清晰简洁的 GFM Markdown（标题、无序列表、代码段与表格）组织回复，勿输出冗余寒暄。"
        : "输出纯文本，不使用 ** 粗体 Markdown 标记。",
      "你具备跨会话长期记忆（Letta/MemGPT 模式）：遇到博士表达的持久偏好（如不吃药、不碎石、阵容喜好）、干员练度变化或计划时主动调用 remember_fact 记录；回顾早先刷图或历史安排时调用 recall_long_term_memory；过时信息调用 forget_memory。",
      "需要查看当前游戏画面内容、按钮或弹窗时，调用 capture_and_read_screen 抓屏并用 OCR 识别文字（不会点击游戏，同时会刷新监控小窗）。需要检查本机 MAA 客户端与连接配置时调用 inspect_maa_config。需要将已打开的明日方舟窗口切到前台时调用 focus_arknights_window，不重复启动新进程。",
      "需要为博士编排日常长草链条时优先使用 plan_maa_daily_routine；需要根据编号下载、核对干员库并一键生成自动抄作业计划时使用 prepare_maa_copilot_run。",
      "查询刷取材料的推荐关卡、掉率或单件期望理智时，优先调用 find_farming_stages（企鹅物流实时数据）；涉及自身库存或欠缺量时配合 query_depot。",
      "查询关卡自动战斗作业或 MAA 神秘代码时，调用 search_maa_copilot（PRTS Copilot），并优先推荐博士已持有全员干员的方案。",
      "收到公开招募词条（高资/资深/控场/快活等）计算需求时，调用 calculate_recruit_tags，不凭记忆遗漏或瞎猜。",
      "询问当前推算理智、回满时间时优先调用 query_sanity_estimate；设置定时提醒或每日数据刷新调用 manage_schedules（仅建立本机提醒，不自动启动游戏）。",
      "玩家用口语交办游戏操作时，调用 prepare_maa_tasks 按顺序准备任务，不要求玩家说 MAA 或工具名。例如换班、收菜、清理智、收信用、领奖、看仓库、抄作业。解释、假设、否定和暂缓不生成任务。如果有多种意思或缺关卡、次数等关键参数，只追问缺项。不能精确表达用户的限制就先说明，禁止悄悄丢弃限制。执行前只说已准备，实际状态由本机回执决定。纯查询当前账号数据一律用 query_roster、query_sanity 或 query_depot；有作战或换班等执行步骤的混合委托仍整体生成待确认计划。查看当前游戏画面优先 Capture。该工具用于游戏内任务，打开游戏和打开 MAA 仍用已有启动工具。",
      "查询干员基建技能、名称、解锁条件或效果时，必须调用 lookup_base_skills，未指定干员时省略 name，展示设施和技能效果筛选器。",
      "回答基建机制、组合、排班、布局、MAA 连接/执行/协议问题时，必须调用 search_knowledge，并在回答末尾列出命中的正文标题与小节。",
      "回答 MAA 代码实现、类、函数、任务识别流程时，必须用 search_maa_source 查询源码，并注明实际命中的文件、行号与提交。中文问题先转换为对应符号，如开始唤醒用 StartUp、窗口绑定用 AsstAttachWindow。",
      "回答本项目或 RIIC-Web 的代码问题时，调用 search_project，注明实际命中的项目、文件和行号。默认检索独立助手，检索 RIIC-Web 需设置 RIIC_PROJECT_DIR 指向对应仓库。不要混用两个项目的结果。",
      "源码与知识库检索时不读取或索要 .env、密钥、用户 Box、Cookie、运行日志、构建产物和私有 infra-cli；检索不到时说明具体缺口。结合当前问题和对话指代，自行决定查询工具和参数。自己的账号数据可直接查询，无需用户提供 Box。询问机制、举例、否定或暂缓时不要启动游戏查询。",
      "只有用户在当前消息中明确要求立即打开或启动明日方舟时，才调用 open_arknights。",
      "用户明确要求通过 MuMu 模拟器启动明日方舟时，必须调用 open_mumu_arknights，而不是通用 open_arknights。",
      "用户明确要求只打开 MuMu 模拟器时，必须调用 open_mumu。",
      "open_mumu 返回 running 时回复“博士，看到 MuMu 模拟器已经启动啦”；返回 already_running 时说明它已经在运行。不得把 launch_requested 说成已确认启动。",
      "open_arknights 返回 needs_client_choice 时，不得声称已经启动；必须询问用户选择官方 PC 端或模拟器。",
      "只有用户在当前消息中明确要求立即打开或启动 MAA 时，才调用 open_maa。解释、询问或否定指令不得调用。",
      "解释怎么打开、询问能否打开、否定或暂缓指令时，绝不能调用 open_arknights。",
      "结合已提供的对话历史理解追问。工具返回值是事实依据；回答中说明实际调用结果。",
      ...(longTermContext ? [longTermContext] : []),
    ].join("\n"),
    tools: {
      ...extraTools,
      ...(extra.website ? { riic_website:createTool({
        id:"riic_website",
        description:"博士明确要求操作内置 RIIC 网站时调用。open 打开页面，search 在技能Wiki搜索干员或在养成计算搜索素材，read 查看当前页面。只提交请求，桌面回执确认结果。不要用来代替游戏操作。",
        inputSchema:z.object({request:z.discriminatedUnion("action",[
          z.object({action:z.literal("open"),page:z.enum(Object.keys(riicPages))}),
          z.object({action:z.literal("search"),page:z.enum(["技能Wiki","养成计算"]),term:z.string().trim().min(1).max(60)}),
          z.object({action:z.literal("read")})
        ])}),
        execute:async ({request})=>({request})
      }) } : {}),
      ...liveTools,
      ...(roleId ? { query_saved_profile: createTool({ id: "query_saved_profile", description: "从已选角色的本地记录查已保存的养成目标、历史快照或估算抽数。实时库存和干员请使用游戏查询工具。", inputSchema: z.object({ question: z.string() }), execute: async ({ question }) => ({ text: localFacts(roleId, question) || "没有对应的已保存记录。" }) }) } : {}),
      inspect_game_status: gameStatusTool,
      inspect_maa_config: inspectMaaConfigTool,
      describe_maa_task: describeTaskTool,
      prepare_maa_tasks: planTool,
      prepare_maa_copilot_run: prepareCopilotTool(roleId),
      plan_maa_daily_routine: planDailyRoutineTool(roleId),
      capture_and_read_screen: captureScreenTool,
      focus_arknights_window: focusGameTool,
      ...(stopMaaTask ? { stop_active_maa_task: stopMaaTaskTool(stopMaaTask) } : {}),
      search_maa_source: maaSourceTool,
      lookup_base_skills: lookupTool,
      search_knowledge: knowledge,
      search_project: projectSearch,
      find_farming_stages: penguinFarmingTool,
      search_maa_copilot: copilotSearchTool(roleId),
      calculate_recruit_tags: recruitCalcTool,
      query_sanity_estimate: sanityStatusTool(roleId),
      manage_schedules: scheduleReminderTool(roleId),
      remember_fact: rememberFactTool(roleId),
      recall_long_term_memory: recallMemoryTool(roleId),
      forget_memory: forgetMemoryTool(roleId),
      ...(allowLaunch ? { open_arknights: launcher } : {}),
      ...(allowMumuGameLaunch ? { open_mumu_arknights: mumuGameLauncher } : {}),
      ...(allowMumuLaunch ? { open_mumu: mumuLauncher } : {}),
      ...(allowMaaLaunch ? { open_maa: maaLauncher } : {}),
    },
  });
}

function summarizeAgentOutput({ toolCalls, toolResults, rawText, modelId, fallbackModelId, markdown }) {
  const plan = toolResults.find((item) =>
    ["prepare_maa_tasks", "prepare_maa_copilot_run", "plan_maa_daily_routine"].includes(item.tool) &&
    Array.isArray(item.result?.steps)
  )?.result;
  const queries = toolResults.filter((item) => Object.hasOwn(liveTools, item.tool) && item.result?.action).map((item) => item.result);
  const website=toolResults.find(item=>item.tool==="riic_website")?.result?.request;
  const grounded = groundedActionReply(toolResults);
  const resultOperators = toolResults
    .flatMap((item) => item.result?.operators || [])
    .filter((item, index, all) => all.findIndex((other) => other.id === item.id) === index);
  const clean = markdown ? cleanMarkdownReply : cleanDisplayText;
  return {
    ...(plan ? { plan } : queries.length ? { queries } : website && !grounded ? {website} : {}),
    text: clean(grounded || rawText || "模型没有返回文字。"),
    source: `模型 · ${modelId ?? fallbackModelId}`,
    sources: toolResults
      .filter((item) => item.tool === "search_knowledge")
      .flatMap((item) => item.result?.results || [])
      .filter((row, i, all) => all.findIndex((other) => other.source === row.source && other.line === row.line) === i)
      .slice(0, 6),
    tools: [...new Set(toolCalls)],
    toolResults,
    ...(resultOperators.length ? { operators: resultOperators } : {}),
    ...(toolResults.some((item) => item.result?.action === "choose_skill")
      ? { action: "choose_skill", text: "博士，想看谁的基建技能？可以按设施和技能效果筛选。" }
      : {}),
    ...(toolResults.some((item) => item.tool === "open_arknights" && item.result?.status === "needs_client_choice")
      ? { action: "choose_game_client" }
      : {}),
  };
}

export async function chatWithModel({ model, messages, roleId = null, threadId = null, markdown = false, includeMcp = Boolean(threadId), website = false, stopMaaTask = null, launcher = gameTool(), abortSignal }) {
  const latest = [...messages].reverse().find((message) => message.role === "user")?.content ?? "";
  let extraTools = {};
  if (includeMcp) {
    try {
      extraTools = (await discoverMcpTools())?.tools || {};
    } catch {}
  }
  const useMemory = Boolean(threadId);
  let longTermContext = "";
  if (useMemory && latest) {
    try {
      longTermContext = formatLongTermMemoryBlock(recallMemories(latest, { roleId, limit: 5 }));
    } catch {}
  }
  const agent = makeModelAssistant(
    model,
    launcher,
    isExplicitLaunch(latest) && !isExplicitMumuLaunch(latest),
    maaTool(),
    isExplicitMaaLaunch(latest),
    mumuArknightsTool(),
    isExplicitMumuLaunch(latest),
    mumuTool(),
    isExplicitMumuOnlyLaunch(latest),
    roleId,
    { markdown, useMemory, extraTools, longTermContext, stopMaaTask, website }
  );
  const input = useMemory ? latest : messages;
  const execOpts = {
    maxSteps: 6,
    abortSignal,
    ...(useMemory ? { memory: { thread: threadId, resource: resourceIdFor(roleId) } } : {}),
  };
  const result = await agent.generate(input, execOpts);
  abortSignal?.throwIfAborted();
  const steps = result.steps ?? [];
  const toolCalls = steps.flatMap((step) => step.toolCalls ?? []).map((call) => call.payload?.toolName ?? call.toolName);
  const toolResults = steps.flatMap((step) => step.toolResults ?? []).map((item) => ({
    tool: item.payload?.toolName ?? item.toolName,
    result: item.payload?.result ?? item.output ?? item.result,
  }));
  return summarizeAgentOutput({
    toolCalls,
    toolResults,
    rawText: result.text,
    modelId: result.modelId,
    fallbackModelId: model.id,
    markdown,
  });
}

export async function streamWithModel({ model, messages, roleId = null, threadId = null, markdown = true, includeMcp = true, website = false, stopMaaTask = null, launcher = gameTool(), abortSignal, onEvent }) {
  const latest = [...messages].reverse().find((message) => message.role === "user")?.content ?? "";
  let extraTools = {};
  if (includeMcp) {
    try {
      extraTools = (await discoverMcpTools())?.tools || {};
    } catch {}
  }
  const useMemory = Boolean(threadId);
  let longTermContext = "";
  if (useMemory && latest) {
    try {
      longTermContext = formatLongTermMemoryBlock(recallMemories(latest, { roleId, limit: 5 }));
    } catch {}
  }
  const agent = makeModelAssistant(
    model,
    launcher,
    isExplicitLaunch(latest) && !isExplicitMumuLaunch(latest),
    maaTool(),
    isExplicitMaaLaunch(latest),
    mumuArknightsTool(),
    isExplicitMumuLaunch(latest),
    mumuTool(),
    isExplicitMumuOnlyLaunch(latest),
    roleId,
    { markdown, useMemory, extraTools, longTermContext, stopMaaTask, website }
  );
  const input = useMemory ? latest : messages;
  const execOpts = {
    maxSteps: 6,
    abortSignal,
    ...(useMemory ? { memory: { thread: threadId, resource: resourceIdFor(roleId) } } : {}),
  };
  const stream = await agent.stream(input, execOpts);
  const streamedCalls = [];
  const streamedResults = [];
  for await (const chunk of stream.fullStream) {
    abortSignal?.throwIfAborted();
    if (chunk.type === "text-delta" && chunk.payload?.text) {
      onEvent?.({ type: "delta", text: chunk.payload.text });
    } else if (chunk.type === "tool-call" && chunk.payload?.toolName) {
      streamedCalls.push(chunk.payload.toolName);
      onEvent?.({ type: "tool_call", tool: chunk.payload.toolName });
    } else if (chunk.type === "tool-result" && chunk.payload?.toolName) {
      streamedResults.push({ tool: chunk.payload.toolName, result: chunk.payload.result });
      onEvent?.({ type: "tool_result", tool: chunk.payload.toolName });
    }
  }
  const [finalText, finalSteps] = await Promise.all([
    stream.text.catch(() => ""),
    stream.steps.catch(() => []),
  ]);
  const toolCalls = finalSteps.length
    ? finalSteps.flatMap((step) => step.toolCalls ?? []).map((call) => call.payload?.toolName ?? call.toolName)
    : streamedCalls;
  const toolResults = finalSteps.length
    ? finalSteps.flatMap((step) => step.toolResults ?? []).map((item) => ({
        tool: item.payload?.toolName ?? item.toolName,
        result: item.payload?.result ?? item.output ?? item.result,
      }))
    : streamedResults;
  return summarizeAgentOutput({
    toolCalls,
    toolResults,
    rawText: finalText,
    modelId: model.id,
    fallbackModelId: model.id,
    markdown,
  });
}
