import { asksGameStatus, inspectGame } from "./game-status.mjs";
import { roles,roleById,addRole,eraseRole,listGoals,addGoal,removeGoal,saveScans,snapshot,localFacts,reserveInput } from "./player-store.mjs";
import { modelHistory } from "./chat-context.mjs";
import { gachaAction,gachaReply,discardGachaPreview } from "./gacha-service.mjs";
import { modelErrorText } from "./model-reply.mjs";
import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { endfieldChat } from "./endfield-agent.mjs";
import { accountAction } from "./riic-account.mjs";
import { createChatRunner, prepareReadQueries, localPlan } from "./maa-chat.mjs";
import {searchKnowledge} from "./knowledge.mjs";
import {parseInventoryRequest,inventorySubject,readInventory} from "./inventory.mjs";
import { connectMaa, connectionNote, nativeCommand, nativeActions, maaConnected } from "./maa-connection.mjs";
import { createMaaBridge, maaActions } from "./maa-bridge.mjs";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { chatWithModel, makeAssistant } from "./assistant.mjs";

import { manualGameEntry } from "./desktop-game.mjs";
import { manualMaaEntry } from "./desktop-maa.mjs";
import { clearModelSettings, publicModelSettings, readModelSettings, saveModelSettings } from "./model-settings.mjs";
import skills from "./data/building-skill-catalog.json" with {type:"json"};
import operators from "./data/operator-catalog.json" with {type:"json"};
import path from "node:path";

let port = Number(process.env.RIIC_BUTLER_PORT || 5218);
let origin,chatRunner;
import aliasCatalog from "./data/operator-aliases.json" with {type:"json"};
const operatorAliases = new Map(aliasCatalog.entries.flatMap(({aliases,names}) =>
  aliases.map(alias => [alias.toLowerCase(), names])));
const aliasPattern = new RegExp([...operatorAliases.keys()].sort((a,b) => b.length-a.length).join("|"), "giu");
const maaBridge=createMaaBridge();
function proposal(plan,role){
  const job=chatRunner.propose(plan,role);
  return {source:"MAA 任务",text:"已准备："+job.summary+"。回复「开始」或「执行」运行，回复「取消」放弃。",job};
}
const allActions={...maaActions,...nativeActions};
let nativeBusy=false;
const assistant = makeAssistant();
const files = new Map([
  ...["gacha-ui.mjs","gacha-analysis.mjs","gacha.css"].map(name=>["/"+name,[name.endsWith(".css")?"text/css":"text/javascript",new URL("./"+name,import.meta.url)]]),
  ["/chat-context.mjs",["text/javascript; charset=utf-8",new URL("./chat-context.mjs",import.meta.url)]],
  ...["catalog-ui.js","catalog.css","data/item-names.json","data/material-aliases.json","data/operator-aliases.json"].map(file=>["/"+file,[file.endsWith(".js")?"text/javascript":file.endsWith(".css")?"text/css":"application/json",new URL("./"+file,import.meta.url)]]),
  ["/workspace-ui.mjs",["text/javascript; charset=utf-8",new URL("./workspace-ui.mjs",import.meta.url)]],
  ["/", ["text/html; charset=utf-8", new URL("./desk.html", import.meta.url)]],
  ["/closure.webp", ["image/webp", new URL("./public/closure.webp", import.meta.url)]],
]);
const portraits=new Map(operators.map(op=>[op.id,new URL("./public/operator-portraits/"+path.basename(new URL(op.portrait,"http://local").pathname),import.meta.url)]));
// Static, bundled data only. Account, chat and scan responses are never cached.
const catalog = Buffer.from(JSON.stringify({operators,skills}));
const compressedCatalog = gzipSync(catalog);
const catalogTag = 'W/"'+createHash("sha256").update(catalog).digest("base64url")+'"';
const server = createServer(async (req,res) => {
  const send = (status,type,data,cache="no-store") => {
    if(res.destroyed)return;
    res.writeHead(status,{"Content-Type":type,"Cache-Control":cache,"X-Frame-Options":"DENY","X-Content-Type-Options":"nosniff"});
    res.end(data);
  };
  const fail=(status,text,source="请求失败")=>send(status,"application/json",JSON.stringify({text,error:text,source}));
  try {
    if (req.headers.host !== "127.0.0.1:"+port) return send(403,"text/plain","Forbidden");
    if(req.method==="GET" && req.url.startsWith("/account/callback?")){
      const args=Object.fromEntries(new URL(req.url,origin).searchParams);
      try{await accountAction("callback",args,port);res.writeHead(303,{Location:"/#account","Cache-Control":"no-store","Referrer-Policy":"no-referrer"});res.end();}
      catch(e){send(400,"text/plain; charset=utf-8",e.message);}
      return;
    }
    if (req.method === "GET" && files.has(req.url)) {
      const [type,file] = files.get(req.url);
      return send(200,type,await readFile(file));
    }
    if(req.method==="GET"&&req.url==="/skill-catalog"){
      res.setHeader("ETag",catalogTag);
      res.setHeader("Vary","Accept-Encoding");
      if(req.headers["if-none-match"]===catalogTag)return send(304,"application/json",undefined,"private, no-cache");
      const gzip=req.headers["accept-encoding"]?.split(",").some(v=>v.trim()==="gzip");
      if(gzip)res.setHeader("Content-Encoding","gzip");
      return send(200,"application/json",gzip?compressedCatalog:catalog,"private, no-cache");
    }
    const icon=/^\/item-icons\/([a-z0-9_-]+)\.webp$/i.exec(req.url);
    if(req.method==="GET"&&(icon||req.url.startsWith("/operator-portrait/"))){
      const id=req.url.slice("/operator-portrait/".length);
      const file=icon?new URL("./public/item-icons/"+icon[1]+".webp",import.meta.url):
        portraits.get(id)||(/^char_\d+_amiya\d*$/.test(id)?portraits.get("char_002_amiya"):undefined);
      const bytes=file&&await readFile(file).catch(()=>null);
      return bytes?send(200,"image/webp",bytes,"private, max-age=86400"):send(404,"text/plain","Not found");
    }
    if (req.method === "GET" && req.url === "/model-settings") return send(200,"application/json",JSON.stringify(await publicModelSettings()));
    const download=/^\/maa\/chat-export\/([a-f0-9-]{36})\/(csv|markdown|arkplanner|lolicon)$/.exec(req.url);
    if(req.method==="GET"&&download){
      const file=chatRunner.exportFile(download[1],download[2]);
      if(file===undefined)return send(404,"text/plain","导出已过期");
      const ext=({csv:"csv",markdown:"md"})[download[2]]||"json";
      res.setHeader("Content-Disposition",'attachment; filename="Arknights_Depot_'+download[2]+'.'+ext+'"');
      return send(200,"application/octet-stream",file);
    }
    const artifact=/^\/maa\/chat-(image|result)\/([a-f0-9-]{36})$/.exec(req.url);
    if(req.method==="GET"&&artifact){
      const bytes=chatRunner.artifact(artifact[2],artifact[1]);
      return bytes?send(200,artifact[1]==="image"?"image/png":"application/json",bytes):send(404,"text/plain","结果已过期");
    }
    const jobPath=/^\/maa\/chat-status\/([a-f0-9-]{36})$/.exec(req.url);
    if(req.method==="GET"&&jobPath){
      const job=chatRunner.inspect(jobPath[1]);return send(job?200:404,"application/json",JSON.stringify(job||{}));
    }
    if(req.method==="GET" && req.url==="/maa/state")return send(200,"application/json",JSON.stringify({...maaBridge.state(),connectionNote:connectionNote(),actions:allActions}));
    if(req.method==="GET" && req.url.startsWith("/maa/screenshot?")){
      const image=maaBridge.image();return image?send(200,"image/png",image):send(404,"text/plain","暂无截图");
    }
    if(req.method==="POST" && ["/maa/poll","/maa/report","/maa/queue","/maa/connect"].includes(req.url)){
      const browserOrigin=req.headers.origin;
      if((["/maa/queue","/maa/connect"].includes(req.url)||browserOrigin)&&browserOrigin!==origin)return send(403,"text/plain","Forbidden");
      if(req.headers["content-type"]?.split(";")[0]!=="application/json")return send(415,"text/plain","Expected JSON");
      const parts=[];let size=0;const limit=req.url==="/maa/report"?32*1024*1024:8192;
      for await(const part of req){size+=part.length;if(size>limit)return send(413,"text/plain","Too large");parts.push(part);}
      try{
        const data=JSON.parse(Buffer.concat(parts));
        if(req.url==="/maa/connect")return send(200,"application/json",JSON.stringify(maaBridge.state().online?{message:"MAA 已连接。"}:await connectMaa(port)));
        if(req.url==="/maa/queue" && chatRunner.waking && !["HeartBeat","StopTask"].includes(data.type))
          throw Error("正在唤醒游戏，请等唤醒结束后再执行游戏任务。");
        if(req.url==="/maa/queue" && Object.hasOwn(nativeActions,data.type)){
          if(nativeBusy)throw Error("正在操作 MAA，请稍候。");
          nativeBusy=true;
          try{await nativeCommand("run",port,nativeActions[data.type]);}
          catch{throw Error("未能调用 MAA 的单次运行。请确认 MAA 空闲、任务名称匹配，并使用相同权限运行可露希尔。");}
          finally{nativeBusy=false;}
          return send(200,"application/json",JSON.stringify({message:"已调用 MAA 单次运行："+nativeActions[data.type]+"，进度见 MAA。"}));
        }
        const result=req.url==="/maa/poll"?maaBridge.poll(data):req.url==="/maa/report"?maaBridge.report(data):maaBridge.enqueue(data);
        if(req.url==="/maa/poll"&&maaBridge.state().online)maaConnected();
        return send(200,"application/json",JSON.stringify(result??{}));
      }catch(error){return send(400,"application/json",JSON.stringify({error:error.message}));}
    }
    if(!["POST","DELETE"].includes(req.method) || !["/chat", "/game-entry/official", "/game-entry/emulator", "/maa-entry", "/model-settings","/account","/player","/gacha"].includes(req.url)) return send(404,"text/plain","Not found");
    if(req.method==="DELETE"&&req.url!=="/model-settings")return fail(405,"请求方法不支持。");
    if(req.headers.origin !== origin || req.headers["content-type"]?.split(";")[0] !== "application/json") return fail(403,"请从本机助手页面操作。");
    if (req.url.startsWith("/game-entry/")) {
      const kind=req.url.endsWith("/emulator")?"emulator":"official";
      const entry = await manualGameEntry(kind);
      return send(200,"application/json", JSON.stringify({entry,kind}));
    }
    if(req.url==="/maa-entry"){const entry=await manualMaaEntry();return send(200,"application/json",JSON.stringify({entry}));}
    const chunks=[]; let size=0;
    const limit=req.url==="/gacha"?16*1024*1024+1024:req.url==="/chat"?160*1024:32768;
    for await(const chunk of req){size+=chunk.length;if(size>limit)return fail(413,req.url==="/gacha"?"请使用 16 MB 以内的文件。":"请求过长，请缩短内容或新建会话。");chunks.push(chunk);}
    let data;
    try {data=JSON.parse(Buffer.concat(chunks));} catch { return fail(400,"请求格式错误。"); }
    if(!data||typeof data!=="object"||Array.isArray(data))return fail(400,"请求格式错误。");
    if(req.url==="/gacha"){
      try{
        const value=await gachaAction(data);
        return send(200,"application/json",JSON.stringify({value}));
      }catch(error){
        return fail(400,error.code?.startsWith("ERR_SQLITE")?"本机抽卡数据库暂时无法访问，请重试。":error.message,"抽卡分析");
      }
    }
    if(req.url==="/player"&&req.method==="POST"){
      try{
        let value;
        switch(data.action){
          case "roles":value=roles();break;
          case "addRole":value=addRole(data.game,data.server,data.uid);break;
          case "eraseRole":eraseRole(data.role);discardGachaPreview(data.role);break;
          case "goals":value=listGoals(data.role);break;
          case "addGoal":addGoal(data.role,data.title,data.reserves??reserveInput(data.item,data.count));break;
          case "removeGoal":removeGoal(data.role,data.id);break;
          case "saveScan":{
            const scans=chatRunner.scans(data.job);if(!scans.length)throw Error("没有可归档的完整识别结果。");
            const role=roleById(data.role);
            if(!role || scans.some(scan=>scan.role!==role.id||role.server!==scan.client))throw Error("识别客户端与所选角色不匹配，请检查区服和角色。");
            saveScans(role.id,scans);break;
          }
          case "summary":{
            if(!roleById(data.role))throw Error("请选择角色。");
            value=Object.fromEntries(["OperBox","Depot"].map(k=>{const s=snapshot(data.role,k);return [k,s?{observed:s.observed,count:Object.keys(s.data).length}:null];}));break;
          }
          default:throw Error("未知档案操作。");
        }
        return send(200,"application/json",JSON.stringify({value:value??true}));
      }catch(e){return send(400,"application/json",JSON.stringify({error:e.message}));}
    }
    if(req.url==="/account" && req.method==="POST"){
      if(!["login","profile","wallet","order","logout"].includes(data.action))return send(400,"application/json","{}");
      try{return send(200,"application/json",JSON.stringify(await accountAction(data.action,data,port)));}
      catch(e){return send(400,"application/json",JSON.stringify({error:e.message}));}
    }
    if (req.url === "/model-settings") {
      if (req.method === "DELETE") { await clearModelSettings(); return send(200,"application/json",JSON.stringify({configured:false})); }
      try {
        const saved = await saveModelSettings(data);
        return send(200,"application/json",JSON.stringify(saved));
      } catch(e) {
        return fail(400,/^(请填写|更换服务商|模型地址|模型密钥)/.test(e.message)?e.message:"保存失败，请检查密钥和本机配置。");
      }
    }
    if(typeof data.message !== "string" || !data.message.trim() || data.message.length>500) return fail(400,"请输入 1 至 500 个字符。");
    if(data.game!=null&&!["arknights","endfield"].includes(data.game))return fail(400,"未知游戏。");
    data.message=data.message.trim();
    if(data.game!=="endfield"){
      if(/小黑盒|抽卡|寻访|六星|6星|出货率|抽了|抽到|heybox|xiaoheihe/i.test(data.message)){
        const profile=roleById(data.role);
        const reply=gachaReply(data.message,profile?.game==="arknights"?profile.id:null);
        if(reply)return send(200,"application/json",JSON.stringify(reply));
      }
      const query=/^(?:查|搜|搜索|查询)(?:本机|本地)?知识库[：:\s]*(.*)$/u.exec(data.message.trim());
      const protocolQuestion=data.mode!=="model"&&/MAA/i.test(data.message)&&/排班协议|空数组|缺少字段/.test(data.message);
      if(query||protocolQuestion){
        const term=(query?.[1]??data.message).trim();
        if(!term)return send(200,"application/json",JSON.stringify({source:"本机知识库",text:"博士，想查什么？",action:"search_kb"}));
        let results;
        try{results=await searchKnowledge(term,{limit:4});}
        catch(error){
          if(error.code!=="ENOENT")throw error;
          return send(200,"application/json",JSON.stringify({source:"本机知识库",text:"本机没有找到知识库 docs 目录，请检查知识库位置。"}));
        }
        const text=results.length?"博士，找到了「"+results[0].title+"」的「"+results[0].section+"」。展开下方来源可以看原文。":"博士，知识库里没找到匹配段落。";
        return send(200,"application/json",JSON.stringify({source:"本机知识库",text,tools:["search_knowledge"],sources:results}));
      }
    }
    if (data.game !== "endfield") {
      const question = data.message.trim().replace(/[？?！!。\s]+$/u, "");
      const subject = question.replace(/^(?:请问|想问一下)\s*/u,"").replace(/^(?:谁是|哪个干员是)/u,"")
        .replace(/(?:指的是谁|是谁|是哪个干员|是哪个角色|是哪些干员|指谁)(?:呀|呢|啊)?$/u,"").trim();
      const names = operatorAliases.get(subject.toLowerCase());
      if (names) {
        const cards = operators.filter(op => names.includes(op.name)).map(({id,name}) => ({id,name}));
        return send(200,"application/json",JSON.stringify({source:"外号图鉴",
          text:`博士，「${subject}」指的是${names.join("、")}。`,operators:cards}));
      }
      if (/干员|技能|基建|精[一二12]|练度|专精|天赋|模组|职业|怎么练|值得练|怎么用|强度|阵容/u.test(question)) {
        data.message = data.message.replace(aliasPattern,(alias,offset,input) => {
          if (/^\d+$/.test(alias) && (/[\d.-]/.test(input[offset-1] || "") || /[\d.次个级点%-]/.test(input[offset+alias.length] || ""))) return alias;
          return operatorAliases.get(alias.toLowerCase()).join("、");
        });
      }
    }
    if(data.game!=="endfield" && /基建技能/.test(data.message) && !operators.some(op=>data.message.includes(op.name)) && /^(?:请|帮我|我想|想|查询|查看|看看|查|看|一下|干员|的|基建技能|[？?！!。\s])+$/.test(data.message))
      return send(200,"application/json",JSON.stringify({source:"基建图鉴",text:"博士，想看谁的基建技能？可以按设施和技能效果筛选。",action:"choose_skill"}));
    const game=data.game==="endfield"?"endfield":"arknights";
    const role=roleById(data.role);const roleId=role?.game===game?role.id:null;
    if(data.role&&!roleId)return fail(409,"当前角色已删除或游戏不匹配，请重新选择角色。","角色档案");
    const prior=data.inventoryContext?.role===roleId ? data.inventoryContext : {};
    const recent=Array.isArray(prior.recent)?prior.recent.map(inventorySubject).filter(Boolean).slice(-12):[];
    function answerInventory(query){
      const {subjects,full}=query;
      const inventoryContext={role:roleId,recent:[...recent.filter(s=>!subjects.includes(s)),...new Set(subjects)].slice(-12),last:subjects,full};
      let scan=roleId?snapshot(roleId,"Depot"):null;
      let observed=scan?.observed??0;
      const candidates=[...new Set([prior.pendingJob,prior.scanJob,data.chatJob].filter(id=>typeof id==="string"))];
      for(const id of candidates){
        const previous=chatRunner.scans(id).find(s=>s.kind==="Depot"&&s.role===roleId);
        if(previous && (!roleId||previous.client===role.server) && previous.at>=observed){scan=previous;observed=previous.at;inventoryContext.scanJob=id;}
      }
      for(const id of candidates){
        const job=chatRunner.joinInventory(id,roleId,query);
        if(job)return {source:"本机仓库查询",text:"博士，正在清点仓库，这次扫描会一起回答。",job,inventoryContext:{...inventoryContext,pendingJob:id}};
      }
      if(scan&&!query.fresh)return {source:"仓库快照",...readInventory(query,scan),inventoryContext};
      const step=subjects.length?{action:"InspectMaterial",value:subjects[0]}:{action:"Depot"};
      const job=chatRunner.start(chatRunner.propose({steps:[step]},roleId,query).id);
      inventoryContext.pendingJob=job.id;
      return {source:"本机仓库查询",text:subjects.length?"博士，我去仓库查一下"+subjects.join("、")+"。":"博士，我去清点一下仓库。",job,inventoryContext};
    }
    if(game==="arknights"){
      const query=parseInventoryRequest(data.message,prior);
      if(query)return send(200,"application/json",JSON.stringify(answerInventory(query)));
    }
    const rosterQuery=data.message.replace(/[\s，,。！？!?]/g,"");
    // Consume polite prefixes once. Repeated or overlapping words like
    // “我的” and “查一下” must not cause backtracking over the whole message.
    const sanity=rosterQuery.replace(/^(?:请|帮我|麻烦|查询|查查|查一下|查|看看|看下|查看|我|现在|当前|还有|剩余|多少|的|下|一下|点|剩多少|剩下|还剩|有多少|游戏里|呀|啊|呢|吗)*/,"");
    if(data.mode!=="model" && game==="arknights" && /^理智(?:还有|还剩|剩下|是多少|多少|剩多少|了|点|呢|啊|呀|吗)*$/.test(sanity)){
      const existing=data.chatJob && chatRunner.inspect(data.chatJob);
      const job=existing?.status==="running" && existing.role===roleId && existing.summary==="查询当前理智"?existing:
        chatRunner.start(chatRunner.propose({steps:[{action:"ReadSanity"}]},roleId).id);
      return send(200,"application/json",JSON.stringify({source:"本机理智查询",text:"博士，我去看看游戏里现在有多少理智。",job}));
    }
    const countQuery=/^(?:请帮我|帮我|请)?(?:查询|查一下|查查|查|看看|看下|看一下|统计一下|统计|数一下|数数)?(?:一下)?(?:我|账号|帐号|当前|现在|目前|总共|一共|已拥有|拥有|已招募|的)*(?:有?多少(?:个|名|位)?干员|干员(?:的)?(?:总数|数量|人数)(?:是多少|多少)?|干员有多少)(?:了|啊|呀|呢|吗)?$/.test(rosterQuery);
    const listQuery=/^(?:请|帮我|请帮我)?(?:看看|查查|识别一下|扫描一下)(?:我(?:现在)?有哪些干员|我的干员(?:列表)?)$/.test(rosterQuery);
    if(data.mode!=="model" && game==="arknights" && (countQuery||listQuery)){
      const action=countQuery?"CountOperators":"OperBox";
      const summary=countQuery?"统计当前干员数量":"识别干员";
      const existing=data.chatJob && chatRunner.inspect(data.chatJob);
      const job=existing?.status==="running" && existing.role===roleId && existing.summary===summary ? existing :
        chatRunner.start(chatRunner.propose({steps:[{action}]},roleId).id);
      return send(200,"application/json",JSON.stringify({source:"本机干员识别",text:countQuery?"博士，我去数数你现在有多少名干员。":"正在读取当前游戏账号的干员列表。",job}));
    }
    if(roleId && (game==="endfield" || data.mode!=="model")){const answer=localFacts(roleId,data.message);if(answer)return send(200,"application/json",JSON.stringify({source:"本机角色档案",text:answer}));}
    async function askModel(){
      const disconnect=new AbortController();
      const signal=AbortSignal.any([disconnect.signal,AbortSignal.timeout(120_000)]);
      const cancel=()=>disconnect.abort();
      res.once("close",cancel);
      try{
        const saved=await readModelSettings();
        if(!saved){fail(400,"请先保存模型和 API Key。","模型设置");return;}
        if(res.destroyed)return;
        signal.throwIfAborted();
        const history=modelHistory(data.history);
        const model={id:saved.model,apiKey:saved.apiKey,...(saved.baseURL?{url:saved.baseURL}:{}),api:"chat"};
        if(game==="endfield")return await endfieldChat(data.message,history,model,signal);
        if(recent.length)history.push({role:"assistant",content:"最近查询的仓库材料："+recent.join("、")});
        return await chatWithModel({model,messages:[...history,{role:"user",content:data.message}],roleId,abortSignal:signal});
      }catch(error){
        if(!res.destroyed)fail(signal.aborted?504:502,modelErrorText(signal.reason??error),"模型调用失败");
      }finally{res.off("close",cancel);}
    }
    if(game==="endfield"){
      const reply=data.mode==="model"?await askModel():await endfieldChat(data.message,[],null);
      if(reply)send(200,"application/json",JSON.stringify(reply));
      return;
    }
    if(asksGameStatus(data.message)){
      const result=await inspectGame();
      return send(200,"application/json",JSON.stringify({source:"本机运行状态",text:result.text,tools:["inspect_game_status"],toolResults:[{tool:"inspect_game_status",result}]}));
    }
    if (/^(?:请|帮我|请帮我)?(?:MAA\s*)?开始唤醒[！!。]?$/i.test(data.message.trim())) {
      const {client,connection}=data.wake ?? {};
      if (!["Official","Bilibili","txwy","YoStarEN","YoStarJP","YoStarKR"].includes(client) || !["PC","MuMuEmulator12"].includes(connection)) return send(200,"application/json",JSON.stringify({text:"请先选择客户端类型，再选择连接配置。",source:"唤醒设置",action:"choose_wake"}));
      const bridge=maaBridge.state();
      if(nativeBusy||(bridge.online&&bridge.jobs.some(job=>["等待领取","已下发","已请求停止"].includes(job.status)&&job.type!=="HeartBeat")))
        return fail(409,"MAA 还有任务未结束，请稍后再唤醒。","MAA · StartUp");
      return send(200,"application/json",JSON.stringify({text:await chatRunner.wake(client,connection),source:"MAA · StartUp"}));
    }
    const cmd=data.message.trim().replace(/[！!。]+$/,"").trim();
    if(/^(开始|开始吧|开始执行|开始执行吧|执行|执行吧|确认执行|确认|可以|取消|停止|进度|现在怎么样了)$/.test(cmd) && (data.chatJob || /^(开始|开始吧|开始执行|执行|确认执行)$/.test(cmd))){
      const current=data.chatJob&&chatRunner.inspect(data.chatJob);
      if(!current)return send(200,"application/json",JSON.stringify({source:"MAA 任务",job:null,text:"当前没有可继续的任务。请再说一次要做什么，例如「把仓库导出成表格」。"}));
      if(current.status==="ready"&&current.role!==roleId)
        return fail(409,"角色已变更，请为当前角色重新准备任务。","MAA 任务");
      if(!["取消","停止","进度","现在怎么样了"].includes(cmd) && current.status!=="ready")return send(200,"application/json",JSON.stringify({source:"MAA 任务",text:"当前没有等待确认的新任务。"}));
      const job=["取消","停止"].includes(cmd)?await chatRunner.stop(data.chatJob):["进度","现在怎么样了"].includes(cmd)?chatRunner.inspect(data.chatJob):chatRunner.start(data.chatJob);
      return send(200,"application/json",JSON.stringify({source:"MAA 任务",text:job?.text||"任务已过期。",job}));
    }
    if(["MAA 工作台","MAA工作台"].includes(data.message.trim()))return send(200,"application/json",JSON.stringify({source:"MAA 工作台",text:"已打开工作台。",action:"maa_workbench"}));
    const known=data.mode!=="model" && localPlan(data.message.replace(/^MAA\s*/i,""));
    if(known)return send(200,"application/json",JSON.stringify(proposal(known,roleId)));
    if (data.mode === "model") {
      const reply=await askModel();
      if(!reply||res.destroyed)return;
      if(reply.queries){
        const {plan,inventory}=prepareReadQueries(reply.queries);
        if(!plan&&inventory)return send(200,"application/json",JSON.stringify(answerInventory(inventory)));
        if(!plan)return fail(400,"没有可执行的查询。");
        const existing=data.chatJob&&chatRunner.inspect(data.chatJob);
        const job=existing?.status==="running"&&existing.role===roleId&&existing.summary===plan.summary?
          (inventory?chatRunner.joinInventory(existing.id,roleId,inventory):existing):chatRunner.start(chatRunner.propose(plan,roleId,inventory).id);
        if(!job)return fail(409,"已有任务在执行，请稍后再查。");
        return send(200,"application/json",JSON.stringify({...reply,source:"本机游戏查询",text:"博士，正在"+plan.summary+"。",job}));
      }
      return send(200,"application/json",JSON.stringify(reply.plan?{...reply,...proposal(reply.plan,roleId)}:reply));
    }
    const run = await assistant.createRun();
    const result = await run.start({inputData:{message:data.message}});
    if(result.status!=="success") throw Error("tool failed");
    send(200,"application/json",JSON.stringify(result.result));
  } catch(error) { send(500,"application/json",JSON.stringify({text:error?.message||"工具执行失败。请确认本机入口配置正确。",source:"执行失败"})); }
});
server.listen(port,"127.0.0.1",()=>{
  port=server.address().port;
  origin="http://127.0.0.1:"+port;
  chatRunner=createChatRunner(maaBridge,port);
  console.log(origin);
});
