import {Agent} from "@mastra/core/agent";
import {cleanDisplayText} from "./model-reply.mjs";
import {createTool} from "@mastra/core/tools";
import {z} from "zod";
import catalog from "./data/endfield-catalog.json" with {type:"json"};

const entries=[...catalog.operators,...catalog.weapons];
const rooms=[...new Set(catalog.operators.flatMap(op=>op.skills.map(s=>s.room)))];
function lookup(query){
  const q=query.normalize("NFKC").toLowerCase();
  const exact=entries.filter(r=>q.includes(r.name.toLowerCase())||r.id.toLowerCase()===q);
  const requested=rooms.filter(room=>q.includes(room.split("(")[0]));
  if(requested.length){
    return (exact.length?exact:catalog.operators).flatMap(entry=>{
      const skills=entry.skills?.filter(s=>requested.includes(s.room))??[];
      return skills.length||exact.length?[{...entry,skills}]:[];
    });
  }
  if(exact.length)return exact;
  return catalog.operators.filter(r=>r.skills.some(s=>q.includes(s.name.toLowerCase())));
}
const lookupTool=createTool({id:"lookup_endfield",description:"按干员、武器、设施名称查询 RIIC 终末地图鉴及基建技能。",inputSchema:z.object({query:z.string().min(1).max(300)}),execute:async({query})=>({source:"RIIC · packages/endfield-data/catalog.json",entries:lookup(query)})});
export async function endfieldChat(message,history,model,abortSignal){
  if(model){
    const agent=new Agent({id:"dijiang-local",name:"帝江号助手",model,instructions:"你是终末地帝江号助手。用中文简短回答。查询干员、武器或舰船设施时调用 lookup_endfield，并引用资料名称。只使用本游戏的工具。没有数据时指出缺项。",tools:{lookup_endfield:lookupTool}});
    const r=await agent.generate([...history,{role:"user",content:message}],{maxSteps:3,abortSignal});
    abortSignal?.throwIfAborted();
    return {text:cleanDisplayText(r.text||"未取得回复。"),source:"模型",tools:[...new Set((r.steps||[]).flatMap(s=>(s.toolCalls||[]).map(t=>t.payload?.toolName||t.toolName)).filter(Boolean))]};
  }
  const found=lookup(message);
  const rows=found.map(v=>{
    const title=v.name+" · "+v.rarity+" 星"+(v.profession?" · "+v.profession:"");
    const skills=(v.skills||[]).map(s=>s.name+"（"+s.room+"）："+s.description);
    if(v.profession&&!skills.length)skills.push("图鉴中没有对应的设施技能。");
    return [title,...skills].join("\n");
  });
  return {text:rows.join("\n\n")||"可以告诉我干员、武器或设施名，例如「黎风在总控中枢有什么技能？」",source:"RIIC 本地图鉴"};
}
