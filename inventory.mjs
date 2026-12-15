import aliases from "./data/material-aliases.json" with {type:"json"};
import itemNames from "./data/item-names.json" with {type:"json"};

export const exportFormats={csv:"CSV",markdown:"Markdown",arkplanner:"ArkPlanner",lolicon:"明日方舟工具箱"};
function scanTime(scan){return new Date(scan.at??scan.observed).toLocaleString("zh-CN",{hour12:false});}
const idsByName=new Map();
for(const [id,name] of Object.entries(itemNames)){
  if(!idsByName.has(name))idsByName.set(name,[]);
  idsByName.get(name).push(id);
}
const materialAliases = new Map(Object.entries(aliases).map(([alias,name])=>[alias.toLowerCase(),name]));
export function canonicalMaterialName(name){
  if(typeof name!=="string")return name;
  name=name.trim();
  const alias=materialAliases.get(name.toLowerCase());
  return typeof alias==="string"?alias:name;
}
export function inventorySubject(text){
  if(typeof text!=="string")return null;
  const name=canonicalMaterialName(text);
  return idsByName.has(name)||materialAliases.has(name.toLowerCase())||Object.hasOwn(itemNames,name)?name:null;
}
function splitSubjects(text){
  const exact=inventorySubject(text);
  if(exact)return [exact];
  const parts=text.split(/以及|和|跟|、|，|,/u).map(inventorySubject);
  return parts.length<=12&&parts.every(Boolean)?[...new Set(parts)]:[];
}
export function inventoryQuantitySubject(message){
  const result=parseInventoryRequest(message);
  return result?.subjects.length===1?result.subjects[0]:null;
}
export function parseInventoryRequest(message,prior={}){
  if(typeof message!=="string")return null;
  prior??={};
  const text=message.trim().replace(/[？?！!。\s]+$/u,"");
  const recent=Array.isArray(prior.recent)?prior.recent.map(inventorySubject).filter(Boolean).slice(-12):[];
  const last=Array.isArray(prior.last)?prior.last.map(inventorySubject).filter(Boolean).slice(-12):[];
  const base={subjects:[],formats:[],full:false,fresh:false};
  if(/^(?:请|帮我)?(?:重新|再)(?:扫描|扫|识别)(?:一下|一次|一遍)?(?:仓库|背包)?$/u.test(text)){
    if(!recent.length&&!prior.full&&!/仓库|背包/.test(text))return null;
    return {...base,subjects:last,full:!!prior.full||!last.length,fresh:true};
  }
  const selection=text.match(/^(?:请|帮我|请帮我)?(?:把|将)?(?:刚才|上面)?(?:的)?这(两|几)(?:样|种|个)(?:材料|物品)?导出(?:成|为)?(csv|表格|markdown|md|arkplanner|lolicon|明日方舟工具箱)?$/iu);
  if(selection && recent.length){
    const subjects=selection[1]==="两"?recent.slice(-2):(last.length>1?last:recent);
    return {...base,subjects,formats:[exportFormat(selection[2])]};
  }
  const exportMatch=text.match(/^(?:(?:请|帮我|把|将|我的|当前|这份|这张|刚才的)*)(仓库|背包|材料清单|库存|表格)?导出(?:仓库|背包|材料清单|库存)?(?:成|为)?(csv|表格|markdown|md|arkplanner|lolicon|明日方舟工具箱)?$/iu);
  if(exportMatch && (/仓库|库存|背包|材料清单/.test(text)||recent.length||prior.full)){
    const full=/仓库|库存|背包|材料清单/.test(text)||!!prior.full;
    return {...base,full,subjects:full?[]:last.length?last:recent,formats:[exportFormat(exportMatch[2])]};
  }
  if(/^(?:请|帮我|打开|查一下|查看|看看|看下|我|的)*(?:仓库|背包|库存)(?:清单|列表|里有什么|里有哪些材料)?$/u.test(text))
    return {...base,full:true};
  if(recent.length && /^(?:把)?这两(?:样|种|个)(?:给我)?(?:列个表|列表|整理成表格)$/u.test(text))
    return {...base,subjects:recent.slice(-2)};
  const follow=recent.length&&text.match(/^那(.+?)(?:呢|怎么样)$/u);
  const plain=text.replace(/^(?:(?:请|帮我|查一下|查查|看看|我|的|现在|当前|仓库里|仓库|背包里|背包|里)*)/u,"");
  const quantity=plain.match(/^(?:(?:还有|还剩|剩下|剩|有)?多少)(?:个|块|份|张)?(.+?)(?:呀|呢|啊)?$/u)
    ||plain.match(/^(.+?)(?:(?:各|分别)?(?:还剩|还有|剩下|剩|有)?多少)(?:个|块|份|张)?(?:呀|呢|啊)?$/u);
  const subjects=(follow||quantity)?splitSubjects((follow||quantity)[1]):[];
  return subjects.length?{...base,subjects}:null;
}
function exportFormat(value="csv"){
  const key=value.toLowerCase();
  return ({表格:"csv",md:"markdown",明日方舟工具箱:"lolicon"})[key]||key;
}
export function materialId(name){
  name=canonicalMaterialName(name);
  if(Object.hasOwn(itemNames,name))return name;
  const ids=idsByName.get(name);
  if(ids?.length===1)return ids[0];
  if(ids)throw Error("「"+name+"」有多种同名物品，请填写材料编号。");
  throw Error("请提供可唯一识别的材料全名或编号："+name);
}
function inventoryRows(subjects,counts){
  const rows=new Map();
  for(const subject of subjects){
    const target=materialAliases.get(subject.toLowerCase())??subject;
    for(const name of [target].flat()){
      // 同名活动物品仅列出快照中有记录的编号，避免将未识别的活动误报为零。
      const candidates=idsByName.get(name);
      const ids=candidates?.length>1?candidates.filter(id=>Object.hasOwn(counts,id)):[materialId(name)];
      if(!ids.length)rows.set(name,{id:null,name,count:null});
      for(const id of ids){
        const label=itemNames[id];
        rows.set(id,{id,name:idsByName.get(label).length>1?label+" ("+id+")":label,count:counts[id]??null});
      }
    }
  }
  return [...rows.values()];
}
function countReply(subject,rows){
  if(rows.length===1){
    const {name,count}=rows[0];
    return count===null?"本次仓库识别没有读到「"+name+"」。":"博士！仓库里有 "+count+" 个"+name+"。";
  }
  return "博士，「"+subject+"」对应的物品我一起查啦。"+rows.map(({name,count})=>
    name+"："+(count===null?"本次未读到":count+" 个")).join("，")+"。";
}
export function inventoryCountReply(subject,counts){
  return countReply(subject,inventoryRows([subject],counts));
}
export function inventoryReport(subjects,scan){
  const rows=inventoryRows(subjects,scan.data);
  const stamp=scanTime(scan);
  const text=rows.length===1?countReply(subjects[0],rows):"博士，这几种材料的库存给你整理好了。";
  return {text:text+"（扫描于 "+stamp+"）",rows};
}
export function depotExport(data,format){
  const rows=Object.entries(data).filter(([,count])=>Number.isSafeInteger(count)&&count>=0)
    .map(([id,have])=>({id,have,name:itemNames[id]||""}));
  return exportRows(rows,format);
}
function exportRows(rows,format){
  if(format==="lolicon")return JSON.stringify(Object.fromEntries(rows.map(r=>[r.id,r.have])));
  if(format==="arkplanner")return JSON.stringify({"@type":"@penguin-statistics/depot",items:rows});
  if(format==="markdown")return ["# Arknights Depot Export","","| ID | Name | Count |","| --- | --- | --- |",
    ...rows.map(r=>"| "+r.id+" | "+r.name.replaceAll("|","\\|")+" | "+(r.have??"未读到")+" |")].join("\n");
  const cell=value=>'"'+String(value).replaceAll('"','""')+'"';
  return "\uFEFF"+["ID,Name,Count",...rows.map(r=>[cell(r.id),cell(r.name),r.have].join(","))].join("\r\n");
}


function exportSubjects(query,format){
  if(query.exportSelections && Object.hasOwn(query.exportSelections,format))return query.exportSelections[format];
  return query.full?null:query.subjects;
}
export function mergeInventoryRequest(first,next){
  // 多个问题可合并扫描，导出范围仍以对应格式的请求为准。null 表示整仓。
  const exportSelections={};
  for(const query of [first,next]){
    for(const format of query.formats){
      const subjects=exportSubjects(query,format), existing=exportSelections[format];
      exportSelections[format]=subjects===null||existing===null?null:[...new Set([...(existing??[]),...subjects])];
    }
  }
  return {subjects:[...new Set([...first.subjects,...next.subjects])],formats:Object.keys(exportSelections),exportSelections,full:first.full||next.full,fresh:first.fresh||next.fresh};
}
export function readInventory(query,scan){
  const report=query.subjects.length?inventoryReport(query.subjects,scan):{
    text:"博士，仓库清单整理好了，共 "+Object.keys(scan.data).length+" 种物品。（扫描于 "+scanTime(scan)+"）"
  };
  if(query.full)report.inventory=scan.data;
  if(query.formats.length){
    report.exportFiles=Object.fromEntries(query.formats.map(format=>{
      const subjects=exportSubjects(query,format);
      if(subjects===null)return [format,depotExport(scan.data,format)];
      const rows=inventoryRows(subjects,scan.data).map(({id,name,count})=>({id:id??"",name:itemNames[id]??name,have:count}));
      const keepMissing=format==="csv"||format==="markdown";
      return [format,exportRows(keepMissing?rows:rows.filter(row=>row.have!==null),format)];
    }));
  }
  return report;
}
