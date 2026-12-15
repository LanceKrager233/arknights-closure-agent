import {analyzeGacha} from "./gacha-analysis.mjs";

const el=id=>document.getElementById("g-"+id);
const dialog=document.getElementById("gacha");
const number=new Intl.NumberFormat("zh-CN");
const date=new Intl.DateTimeFormat("zh-CN",{timeZone:"Asia/Shanghai",year:"numeric",month:"2-digit",day:"2-digit"});
const clock=new Intl.DateTimeFormat("zh-CN",{timeZone:"Asia/Shanghai",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
const period=({firstTs,lastTs})=>[...new Set([firstTs,lastTs].map(ts=>date.format(ts*1000)))].join(" – ");
const average=n=>n==null?"—":n.toFixed(1);
const percent=n=>n.toFixed(2)+"%";
const pageSize=20;
const servers={Official:"官服",Bilibili:"B 服",txwy:"繁中服",YoStarEN:"国际服",YoStarJP:"日服",YoStarKR:"韩服"};
let all=[],selected=[],stats,tab="pools",page=0,preview,version=0;

function node(tag,text){
  const n=document.createElement(tag);
  n.textContent=text;
  return n;
}
function message(text,error=false){
  el("msg").textContent=text;
  el("msg").classList.toggle("error",error);
}
function resetPreview(){
  preview=null;
  el("preview").hidden=true;
  el("summary").replaceChildren();
}
function resetSource(){
  resetPreview();
  el("file").value=el("input").value=el("file-name").textContent="";
}
function sourceVisible(show){
  el("source").hidden=!show;
  el("import").textContent=show?"收起导入":"导入小黑盒";
  el("import").setAttribute("aria-expanded",String(show));
}
function busy(value){
  const active=!!el("role").value;
  el("manage").disabled=value;
  el("role").disabled=value||workspaceContext().busy;
  for(const id of ["check","file-btn","input","import","save","clear"])el(id).disabled=value||!active;
}
async function api(action,args={}){
  const role=el("role").value;
  if(!role||role!==workspaceContext().role||workspaceContext().game!=="arknights")
    throw Error("会话角色已变更，请重新打开抽卡分析。");
  const r=await fetch("/gacha",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,role,...args})});
  const data=await r.json();
  if(!r.ok)throw Error(data.error||"抽卡记录读取失败。");
  return data.value;
}
async function run(task){
  const current=++version;
  const live=()=>current===version&&dialog.open;
  busy(true);
  try{await task(live);}
  catch(e){if(live())message(e.message||"本机服务暂时不可用。",true);}
  finally{if(live())busy(false);}
}

async function loadRecords(live,notice=""){
  el("report").hidden=true;
  resetPreview();
  if(!el("role").value){
    sourceVisible(false);
    message(el("role").options.length>1?"请选择要查看的角色。":"还没有明日方舟角色。点击「管理角色」，用游戏 UID 添加角色。");
    return;
  }
  message("正在读取本机记录…");
  const rows=await api("records");
  if(!live())return;
  all=rows;
  sourceVisible(!rows.length||!!el("input").value.trim()||!!el("file").files.length);
  message(notice||(!rows.length?"此角色暂无抽卡记录，导入前会先核对 UID。":""));
  if(!rows.length)return;
  const overview=analyzeGacha(rows);
  el("pool").replaceChildren(new Option("全部卡池 · "+overview.pools.length,""),
    ...overview.pools.map(p=>new Option(p.pool+" · "+p.total+" 抽",p.pool)));
  el("report").hidden=false;
  tab="pools";drawStats(overview);
}
async function loadRoles(live){
  el("report").hidden=true;
  sourceVisible(false);
  message("正在读取角色…");
  const roles=(await playerApi("roles")).filter(r=>r.game==="arknights");
  if(!live())return;
  el("role").replaceChildren(new Option("选择明日方舟角色",""),...roles.map(r=>
    new Option((servers[r.server]||r.server)+" · "+r.uid,r.id)));
  el("role").value=workspaceContext().role||"";
  await loadRecords(live);
}
function openGacha(value=""){
  if(workspaceContext().game!=="arknights")return;
  if(!dialog.open)dialog.showModal();
  dialog.querySelector(".g-body").scrollTop=0;
  resetSource();el("input").value=value;
  run(loadRoles);
}
document.getElementById("gacha-open").onclick=()=>openGacha();
dialog.addEventListener("close",()=>{
  version++;resetSource();message("");
  all=[];selected=[];stats=null;
  for(const id of ["table","metrics","stars","latest","role","pool"])el(id).replaceChildren();
});
el("role").onchange=()=>run(async live=>{
  setRole(el("role").value||null);
  await loadRecords(live);
});
el("manage").onclick=()=>{
  const panel=document.getElementById("role-panel");
  panel.addEventListener("close",()=>{if(dialog.open)run(loadRoles);},{once:true});
  document.getElementById("player-open").click();
  if(el("role").options.length===1)panel.querySelector("details").open=true;
};
el("import").onclick=()=>sourceVisible(el("source").hidden);
el("file-btn").onclick=()=>el("file").click();
el("file").onchange=()=>{
  resetPreview();message("");
  const file=el("file").files[0];
  if(file)el("input").value="";
  el("file-name").textContent=file?.name||"";
};
el("input").oninput=()=>{
  el("file").value=el("file-name").textContent="";
  resetPreview();message("");
};
el("check").onclick=()=>run(async live=>{
  resetPreview();
  const file=el("file").files[0];
  if(file?.size>16*1024*1024)throw Error("文件超过 16 MB。");
  const text=(file?await file.text():el("input").value).trim();
  if(!live())return;
  if(!text)throw Error("请选择导出的 JSON 文件或粘贴链接。");
  let args;
  if(!file&&/^https?:\/\//i.test(text))args={url:text};
  else{
    try{args={input:JSON.parse(text)};}
    catch{throw Error("无法解析 JSON，请使用完整的导出文件或 HTTPS 直链。");}
  }
  message("正在核对 UID 和重复记录…");
  const result=await api("preview",args);
  if(!live())return;
  message("");preview=result;
  el("summary").replaceChildren(
    node("strong","UID "+result.uid+" · 新增 "+result.added+" 抽，重复 "+result.duplicates+" 抽"),
    node("small",period(result)+" · 共 "+result.total+" 抽 / "+result.pools+" 个卡池 / "+result.six+" 次六星"));
  el("save").hidden=!result.added;
  el("preview").hidden=false;
  if(!result.added)message("这些记录已经全部导入。");
  el("preview").scrollIntoView({block:"nearest"});
});
el("save").onclick=()=>run(async live=>{
  if(!preview?.token)return;
  message("正在写入本机档案…");
  const result=await api("commit",{token:preview.token});
  if(!live())return;
  resetSource();
  await loadRecords(live,"已导入 "+result.added+" 抽，跳过 "+result.duplicates+" 条重复记录。");
});
el("clear").onclick=()=>{
  if(!confirm("确定清空 "+el("role").selectedOptions[0].text+" 的全部 "+all.length+" 条抽卡记录？此操作无法撤销。其他角色、仓库和养成目标不受影响。"))return;
  run(async live=>{
    await api("clear");
    if(live()){resetSource();await loadRecords(live,"已清空此角色的抽卡记录。");}
  });
};

function drawStats(overview){
  const pool=el("pool").value;
  selected=pool?all.filter(r=>r.pool===pool):all;
  stats=overview??analyzeGacha(selected);
  el("period").textContent=period(stats);
  const metrics=[["总抽数",number.format(stats.total)],["六星 / 五星",stats.six+" / "+stats.five],
    ["六星率",percent(stats.sixRate)],["平均每六星",average(stats.average)+(stats.six?" 抽":"")],["首次获得",stats.newCount]];
  el("metrics").replaceChildren(...metrics.map(([title,value])=>{
    const block=document.createElement("div");block.append(node("small",title),node("strong",value));return block;
  }));
  const stars=el("stars");stars.replaceChildren();
  for(let n=6;n>0;n--){
    if(n<3&&!stats.stars[n])continue;
    const row=document.createElement("div"),bar=document.createElement("meter");
    bar.min=0;bar.max=stats.total;bar.value=stats.stars[n];bar.setAttribute("aria-label",n+" 星数量");
    row.dataset.rarity=n;
    row.append(node("span",n+" ★"),bar,node("span",number.format(stats.stars[n])));
    stars.append(row);
  }
  const latest=el("latest");
  latest.replaceChildren();
  if(!stats.six)latest.append(node("p","此范围内暂无六星。"));
  for(const r of stats.sixList.slice(0,4)){
    const row=document.createElement("div");
    row.dataset.operator=r.name;
    row.append(node("strong",r.name),node("span",r.pool),node("small",date.format(r.ts*1000)));
    latest.append(row);
  }
  if(stats.six)catalogData("/skill-catalog").then(({operators})=>{
    const portraits=new Map(operators.map(op=>[op.name,op.id]));
    for(const row of latest.querySelectorAll("[data-operator]")){
      const id=portraits.get(row.dataset.operator);
      if(id&&!row.querySelector("img"))row.prepend(catalogImage("/operator-portrait/"+encodeURIComponent(id),""));
    }
  }).catch(()=>{ /* Portraits are optional. */ });
  if(pool&&stats.six)latest.append(node("small","该池最近一次六星后又抽了 "+stats.pools[0].sinceSix+" 次"));
  chooseTab(tab);
}
function chooseTab(value){
  tab=value;page=0;
  for(const b of dialog.querySelectorAll("[data-tab]"))b.setAttribute("aria-pressed",String(b.dataset.tab===tab));
  el("filters").hidden=tab==="pools"||tab==="top";
  el("star").hidden=tab!=="all";
  el("search").value=el("star").value="";
  drawTable();
}
function drawTable(){
  const pools=tab==="pools",six=tab==="six",top=tab==="top";
  const term=el("search").value.trim().toLowerCase(),star=Number(el("star").value);
  const data=top?stats.top:pools?stats.pools:(six?stats.sixList:selected).filter(r=>
    (!star||r.rarity===star)&&(!term||r.name.toLowerCase().includes(term)||r.pool.toLowerCase().includes(term)));
  if(tab==="all")data.reverse();
  const table=el("table");table.replaceChildren();
  const head=table.createTHead().insertRow(),body=table.createTBody();
  const titles=top?["干员","获得次数","占六星比例"]:pools?["卡池","总抽","六星","五星","六星率","平均每六星","上次六星后"]:["寻访时间","干员","卡池",six?"同池间隔":"星级","首获"];
  for(const title of titles)head.append(node("th",title));
  for(const r of data.slice(page*pageSize,(page+1)*pageSize)){
    const tr=body.insertRow();
    const cells=top?[r.name,r.count,percent(r.count/stats.six*100)]:pools?[r.pool,r.total,r.six,r.five,percent(r.sixRate),average(r.average),r.sinceSix??"—"]:
      [date.format(r.ts*1000)+" "+clock.format(r.ts*1000)+" · #"+(r.pos+1),r.name,r.pool,six?r.gap??"—":r.rarity+" ★",r.isNew?"是":"—"];
    for(const value of cells)tr.insertCell().textContent=value;
    if(!pools&&!top)tr.dataset.rarity=six?6:r.rarity;
  }
  if(!data.length){
    const cell=body.insertRow().insertCell();cell.colSpan=titles.length;cell.textContent="没有匹配的记录。";
  }
  el("pages").textContent=top?"按获得次数列出前 10 名":"共 "+data.length+" 条 · 第 "+(page+1)+" / "+Math.max(1,Math.ceil(data.length/pageSize))+" 页";
  el("prev").hidden=el("next").hidden=data.length<=pageSize;
  el("prev").disabled=!page;el("next").disabled=(page+1)*pageSize>=data.length;
  table.parentElement.scrollTop=0;
}
for(let n=6;n>=1;n--)el("star").add(new Option(n+" 星",n));
for(const b of dialog.querySelectorAll("[data-tab]"))b.onclick=()=>chooseTab(b.dataset.tab);
el("pool").onchange=()=>drawStats();
el("search").oninput=el("star").onchange=()=>{page=0;drawTable();};
el("prev").onclick=()=>{page--;drawTable();};
el("next").onclick=()=>{page++;drawTable();};

// Keep pasted exports out of the transcript, autosaved drafts and model requests.
document.getElementById("chat-input").addEventListener("paste",event=>{
  if(workspaceContext().game!=="arknights")return;
  const text=event.clipboardData?.getData("text/plain")?.trim();
  if(!text)return;
  const link=text.match(/https?:\/\/[^\s，。]+/i)?.[0];
  if((link&&/小黑盒|heybox|xiaoheihe|gacha.*\.json|导入抽卡/i.test(event.target.value+text))||
      (text.startsWith("{")&&/"uid"\s*:/.test(text)&&/"data"\s*:/.test(text))){
    event.preventDefault();openGacha(text.startsWith("{")?text:link);
  }
});
