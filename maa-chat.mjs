import { recordAction,oldAction } from "./player-store.mjs";
import { recordSanity } from "./scheduler.mjs";
import { appDataDir, resolvePythonExecutable } from "./runtime-paths.mjs";
import { updateActionTelemetry, updateLiveFrame } from "./screen-monitor.mjs";
import { recordEpisodeMemory } from "./long-term-memory.mjs";
import {canonicalMaterialName,materialId,exportFormats,depotExport,inventoryCountReply,mergeInventoryRequest,readInventory,inventorySubject} from "./inventory.mjs";
export {canonicalMaterialName,inventoryQuantitySubject,inventoryCountReply,inventoryReport} from "./inventory.mjs";
import itemNames from "./data/item-names.json" with {type:"json"};
import customEntries from "./data/maa-custom-entries.json" with {type:"json"};
import parameterGuide from "./data/maa-parameter-guide.json" with {type:"json"};
import fields from "./data/maa-task-fields.json" with {type:"json"};
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, stat, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { maaActions } from "./maa-bridge.mjs";
import { nativeActions, nativeCommand, connectMaa } from "./maa-connection.mjs";
import { findMaaEntry } from "./desktop-maa.mjs";
import { wakeMaa, stopWake } from "./maa-wakeup.mjs";

const run=promisify(execFile);
const fileTasks={Copilot:"普通作业",SSSCopilot:"保全派驻作业",ParadoxCopilot:"悖论模拟作业",VideoRecognition:"作战视频识别"};
const coreNames={StartUp:"唤醒指定客户端",Recruit:"按条件公招",Infrast:"按条件换班",Mall:"按条件收信用",Award:"领取指定奖励",Roguelike:"指定主题肉鸽",Reclamation:"指定模式生息演算",Custom:"游戏内自定义任务",SingleStep:"单步战斗指令",OperProgress:"消耗材料培养干员"};
const names={InspectOperator:"查询指定干员",InspectMaterial:"查询指定物品",CountOperators:"统计当前干员数量",ReadSanity:"查询当前理智",FarmMaterial:"按掉落数量刷材料",RecruitCalc:"计算当前公招标签",DepotExport:"识别并导出仓库",...coreNames,...maaActions,...nativeActions,...fileTasks,Fight:"指定关卡作战",Depot:"识别仓库",OperBox:"识别干员",Capture:"截取游戏画面",SwitchTheme:"更换主页主题",StrongholdProtocol:"卫戍协议",CloseDown:"关闭游戏"};
const ps=path.join(process.env.SystemRoot||"C:/Windows","System32/WindowsPowerShell/v1.0/powershell.exe");
const stepSchema=z.object({action:z.enum(Object.keys(names)),stage:z.string().regex(/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)+$/).max(32).optional(),times:z.number().int().positive().max(999).optional(),value:z.string().trim().min(1).max(160).optional(),material:z.string().trim().min(1).max(64).optional(),quantity:z.number().int().positive().max(9999).optional(),copilotId:z.number().int().positive().max(999999999).optional(),optionsJson:z.string().max(12000).optional()}).strict();
export const planSchema=z.object({steps:z.array(stepSchema).min(1).max(12)});
const appOwned=new Set(["filename","copilot_list","list","enable","report_to_penguin","report_to_yituliu","penguin_id","yituliu_id"]);
function checkType(value,type){
  if(type.startsWith("array<")||type.endsWith("[]")){
    const inner=type.startsWith("array<")?type.slice(6,-1):type.slice(0,-2);
    return Array.isArray(value)&&value.every(item=>checkType(item,inner));
  }
  return type==="object"?value!==null&&typeof value==="object"&&!Array.isArray(value):typeof value===type;
}
function options(step){
  if(!step.optionsJson)return {};
  const result=JSON.parse(step.optionsJson);
  if(!result||typeof result!=="object"||Array.isArray(result)||!Object.hasOwn(fields,step.action))throw Error("这个任务不能使用这组参数。");
  for(const [key,value] of Object.entries(result)){
    if(appOwned.has(key)||!Object.hasOwn(fields[step.action],key)||!checkType(value,fields[step.action][key]))throw Error("不支持的参数或类型："+key);
    if(step.action==="Fight"&&["times","stage","stone","medicine","expiring_medicine","series"].includes(key))throw Error("作战关卡和次数请用专用字段，普通刷图默认不补理智。");
  }
  return result;
}
const progressGoal=z.object({
  name:z.string().trim().min(1),role:z.string().optional(),elite:z.number().int().min(1).max(2).optional(),
  skill_level:z.number().int().min(2).max(7).optional(),
  skill_mastery:z.array(z.number().int().min(0).max(3)).length(3).optional(),
}).strict().refine(p=>p.elite || p.skill_level || p.skill_mastery?.some(Boolean));

export const describeTaskTool=createTool({
  id:"describe_maa_task",description:"查 MAA 官方字段的含义、默认值、枚举与输入格式。Custom 同时返回可用小游戏和商店入口。可用 field 精确查某个参数。",
  inputSchema:z.object({task:z.enum(Object.keys(fields)),field:z.string().optional()}),
  execute:async({task,field})=>({
    task,fields:Object.fromEntries(Object.entries(fields[task]).filter(([k])=>!appOwned.has(k)&&(!field||k===field))
      .map(([k,type])=>[k,{type,guide:parameterGuide[task]?.[k]}])),
    entries:task==="Custom"?customEntries:undefined,
    plans:task==="OperProgress"?"每项提供 name；elite 为 1 或 2，skill_level 为 2 至 7，skill_mastery 为三个 0 至 3 的整数，0 跳过该技能。":undefined,
  }),
});
export function preparePlan(input){
  const {steps}=planSchema.parse(input);
  for(const s of steps){
    if(s.action==="InspectMaterial")s.value=canonicalMaterialName(s.value);
    const args=options(s);
    if(s.action==="OperProgress"&&(!args.plans?.length||!args.plans.every(p=>progressGoal.safeParse(p).success)))throw Error("请明确干员和目标精英等级、技能等级或专精等级。");
    if(s.action==="Recruit"&&(!Array.isArray(args.select)||!Array.isArray(args.confirm)))throw Error("请说明需要选择及确认的公招星级。");
    if(s.action==="Infrast"&&!args.facility?.length)throw Error("请说明要换班的设施。");
    if(s.action==="Custom"&&(!args.task_names?.length||!args.task_names.every(t=>typeof t==="string"&&(Object.hasOwn(customEntries,t)||/^(MiniGame|SS)@[A-Za-z0-9@\[\]一-龥_-]+$/.test(t)))))throw Error("自定义任务需要内置小游戏或活动商店的任务名。");
    if(s.action==="SingleStep"&&(args.type!=="copilot"||!["stage","start","action"].includes(args.subtype)))throw Error("单步操作需要关卡、开始或战斗动作。");
    if(s.action==="Fight"&&(!s.stage||!s.times))throw Error("请说明作战关卡和次数。");
    if(s.action==="FarmMaterial"){
      if(!s.stage||!s.material||!s.quantity)throw Error("请说明关卡、材料和本轮要刷到的数量。");
      materialId(s.material);
    }else if(s.material||s.quantity)throw Error("材料目标只能用于按掉落刷材料。");
    if((s.stage||s.times)&&!["Fight","FarmMaterial"].includes(s.action))throw Error("指定关卡和次数请使用 Fight。");
    if(s.copilotId&&s.action!=="Copilot")throw Error("copilotId 仅可用于自动抄作业 Copilot。");
    if(s.action==="DepotExport"&&!Object.hasOwn(exportFormats,s.value))throw Error("请选择仓库导出格式。");
    const needsValue=["InspectOperator","InspectMaterial","DepotExport","Settings-Stage1","Settings-ConnectAddress","SwitchTheme","StrongholdProtocol"].includes(s.action);
    if(needsValue!==Boolean(s.value))throw Error(needsValue?"请说明目标设置。":"该任务不接受额外设置。");
    if(s.action==="StrongholdProtocol"&&!["score","badge"].includes(s.value))throw Error("请选择刷分或刷角标。");
  }
  const summary=steps.map(s=>(s.action==="FarmMaterial"?s.stage.toUpperCase()+" 本轮刷到 "+itemNames[materialId(s.material)]+" × "+s.quantity+" 即停"+(s.times?"，最多 "+s.times+" 次":"")+"（不用药、不碎石）":s.action==="Fight"?s.stage.toUpperCase()+" × "+s.times+"（不用药、不碎石）":s.action==="Copilot"&&s.copilotId?"自动抄作业 #"+s.copilotId:names[s.action]+(s.value?" · "+s.value:"")+(Object.hasOwn(fileTasks,s.action)?"（执行时选本机文件）":""))+(s.action==="Custom"?" · "+options(s).task_names.map(k=>customEntries[k]||k).join("、")+(options(s).params?" "+JSON.stringify(options(s).params):""):s.optionsJson?" "+JSON.stringify(options(s)):"")).join(" → ");
  return {steps,summary};
}
export const planTool=createTool({id:"prepare_maa_tasks",description:"把玩家口语指令整理为有序任务。只生成待执行步骤。支持 "+Object.entries(names).map(([k,v])=>v+"="+k).join("、")+"。按材料目标刷图用 FarmMaterial，stage 为关卡，material 为游戏材料中文名，quantity 为本轮掉落数，times 可选。算公招标签用 RecruitCalc，从当前标签页读取；导出仓库用 DepotExport，value 取 csv、markdown、arkplanner、lolicon，表格默认 csv。Fight 必须有 stage、times；SwitchTheme 的 value 为主题名，StrongholdProtocol 为 score 或 badge。有具体限制时用对应核心任务和 optionsJson 编码，先查 describe_maa_task。没有限制的日常任务可以复用 MAA 配置。",inputSchema:planSchema,execute:async input=>preparePlan(input)});

function spokenCount(value){
  if (/^\d+$/.test(value)) return Number(value);
  const digits = "零一二三四五六七八九";
  const parts = value.replace("两","二").split("十");
  if (parts.length === 1) return digits.indexOf(parts[0]);
  if (parts.length !== 2 || parts.some(part => part.length > 1)) return 0;
  return (parts[0] ? digits.indexOf(parts[0]) : 1) * 10 + (parts[1] ? digits.indexOf(parts[1]) : 0);
}

export function localPlan(message){
  const text=message.trim().replace(/^(?:麻烦你帮我|麻烦帮我|请帮我|帮忙|替我|给我|帮我|麻烦|请)/,"").replace(/[吧呀。！!]+$/,"");
  const aliases={"领一下每日奖励":"LinkStart-Mission","领一下奖励":"LinkStart-Mission","把奖励领了":"LinkStart-Mission","给基建换个班":"LinkStart-Base","换个班":"LinkStart-Base","把仓库扫一下":"Depot","看看我的仓库":"Depot","看看游戏画面":"Capture","截个图":"Capture"};
  const steps=[];
  for(const part of text.split(/(?:[，,、 ]*(?:然后|接着|再))/)){
    const q=part.trim().replace(/^先/,"");
    const shops={"兑换绿票商店":"GreenTicket","用黄票换寻访凭证":"YellowTicket","兑换生息演算商店":"RA","兑换活动商店":"SS"};
    const shortcuts={"把能升的潜能都升了":"AutoRaisePotential","合成缺口材料":"MaterialSynthesis","刷傀影维多利亚皇冠":"CursedRelic"};
    const ending=/^(?:打|刷)(?:秘密前线|隐秘战线)(?:的)?结局([A-E])$/i.exec(q);
    const custom=Object.hasOwn(shops,q)?shops[q]+"@Store@Begin":Object.hasOwn(shortcuts,q)?"MiniGame@"+shortcuts[q]+"@Begin":ending?"MiniGame@SecretFront@Begin@Ending"+ending[1].toUpperCase():null;
    if(custom){steps.push({action:"Custom",optionsJson:JSON.stringify({task_names:[custom]})});continue;}
    const exp=/^(?:把仓库导出(?:成|为)?|导出仓库(?:为)?|仓库导出(?:成|为)?)(csv|表格|markdown|md|arkplanner|lolicon|明日方舟工具箱)?$/i.exec(q.replace(/\s/g,""));
    if(exp){
      const choice=(exp[1]||"csv").toLowerCase();
      steps.push({action:"DepotExport",value:({"表格":"csv",md:"markdown","明日方舟工具箱":"lolicon"})[choice]||choice});continue;
    }
    if(["只算公招标签","算算公招标签","看看这组公招标签","公招标签怎么选"].includes(q)){
      steps.push({action:"RecruitCalc"});continue;
    }
    const action=Object.hasOwn(aliases,q)?aliases[q]:Object.keys(names).find(k=>names[k]===q);
    const farm=/^(?:去|在|刷)?\s*([a-z\d]+(?:-[a-z\d]+)+)\s*刷(?:到|够|满)?\s*([\d一二两三四五六七八九十]+)\s*(?:个|块|份|颗)?([^，,。！？]+?)(?:就停|为止)?$/i.exec(q);
    if(farm){
      steps.push({action:"FarmMaterial",stage:farm[1],quantity:spokenCount(farm[2]),material:farm[3].trim()});continue;
    }
    const fight=/^(?:刷|打)\s*([a-z\d]+(?:-[a-z\d]+)+)\s*([\d一二两三四五六七八九十]+)\s*(?:次|把|遍|局)$/i.exec(q);
    const countFirst=/^(?:刷|打)\s*([\d一二两三四五六七八九十]+)\s*(?:次|把|遍|局)\s*([a-z\d]+(?:-[a-z\d]+)+)$/i.exec(q);
    if(fight)steps.push({action:"Fight",stage:fight[1],times:spokenCount(fight[2])});
    else if(countFirst)steps.push({action:"Fight",stage:countFirst[2],times:spokenCount(countFirst[1])});
    else if(action)steps.push({action});else return null;
  }
  return preparePlan({steps});
}
function coreParams(step){
  if(step.action==="Copilot"&&step.copilotId){
    const file=path.join(appDataDir(),"copilots",`maa-copilot-${step.copilotId}.json`);
    if(!existsSync(file))throw Error(`未找到已下载的作业 #${step.copilotId}，请先搜索并下载。`);
    return {filename:file,formation:true};
  }
  if(step.action==="FarmMaterial")return {stage:step.stage.toUpperCase(),drops:{[materialId(step.material)]:step.quantity},
    ...(step.times?{times:step.times}:{}),series:1,medicine:0,medicine_expire_days:0,stone:0};
  if(step.action==="RecruitCalc")return {select:[],confirm:[-1],times:1,set_time:false,refresh:false,expedite:false};
  if(step.action==="Fight")return {stage:step.stage.toUpperCase(),times:step.times,series:1,medicine:0,expiring_medicine:0,stone:0};
  if(step.action==="SwitchTheme")return {themes:[step.value]};
  if(step.action==="StrongholdProtocol")return {mode:step.value};
  return {};
}
async function chooseFile(video,multiple=false){
  const filter=video?"视频|*.mp4;*.mkv;*.avi":"MAA 作业|*.json";
  const command="Add-Type -AssemblyName System.Windows.Forms; $d=New-Object System.Windows.Forms.OpenFileDialog; $d.Filter=$env:MAA_PICK_FILTER; $d.Multiselect=($env:MAA_PICK_MULTIPLE -eq '1'); [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); if($d.ShowDialog() -eq 'OK'){[Console]::Write((ConvertTo-Json -Compress -InputObject @($d.FileNames)))}";
  const picked=(await run(ps,["-STA","-NoProfile","-Command",command],{windowsHide:true,env:{...process.env,MAA_PICK_FILTER:filter,MAA_PICK_MULTIPLE:multiple?"1":"0"}})).stdout;
  return picked?JSON.parse(picked):[];
}

export function fightReport(receipts){
  const stages=new Map();
  for(const receipt of receipts){
    const stage=receipt.stage||"未识别关卡";
    const group=stages.get(stage)||{count:0,drops:new Map()};
    group.count++;
    for(const drop of receipt.drops||[]){
      const name=drop.itemName||itemNames[drop.itemId]||drop.itemId;
      if(name&&Number.isInteger(drop.quantity)&&drop.quantity>0)
        group.drops.set(name,(group.drops.get(name)||0)+drop.quantity);
    }
    stages.set(stage,group);
  }
  if(!stages.size)return "博士，这次没收到作战结算，场数和掉落还不能确认。";
  return [...stages].map(([stage,{count,drops}])=>{
    const loot=[...drops].sort(([a],[b])=>Number(a==="龙门币")-Number(b==="龙门币"))
      .map(([name,n])=>name+" ×"+n).join("、");
    return "博士！"+stage+" 结算了 "+count+" 场啦！"+(loot?"这次拿到了 "+loot+"。":"这次结算没有识别到掉落物品。");
  }).join("\n");
}

// Model tools describe what to read. Only validated read actions may be
// scheduled without a separate confirmation. All materials share one scan.
export function prepareReadQueries(queries){
  const steps=[],subjects=new Set(),formats=new Set();
  let fresh=false,full=false;
  for(const q of queries){
    switch(q.action){
      case "InspectMaterial":
        for(const value of q.items?.length?q.items:[q.value]){
          const name=inventorySubject(value);
          if(!name)throw Error("没对上材料名，请使用游戏里显示的名字。");
          subjects.add(name);
        }
        break;
      case "DepotExport":
        if(!Object.hasOwn(exportFormats,q.value))throw Error("请选择仓库导出格式。");
        formats.add(q.value);full=true;
        break;
      case "Depot":full=true;break;
      case "InspectOperator":case "CountOperators":case "ReadSanity":case "OperBox":
        if(!steps.some(s=>s.action===q.action&&s.value===q.value))steps.push(q);
        break;
      default:throw Error("该操作需要先确认任务。");
    }
    fresh||=!!q.refresh;
  }
  const inventory=full||subjects.size?{subjects:[...subjects],formats:[...formats],full,fresh}:null;
  // Read sanity before leaving the home screen for the roster or depot.
  steps.sort((a,b)=>Number(b.action==="ReadSanity")-Number(a.action==="ReadSanity"));
  if(inventory&&steps.length)steps.push(full?{action:"Depot"}:{action:"InspectMaterial",value:inventory.subjects[0]});
  return {inventory,plan:steps.length?preparePlan({steps}):null};
}

export function createChatRunner(bridge,port,runWake=wakeMaa){
  const jobs=new Map();let running,waking=false;
  function state(j){return {rows:j.rows,id:j.id,status:j.status,text:j.text,summary:j.plan.summary,role:j.role,sanity:j.sanity,operators:j.status==="done"&&!j.countOnly?j.scans.OperBox?.data?.map(({id,name,elite,level})=>({id,name,elite,level})):undefined,inventory:j.status==="done"&&(j.inventoryQuery?.full||j.plan.steps.some(s=>["Depot","DepotExport"].includes(s.action)))?j.scans.Depot?.data:undefined,exports:Object.keys(j.exports||{}),exportFiles:j.status!=="running"&&Object.keys(j.exports).length?j.exports:undefined,scanKinds:Object.keys(j.scans),image:j.image?"/maa/chat-image/"+j.id:null,result:j.result?"/maa/chat-result/"+j.id:null};}
  async function core(j,step,sequence){
    let entry=await findMaaEntry();
    if(!entry)throw Error("没有找到已安装的 MAA。");
    if(entry.toLowerCase().endsWith(".lnk")){
      entry=(await run(ps,["-NoProfile","-Command","[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); (New-Object -ComObject WScript.Shell).CreateShortcut($env:MAA_LINK).TargetPath"],{windowsHide:true,env:{...process.env,MAA_LINK:entry}})).stdout.trim();
    }
    const coreType=({InspectOperator:"OperBox",InspectMaterial:"Depot",CountOperators:"OperBox",FarmMaterial:"Fight",RecruitCalc:"Recruit",DepotExport:"Depot"})[step.action]||step.action;
    const params={...coreParams(step),...options(step)};
    if((Object.hasOwn(fileTasks,step.action)&&!params.filename)||(step.action==="Infrast"&&params.mode===10000&&!j.riicDocument)){
      const files=await chooseFile(step.action==="VideoRecognition",["Copilot","ParadoxCopilot"].includes(step.action));
      if(!files.length)throw Error("已取消选择文件。");
      if(files.length===1)params.filename=files[0];
      else if(step.action==="Copilot")params.copilot_list=files.map(filename=>({filename}));
      else params.list=files;
    }
    const dir=await mkdtemp(path.join(tmpdir(),"closure-maa-"));j.dir=dir;
    const title=j.text;
    let lastLiveMtime=0;
    const ticker=setInterval(async()=>{
      if(j.dir!==dir)return;
      const note=await readFile(path.join(dir,"progress.txt"),"utf8").catch(()=>"");
      if(note&&j.dir===dir)j.text=title+" · "+note;
      const liveMeta=await stat(path.join(dir,"live.png")).catch(()=>null);
      const liveJson=await readFile(path.join(dir,"live.json"),"utf8").then(JSON.parse).catch(()=>null);
      if(liveMeta&&liveMeta.mtimeMs!==lastLiveMtime){
        lastLiveMtime=liveMeta.mtimeMs;
        const bytes=await readFile(path.join(dir,"live.png")).catch(()=>null);
        if(bytes)updateLiveFrame({bytes,source:"maacore-job",activeTask:step.action,actionText:liveJson?.actionText||j.text,rect:liveJson?.rect||null});
      }else if(liveJson){
        updateActionTelemetry({activeTask:step.action,actionText:liveJson.actionText||j.text,rect:liveJson.rect||null});
      }
    },750);
    try{
      if(j.riicDocument){
        params.filename=path.join(dir,"riic-schedule.json");
        await writeFile(params.filename,JSON.stringify(j.riicDocument),"utf8");
      }
      await writeFile(path.join(dir,"request.json"),JSON.stringify({type:coreType,params,sequence,recruitCalc:step.action==="RecruitCalc"}));
      if(j.cancelled)return;
      const py=await resolvePythonExecutable();
      if(!py)throw Object.assign(new Error("python missing"),{code:19});
      updateActionTelemetry({activeTask:step.action,actionText:j.text,rect:null});
      await run(py.command,[...py.prefixArgs,"-I",fileURLToPath(new URL("./maa-wakeup.py",import.meta.url)),path.dirname(entry),"auto","auto","",dir],{windowsHide:true,timeout:4*3600000,env:{...process.env,RIIC_BUTLER_DATA_DIR:appDataDir()}});
      if(step.action==="ReadSanity"){j.image=await readFile(path.join(dir,"screen.png"));const [value,max]=JSON.parse(await readFile(path.join(dir,"sanity.json"),"utf8"));const at=Date.now();j.sanity={current:value,max,at};if(j.role)try{recordSanity(j.role,value,max,at);}catch{}j.detail="博士！你现在的理智是 "+value+" / "+max+"。";updateLiveFrame({bytes:j.image,source:"maacore-job",activeTask:step.action,actionText:j.detail});}
      if(step.action==="Capture"){j.image=await readFile(path.join(dir,"screen.png"));updateLiveFrame({bytes:j.image,source:"maacore-job",activeTask:"Capture",actionText:"已截取游戏画面"});}
      if(step.action==="RecruitCalc"){
        const data=JSON.parse(await readFile(path.join(dir,"recruit.json"),"utf8"));
        j.result=Buffer.from(JSON.stringify(data));
        j.detail=data.length?data.slice(0,5).map(row=>row.level+"★ "+row.tags.join("＋")+"："+row.opers.join("、")).join("；"):"未识别到可用组合";
      }
      if(["Depot","OperBox"].includes(coreType)){
        j.result=await readFile(path.join(dir,"result.json"));
        j.scans[coreType]={...JSON.parse(j.result),role:j.role};
        if(step.action==="InspectOperator"){
          const op=j.scans.OperBox.data.find(o=>o.name===step.value);
          j.countOnly=true;
          j.detail=op?"博士！"+op.name+"是精英 "+op.elite+"，等级 "+op.level+"，潜能 "+op.potential+"。":"本次识别的干员里没找到「"+step.value+"」。";
        }else if(step.action==="InspectMaterial"){
          j.detail=inventoryCountReply(step.value,j.scans.Depot.data);
        }else if(step.action==="CountOperators"){j.countOnly=true;j.detail="博士！这次一共识别到 "+j.scans.OperBox.data.length+" 名干员。";}
        else if(coreType==="OperBox")j.detail="本次共识别 "+j.scans.OperBox.data.length+" 名干员："+j.scans.OperBox.data.map(op=>op.name).join("、");
        if(step.action==="DepotExport")j.exports[step.value]=depotExport(j.scans.Depot.data,step.value);
      }
    }catch(e){throw Error(({2:"MAA 的模拟器地址或 ADB 未配置。",4:"MAA 未连上模拟器。",5:"MaaCore 返回任务失败。",6:"PC 游戏窗口未打开，请先开始唤醒。",7:"无法绑定 PC 游戏窗口。",9:"Windows 未授予 PC 端后台操作权限。",11:"任务已停止。",16:"博士，没看清主页终端卡片上的理智。请回到游戏主页再查一次。",18:"游戏内导航未能确认已返回主页，请检查游戏窗口。",17:"本机缺少理智识别依赖 rapidocr_onnxruntime。",19:"未检测到可用的 Python 3（可安装 Python 或在 .env 设置 RIIC_PYTHON）。",12:"游戏菜单连续 8 次未切换，已停止点击。请检查当前游戏界面后重试。"}[e.code])||"MaaCore 执行失败，请检查游戏及连接配置。");}
    finally{
      if(coreType==="Fight"){
        const rows=await readFile(path.join(dir,"fight-results.json"),"utf8").then(JSON.parse).catch(()=>[]);
        j.fightReceipts.push(...rows);
      }
      clearInterval(ticker);j.dir=null;await rm(dir,{force:true,recursive:true});}
  }
  async function execute(j){
    try{
      for(let index=0;index<j.plan.steps.length;index++){
        const step=j.plan.steps[index];
        if(j.cancelled)break;
        j.text=(index+1)+"/"+j.plan.steps.length+" · "+names[step.action];
        if(Object.hasOwn(nativeActions,step.action)){
          if(j.plan.steps.length!==1)throw Error("MAA 单次运行没有完成回执，请将该项单独执行。");
          await nativeCommand("run",port,nativeActions[step.action]);
          j.status="dispatched";j.text="MAA 已收到单次运行指令，完成状态请看 MAA。";return;
        }else if(Object.hasOwn(maaActions,step.action)){
          if(!bridge.state().online){
            j.text+=" · 正在连接 MAA";const info=await connectMaa(port);
            for(let n=0;n<10&&!bridge.state().online&&!j.cancelled;n++)await delay(500);
            if(!bridge.state().online)throw Error(info.message+" 连接后请重新执行。");
          }
          if(j.cancelled)break;
          const {id}=bridge.enqueue({type:step.action,params:step.value||""});j.remote=id;
          let receipt;
          const deadline=Date.now()+4*3600000;
          while(!j.cancelled && Date.now()<deadline){
            receipt=bridge.state().jobs.find(job=>job.id===id);
            if(!receipt||["已失效","结果未知"].includes(receipt.status))throw Error("设备已切换或记录已过期，请核对游戏中的任务状态。");
            if(["SUCCESS","FAILED"].includes(receipt?.status))break;
            if(!bridge.state().online)throw Error("MAA 连接中断，任务结果未知。");
            await delay(500);
          }
          if(!j.cancelled&&receipt?.status!=="SUCCESS")throw Error("MAA 未回报成功。");
          if(step.action.startsWith("CaptureImage")&&bridge.state().imageId===id)j.image=bridge.image();
          if(step.action==="HeartBeat")j.detail=receipt?.note;
          j.remote=null;
        }else if(step.action==="SingleStep"){
          const sequence=[options(step)];
          while(j.plan.steps[index+1]?.action==="SingleStep")sequence.push(options(j.plan.steps[++index]));
          await core(j,step,sequence);
        }else {
          await core(j,step);
          if(j.plan.steps.length>1 && ["ReadSanity","CountOperators","InspectOperator","InspectMaterial","OperBox"].includes(step.action)){
            if(!j.inventoryQuery||step.action!=="InspectMaterial")j.readAnswers.push(j.detail);
            j.detail=null;
          }
        }
      }
      j.status=j.cancelled?"stopped":"done";j.text=j.cancelled?"后续步骤已取消。":j.plan.steps.length===1&&["ReadSanity","CountOperators","InspectOperator","InspectMaterial"].includes(j.plan.steps[0].action)?j.detail:"MAA 已回报完成："+j.plan.summary+(j.detail?" · "+j.detail:"");
      if(j.status==="done" && j.scans.Depot){
        // MaaCore reports the client but not the UID. Keep the scan in this
        // session until the player confirms the account in the receipt.
        if(j.inventoryQuery){
          const report=readInventory(j.inventoryQuery,j.scans.Depot);
          j.rows=report.rows;j.text=report.text;Object.assign(j.exports,report.exportFiles);
        }
      }
    }catch(e){j.status=j.cancelled?"stopped":"failed";j.text=j.cancelled?"停止请求已处理。":e.message;}
    finally{
      if(j.fightReceipts.length || (j.status==="done"&&j.plan.steps.some(s=>["Fight","FarmMaterial"].includes(s.action)))){
        const report=fightReport(j.fightReceipts);
        j.text=j.status==="done"&&j.plan.steps.every(s=>["Fight","FarmMaterial"].includes(s.action))?report:j.text+"\n"+report;
      }
      if(j.readAnswers.length)j.text+="\n"+j.readAnswers.join("\n");
      running=null;
      updateActionTelemetry({activeTask:"",actionText:j.status==="done"?j.text:"",rect:null});
      if(j.status==="done"&&j.plan.steps.some(s=>["Fight","FarmMaterial","Copilot","Depot","OperBox","Infrast","Recruit","Roguelike","Reclamation","OperProgress"].includes(s.action))){
        void recordEpisodeMemory(j.role,j.text,j.plan.steps.map(s=>s.action)).catch(()=>{});
      }
      try{recordAction(j.id,j.status);}
      catch{j.text+="\n本机执行记录未能保存，请核对游戏状态，避免重复执行。";}
    }
  }
  return {
    get waking(){return waking;},
    async wake(client,connection){
      if(waking)return "博士，唤醒正在进行中。";
      if(running)return "已有游戏任务在执行，请等它结束后再唤醒。";
      waking=true;
      try{return await runWake(client,connection);}
      finally{waking=false;}
    },
    propose(plan,role=null,inventoryQuery=null){
      const validated=preparePlan(plan);
      if(jobs.size>=32){
        const candidates=[...jobs.values()].filter(j=>j!==running);
        const old=candidates.find(j=>j.status!=="ready")??candidates[0];
        if(old)jobs.delete(old.id);
      }
      const j={id:randomUUID(),plan:validated,role,inventoryQuery,scans:{},exports:{},fightReceipts:[],readAnswers:[],status:"ready",text:"待执行"};jobs.set(j.id,j);return state(j);
    },
    runSchedule(document,options,role){
      if(running||waking)throw Error("已有游戏任务正在执行。");
      const job=this.propose({steps:[{action:"Infrast",optionsJson:JSON.stringify(options)}]},role);
      const entry=jobs.get(job.id);
      entry.riicDocument=document;
      entry.plan.summary="RIIC 基建换班 · 第 "+(options.plan_index+1)+" 班";
      return this.start(job.id);
    },
    start(id){
      const j=jobs.get(id);if(!j)throw Error("任务已过期，请重新描述。");
      if(j.status!=="ready")return state(j);
      if(waking)throw Error("正在唤醒游戏，请等唤醒结束后再执行游戏任务。");
      if(running)throw Error("已有任务在执行。");
      recordAction(j.id,"running");running=j;j.status="running";void execute(j);return state(j);
    },
    joinInventory(id,role,query){
      const job=jobs.get(id);
      if(!job?.inventoryQuery||job!==running||job.role!==role||job.cancelled)return null;
      job.inventoryQuery=mergeInventoryRequest(job.inventoryQuery,query);
      return state(job);
    },
    inspect(id){
      const j=jobs.get(id);if(j)return state(j);
      const old=oldAction(id);if(!old)return null;
      return {id,status:old.status==="running"?"unknown":old.status,text:old.status==="running"?"上次服务中断，结果未知，请核对游戏。":"历史执行状态："+old.status};
    },
    scans(id){const j=jobs.get(id);return j?.status==="done"?Object.values(j.scans):[];},
    exportFile(id,format){return jobs.get(id)?.exports?.[format];},
    artifact(id,key){return jobs.get(id)?.[key];},
    async stop(id){const j=jobs.get(id);if(!j)throw Error("任务已过期。");if(j.status==="ready"){j.status="stopped";j.text="已取消。";}else if(j===running){
      if(j.remote){bridge.cancel(j.remote);}
      j.cancelled=true;if(j.dir)await writeFile(path.join(j.dir,"stop"),"").catch(()=>{});
    }return state(j);},
    async stopActive(){
      const stoppedWake = await stopWake(true);
      const stoppedJob = running ? await this.stop(running.id) : null;
      return stoppedJob || (waking || stoppedWake ? { status: "stopped", text: "正在停止唤醒。" } : null);
    }
  };
}
