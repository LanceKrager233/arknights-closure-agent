import { Agent } from "@mastra/core/agent";
import { createStep, createWorkflow } from "@mastra/core/workflows";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import operators from "./data/operator-catalog.json" with {type:"json"};
import skills from "./data/building-skill-catalog.json" with {type:"json"};
import { gameTool, mumuArknightsTool, mumuTool } from "./desktop-game.mjs";
import { maaTool } from "./desktop-maa.mjs";
import { knowledgeTool } from "./knowledge.mjs";
import { projectSearchTool } from "./project-search.mjs";

const byName = new Map(operators.map(op => [op.name, op]));
export const lookupTool = createTool({
  id: "lookup_base_skills", description: "从干员图鉴查询基建技能和解锁条件",
  inputSchema: z.object({ name: z.string() }),
  execute: async ({name}) => {
    const op = byName.get(name);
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
    const op = operators.filter(o => msg.includes(o.name)).sort((a,b)=>b.name.length-a.name.length)[0];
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
    return {text:"我现在可以查干员的基建技能，也可以打开明日方舟或 MAA。", source:"本地指令"};
  }});
  return createWorkflow({id:"closure-desktop",inputSchema:input,outputSchema:output}).then(route).then(execute).commit();
}

export function isExplicitLaunch(message) {
  const text=message.trim().replace(/\s+/g,"");
  if(/(?:别|不要|先不|暂不|怎么|如何|能否|可以吗|会不会)/.test(text))return false;
  return text.includes("明日方舟")&&/(?:打开|启动)/.test(text)&&!/mumu/i.test(text);
}

export function isExplicitMumuLaunch(message){
  const text=message.trim().replace(/\s+/g,"").toLowerCase();
  if(/(?:别|不要|先不|暂不|怎么|如何|能否|可以吗|会不会)/.test(text))return false;
  return text.includes("mumu")&&text.includes("明日方舟")&&/(?:打开|启动)/.test(text);
}
export function isExplicitMumuOnlyLaunch(message){const text=message.trim().replace(/\s+/g,"").toLowerCase();if(/(?:别|不要|先不|暂不|怎么|如何|能否|可以吗|会不会)/.test(text))return false;return text.includes("mumu")&&!text.includes("明日方舟")&&/(?:打开|启动)/.test(text);}

export function isExplicitMaaLaunch(message){return /^(?:请|帮我|请帮我)?(?:打开|启动)(?:一下)?\s*MAA[吧呀。！!\s]*$/i.test(message.trim());}

export function groundedActionReply(toolResults){
  const item=[...toolResults].reverse().find(value=>["open_arknights","open_mumu","open_mumu_arknights","open_maa"].includes(value.tool));
  if(!item)return null;const status=item.result?.status;
  if(item.tool==="open_arknights")return status==="needs_client_choice"?"博士，请先选择明日方舟官方 PC 端或模拟器。":status==="launch_requested"?"博士，已发送明日方舟启动请求。":null;
  if(item.tool==="open_mumu")return status==="running"?"博士，看到 MuMu 模拟器已经启动啦。":status==="already_running"?"博士，看到 MuMu 模拟器已经在运行啦。":status==="needs_mumu_entry"?"博士，我没找到 MuMu 模拟器入口。":"博士，已发送 MuMu 模拟器启动请求；暂时还没检测到主进程。";
  if(item.tool==="open_mumu_arknights")return status==="needs_mumu_entry"?"博士，我没找到 MuMu 的明日方舟入口。":"博士，已请求通过 MuMu 模拟器启动明日方舟。";
  if(item.tool==="open_maa")return status==="launch_requested"?"博士，已发送 MAA 启动请求。":null;
  return null;
}
export function cleanDisplayText(text){return text.replace(/\*\*/g,"");}

export function makeModelAssistant(model, launcher = gameTool(), allowLaunch = true, maaLauncher = maaTool(), allowMaaLaunch = true, mumuGameLauncher=mumuArknightsTool(), allowMumuGameLaunch=false, mumuLauncher=mumuTool(),allowMumuLaunch=false) {
  const knowledge=knowledgeTool();
  const projectSearch=projectSearchTool();
  return new Agent({
    id: "closure-desktop-model",
    name: "可露希尔",
    model,
    instructions: [
      "你是明日方舟玩家的独立助手可露希尔。用中文简洁回答。",
      "输出纯文本，不使用 ** 粗体 Markdown 标记。",
      "查询干员基建技能、名称、解锁条件或效果时，必须调用 lookup_base_skills，不要凭记忆编造。",
      "回答基建机制、组合、排班、布局、MAA 连接/执行/协议问题时，必须调用 search_knowledge，并在回答末尾列出命中的正文标题与小节。",
      "回答 riic.autos / RIIC-Web 的项目架构、页面功能、API、代码实现、测试、数据流或部署边界时，必须调用 search_project，以返回的仓库路径和行号为依据。",
      "遵守项目 AGENTS.md：不读取或索要 .env、密钥、用户 Box、Cookie、运行日志、构建产物和私有 infra-cli；检索不到时说明具体缺口，不得编造。",
      "只有用户在当前消息中明确要求立即打开或启动明日方舟时，才调用 open_arknights。",
      "用户明确要求通过 MuMu 模拟器启动明日方舟时，必须调用 open_mumu_arknights，而不是通用 open_arknights。",
      "用户明确要求只打开 MuMu 模拟器时，必须调用 open_mumu。",
      "open_mumu 返回 running 时回复“博士，看到 MuMu 模拟器已经启动啦”；返回 already_running 时说明它已经在运行。不得把 launch_requested 说成已确认启动。",
      "open_arknights 返回 needs_client_choice 时，不得声称已经启动；必须询问用户选择官方 PC 端或模拟器。",
      "只有用户在当前消息中明确要求立即打开或启动 MAA 时，才调用 open_maa。解释、询问或否定指令不得调用。",
      "解释怎么打开、询问能否打开、否定或暂缓指令时，绝不能调用 open_arknights。",
      "结合已提供的对话历史理解追问。工具返回值是事实依据；回答中说明实际调用结果。",
    ].join("\n"),
    tools: { lookup_base_skills: lookupTool, search_knowledge:knowledge, search_project:projectSearch, ...(allowLaunch ? {open_arknights:launcher} : {}), ...(allowMumuGameLaunch?{open_mumu_arknights:mumuGameLauncher}:{}), ...(allowMumuLaunch?{open_mumu:mumuLauncher}:{}), ...(allowMaaLaunch ? {open_maa:maaLauncher} : {}) },
  });
}

export async function chatWithModel({ model, messages, launcher = gameTool() }) {
  const latest = [...messages].reverse().find(message => message.role === "user")?.content ?? "";
  const agent = makeModelAssistant(model, launcher, isExplicitLaunch(latest)&&!isExplicitMumuLaunch(latest), maaTool(), isExplicitMaaLaunch(latest),mumuArknightsTool(),isExplicitMumuLaunch(latest),mumuTool(),isExplicitMumuOnlyLaunch(latest));
  const result = await agent.generate(messages, { maxSteps: 4 });
  const steps = result.steps ?? [];
  const toolCalls = steps.flatMap(step => step.toolCalls ?? []).map(call => call.payload?.toolName ?? call.toolName);
  const toolResults = steps.flatMap(step => step.toolResults ?? []).map(item => ({
    tool: item.payload?.toolName ?? item.toolName,
    result: item.payload?.result ?? item.output ?? item.result,
  }));
  const grounded=groundedActionReply(toolResults);
  const resultOperators=toolResults.flatMap(item=>item.result?.operators||[]).filter((item,index,all)=>all.findIndex(other=>other.id===item.id)===index);
  return {
    text: cleanDisplayText(grounded || result.text || "模型没有返回文字。"),
    source: `模型 · ${result.modelId ?? model.id}`,
    tools: [...new Set(toolCalls)],
    toolResults,
    ...(resultOperators.length?{operators:resultOperators}:{}),
    ...(toolResults.some(item=>item.tool==="open_arknights"&&item.result?.status==="needs_client_choice")?{action:"choose_game_client"}:{}),
  };
}
