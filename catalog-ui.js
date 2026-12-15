const catalogCache=new Map();
function catalogData(url){
  if(!catalogCache.has(url))catalogCache.set(url,fetch(url).then(r=>{if(!r.ok)throw Error("图鉴载入失败");return r.json();}).catch(e=>{catalogCache.delete(url);throw e;}));
  return catalogCache.get(url);
}
function catalogEl(tag,text,cls){
  const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(cls)el.className=cls;return el;
}
function catalogImage(src,alt){
  const img=document.createElement("img");img.src=src;img.alt=alt;img.loading="lazy";img.onerror=()=>{img.hidden=true;};return img;
}
const rooms={control:"控制中枢",trade:"贸易站",manu:"制造站",power:"发电站",dorm:"宿舍",meet:"会客室",hire:"办公室",workshop:"加工站",train:"训练室",recycle:"回收站"};
function searchKey(text){return String(text||"").normalize("NFKC").trim().toLowerCase();}
let aliasIndex,skillsIndex;
function operatorAliasIndex(){
  aliasIndex??=catalogData("/data/operator-aliases.json").then(({entries})=>{
    const lookup=new Map();
    for(const {aliases,names} of entries)for(const alias of aliases)lookup.set(searchKey(alias),names);
    return lookup;
  }).catch(error=>{aliasIndex=null;throw error;});
  return aliasIndex;
}
function skillIndex(){
  skillsIndex??=catalogData("/skill-catalog").then(({operators,skills})=>
    operators.map(op=>({op,entries:op.buildingSkills.filter(unlock=>skills[unlock.id]).map(unlock=>{
      const skill=skills[unlock.id],room=rooms[unlock.id.split("_")[0]]||"其他";
      const description=skill.descriptionRich.replace(/<[^>]*>/g,"");
      return {...skill,description,room,unlock,search:searchKey([op.name,skill.name,room,...(skill.tags||[]),description].join(" "))};
    })})).filter(row=>row.entries.length)
  ).catch(error=>{skillsIndex=null;throw error;});
  return skillsIndex;
}
function showOperatorSkills(op,entries){
  const question="查看"+op.name+"的基建技能";
  const text=entries.map(s=>s.room+" · "+s.name+"　精"+s.unlock.elite+" Lv."+s.unlock.level+"\n"+s.description).join("\n\n");
  add("博士",question,true);history.push({role:"user",content:question},{role:"assistant",content:text});
  add("可露希尔 · 基建图鉴",text,false,[],[],[op]);
}
async function openSkillPicker(initial=""){
  const dialog=document.querySelector("#skill-picker"),list=document.querySelector("#skill-results"),count=document.querySelector("#skill-count");
  const search=document.querySelector("#skill-search"),room=document.querySelector("#skill-room"),tag=document.querySelector("#skill-tag");
  if(!dialog.open)dialog.showModal();
  search.value=typeof initial==="string"?initial:"";search.focus();list.replaceChildren();count.textContent="正在载入图鉴…";
  try{
    const [rows,aliases]=await Promise.all([skillIndex(),operatorAliasIndex()]);
    if(!dialog.open)return;
    const entries=rows.flatMap(r=>r.entries);
    function fill(select,label,values){
      const options=[...new Set(values)].sort((a,b)=>a.localeCompare(b,"zh"));
      select.replaceChildren(new Option(label,""),...options.map(v=>new Option(v,v)));
    }
    fill(room,"全部设施",entries.map(s=>s.room));
    const more=catalogEl("button","","message-action");more.type="button";more.id="skill-more";
    dialog.querySelector("#skill-more")?.remove();list.after(more);
    const batch=36;
    let matches=[],visible=0;
    function appendBatch(){
      const fragment=document.createDocumentFragment();
      for(const {op,entries,matched} of matches.slice(visible,visible+batch)){
        const button=catalogEl("button",undefined,"skill-option");button.type="button";
        button.append(catalogImage("/operator-portrait/"+encodeURIComponent(op.id),""));
        const info=catalogEl("span");info.append(catalogEl("strong",op.name),catalogEl("small",matched.map(s=>s.name).join(" · ")));button.append(info);
        button.onclick=()=>{
          dialog.close();
          if(compact.matches)setSidebar(false);
          view(false);showOperatorSkills(op,entries);input.focus({preventScroll:true});
        };
        fragment.append(button);
      }
      visible+=fragment.childElementCount;list.append(fragment);
      more.hidden=visible>=matches.length;
      more.textContent="再显示 "+Math.min(batch,matches.length-visible)+" 名";
      count.textContent=matches.length?"可选干员 "+matches.length+" 名"+(more.hidden?"":" · 已显示 "+visible+" 名"):"没有符合条件的干员。";
    }
    more.onclick=()=>{const index=visible;appendBatch();list.children[index]?.focus();};
    list.onscroll=()=>{
      if(visible<matches.length&&list.scrollTop+list.clientHeight>=list.scrollHeight-100)appendBatch();
    };
    function draw(){
      const words=searchKey(search.value).split(/\s+/);
      matches=[];visible=0;
      for(const {op,entries} of rows){
        const matched=entries.filter(s=>(!room.value||s.room===room.value)&&(!tag.value||s.tags?.includes(tag.value))&&words.every(word=>aliases.has(word)?aliases.get(word).includes(op.name):s.search.includes(word)));
        if(!matched.length)continue;
        matches.push({op,entries,matched});
      }
      list.replaceChildren();list.scrollTop=0;appendBatch();
    }
    function changeRoom(){
      const previous=tag.value;
      fill(tag,"全部技能效果",entries.filter(s=>!room.value||room.value===s.room).flatMap(s=>s.tags||[]));
      if([...tag.options].some(o=>o.value===previous))tag.value=previous;
      draw();
    }
    tag.replaceChildren();search.oninput=tag.onchange=draw;room.onchange=changeRoom;changeRoom();
  }catch(error){count.textContent=error.message;}
}
function rosterCard(operators){
  const card=catalogEl("div",undefined,"inventory-card roster-card"),head=catalogEl("header"),status=catalogEl("small");
  const search=document.createElement("input");search.type="search";search.placeholder="搜索干员名或外号";search.setAttribute("aria-label",search.placeholder);
  head.append(catalogEl("h3","干员名单"),status);card.append(head,search);
  const list=catalogEl("div",undefined,"roster-grid"),more=catalogEl("button","显示更多","message-action");
  more.type="button";card.append(list,more);
  let limit=24,aliases=new Map();
  function draw(){
    const q=searchKey(search.value),names=aliases.get(q);
    const matches=operators.filter(op=>names?names.includes(op.name):searchKey(op.name).includes(q));
    status.textContent=matches.length+" / "+operators.length+" 名";list.replaceChildren();
    for(const op of matches.slice(0,limit)){
      const button=catalogEl("button",undefined,"roster-entry");button.type="button";button.title="查看"+op.name+"的基建技能";
      const info=catalogEl("span");info.append(catalogEl("strong",op.name));
      const level=[Number.isInteger(op.elite)?"精"+op.elite:"",Number.isInteger(op.level)?"Lv."+op.level:""].filter(Boolean).join(" · ");
      if(level)info.append(catalogEl("small",level));
      button.append(catalogImage("/operator-portrait/"+encodeURIComponent(op.id),""),info);
      button.onclick=()=>openSkillPicker(op.name);list.append(button);
    }
    if(!matches.length)list.append(catalogEl("span","本次识别名单里没有匹配的干员。"));
    more.hidden=matches.length<=limit;
  }
  search.oninput=()=>{limit=24;draw();};more.onclick=()=>{limit+=24;draw();};
  draw();operatorAliasIndex().then(index=>{aliases=index;if(search.value)draw();}).catch(()=>{});
  return card;
}
function inventoryCard(inventory){
  const section=catalogEl("section",undefined,"inventory-card"),head=catalogEl("header"),search=document.createElement("input");
  search.type="search";search.placeholder="搜索材料或俗称";search.setAttribute("aria-label",search.placeholder);
  const title=catalogEl("h3","仓库清单"),status=catalogEl("small");head.append(title,status);section.append(head,search);
  const wrap=catalogEl("div",undefined,"inventory-scroll"),table=document.createElement("table"),line=table.createTHead().insertRow();
  let descending=true;
  const numberSort=catalogEl("button","数量 ↓");numberSort.type="button";
  line.append(catalogEl("th","物品"));const th=catalogEl("th");th.append(numberSort);line.append(th);
  const body=table.createTBody();wrap.append(table);section.append(wrap);
  const more=catalogEl("button","显示更多","message-action");more.type="button";more.hidden=true;section.append(more);
  const batch=40;let limit=batch;
  status.setAttribute("role","status");
  Promise.all([catalogData("/data/item-names.json"),catalogData("/data/material-aliases.json")]).then(([names,aliases])=>{
    const lookup=new Map(Object.entries(aliases).map(([alias,target])=>[searchKey(alias),[target].flat()]));
    const all=Object.entries(inventory).filter(([,n])=>Number.isSafeInteger(n)&&n>=0)
      .map(([id,count])=>({id,count,name:names[id]||id}));
    function draw(){
      const q=searchKey(search.value),targets=lookup.get(q);
      const matches=all.filter(item=>targets?targets.includes(item.name):searchKey(item.name).includes(q)||searchKey(item.id)===q)
        .sort((a,b)=>(descending?b.count-a.count:a.count-b.count)||a.id.localeCompare(b.id));
      const visible=matches.slice(0,limit),fragment=document.createDocumentFragment();
      status.textContent=q?matches.length+" / "+all.length+" 种":all.length+" 种";
      for(const {id,name,count} of visible){
        const row=document.createElement("tr"),cell=row.insertCell();
        cell.append(catalogImage("/item-icons/"+encodeURIComponent(id)+".webp",""),document.createTextNode(name));
        row.insertCell().textContent=count.toLocaleString("zh-CN");fragment.append(row);
      }
      if(!matches.length){
        const row=document.createElement("tr"),cell=row.insertCell();cell.colSpan=2;
        cell.textContent=q?"本次仓库清单里没有匹配的物品。":"本次清单为空。";fragment.append(row);
      }
      body.replaceChildren(fragment);th.setAttribute("aria-sort",descending?"descending":"ascending");
      more.hidden=matches.length<=limit;
      more.textContent="再显示 "+Math.min(batch,matches.length-visible.length)+" 种";
    }
    search.oninput=()=>{limit=batch;wrap.scrollTop=0;draw();};
    numberSort.onclick=()=>{descending=!descending;limit=batch;wrap.scrollTop=0;numberSort.textContent="数量 "+(descending?"↓":"↑");draw();};
    more.onclick=()=>{limit+=batch;draw();};draw();
  }).catch(()=>status.textContent="物品图鉴载入失败");return section;
}
