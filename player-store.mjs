import {DatabaseSync} from "node:sqlite";
import {mkdirSync} from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {appDataDir} from "./runtime-paths.mjs";
import items from "./data/item-names.json" with {type:"json"};
import operators from "./data/operator-catalog.json" with {type:"json"};
import {inventoryCountReply,materialId,parseInventoryRequest} from "./inventory.mjs";
import {estimateHeadhuntPulls} from "./vendor/headhunt-estimate.ts";

const byLength=(a,b)=>b.length-a.length;
const itemNames=[...new Set(Object.values(items))].sort(byLength);
const operatorNames=operators.map(o=>o.name).sort(byLength);

let db;
function database(){
  if(db)return db;
  const dir=appDataDir();mkdirSync(dir,{recursive:true});
  const connection=new DatabaseSync(path.join(dir,"player.sqlite"));
  try{
    connection.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS roles(id TEXT PRIMARY KEY, game TEXT NOT NULL, server TEXT NOT NULL, uid TEXT NOT NULL, UNIQUE(game,server,uid));
    CREATE TABLE IF NOT EXISTS snapshots(role TEXT REFERENCES roles(id) ON DELETE CASCADE, kind TEXT, observed INTEGER, data TEXT NOT NULL, PRIMARY KEY(role,kind));
    CREATE TABLE IF NOT EXISTS goals(id TEXT PRIMARY KEY, role TEXT REFERENCES roles(id) ON DELETE CASCADE, title TEXT NOT NULL, reserves TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS goals_by_role ON goals(role);
    CREATE TABLE IF NOT EXISTS gacha_pulls(
      role TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
      ts INTEGER NOT NULL, pos INTEGER NOT NULL, pool TEXT NOT NULL,
      name TEXT NOT NULL, rarity INTEGER NOT NULL CHECK(rarity BETWEEN 1 AND 6),
      is_new INTEGER NOT NULL CHECK(is_new IN (0,1)),
      PRIMARY KEY(role,ts,pos)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS action_log(id TEXT PRIMARY KEY,status TEXT NOT NULL,updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sanity_snapshots(
      role TEXT PRIMARY KEY REFERENCES roles(id) ON DELETE CASCADE,
      current INTEGER NOT NULL,
      max INTEGER NOT NULL,
      observed INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS schedules(
      id TEXT PRIMARY KEY,
      role TEXT REFERENCES roles(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      cron TEXT NOT NULL,
      kind TEXT NOT NULL,
      message TEXT NOT NULL,
      enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
      last_run INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS long_term_memories(
      id TEXT PRIMARY KEY,
      role TEXT REFERENCES roles(id) ON DELETE CASCADE,
      category TEXT NOT NULL,
      content TEXT NOT NULL,
      tags TEXT NOT NULL,
      importance INTEGER NOT NULL DEFAULT 3 CHECK(importance BETWEEN 1 AND 5),
      source TEXT NOT NULL DEFAULT 'assistant',
      embedding TEXT,
      access_count INTEGER NOT NULL DEFAULT 1,
      last_accessed INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ltm_by_role ON long_term_memories(role, last_accessed DESC);`);
  }catch(error){connection.close();throw error;}
  db=connection;
  return db;
}
export function closePlayerStore(){
  db?.close();
  db=undefined;
}
function writeTransaction(write){
  const d=database();
  d.exec("BEGIN IMMEDIATE");
  try{write(d);d.exec("COMMIT");}
  catch(error){d.exec("ROLLBACK");throw error;}
}
export function recordAction(id,status){
  database().prepare("INSERT INTO action_log VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,updated=excluded.updated").run(id,status,Date.now());
}
export function oldAction(id){return database().prepare("SELECT status FROM action_log WHERE id=?").get(id);}
export function roles(){return database().prepare("SELECT * FROM roles ORDER BY rowid").all();}
export function addRole(game,server,uid){
  if(!["arknights","endfield"].includes(game)||typeof server!=="string"||!server.trim()||server.length>60||typeof uid!=="string"||!uid.trim()||uid.length>80)throw Error("请输入区服和游戏 UID。");
  const d=database(),values=[game,server.trim(),uid.trim()];
  d.prepare("INSERT OR IGNORE INTO roles VALUES (?,?,?,?)").run(randomUUID(),...values);
  return d.prepare("SELECT * FROM roles WHERE game=? AND server=? AND uid=?").get(...values);
}
export function roleById(id){return typeof id==="string"?database().prepare("SELECT * FROM roles WHERE id=?").get(id):null;}
function requireRole(id){const role=roleById(id);if(!role)throw Error("请先选择本机角色。");return role;}
export function eraseRole(role){requireRole(role);database().prepare("DELETE FROM roles WHERE id=?").run(role);}
export function gachaRole(id){
  const role=requireRole(id);
  if(role.game!=="arknights")throw Error("抽卡记录仅支持明日方舟角色。");
  return role;
}
export function gachaRecords(id){
  gachaRole(id);
  return database().prepare("SELECT ts,pos,pool,name,rarity,is_new AS isNew FROM gacha_pulls WHERE role=? ORDER BY ts,pos")
    .all(id).map(r=>({...r,isNew:!!r.isNew}));
}
export function clearGacha(id){
  gachaRole(id);
  return database().prepare("DELETE FROM gacha_pulls WHERE role=?").run(id).changes;
}
// A timestamp represents a whole batch. Never merge incompatible batches
// (e.g. a single pull and a ten-pull with the same timestamp) by guessing.
export function mergeGacha(id,{uid,records},commit=false){
  let added=0;
  function compare(d){
    if(gachaRole(id).uid!==uid)throw Error("文件 UID 与当前角色不一致。请切换到对应的明日方舟角色。");
    const existing=d.prepare("SELECT * FROM gacha_pulls WHERE role=? AND ts=? ORDER BY pos");
    const insert=commit&&d.prepare("INSERT INTO gacha_pulls(role,ts,pos,pool,name,rarity,is_new) VALUES(?,?,?,?,?,?,?)");
    for(let i=0;i<records.length;){
      const start=i,ts=records[i].ts;
      while(i<records.length&&records[i].ts===ts)i++;
      const saved=existing.all(id,ts);
      if(saved.length){
        if(saved.length!==i-start||saved.some((old,k)=>{
          const row=records[start+k];
          return old.pos!==row.pos||old.name!==row.name||old.pool!==row.pool||
            old.rarity!==row.rarity||!!old.is_new!==row.isNew;
        }))throw Error("同一时间的寻访批次与已有记录冲突。请核对文件，本次未写入。");
        continue;
      }
      added+=i-start;
      if(commit)for(let j=start;j<i;j++){
        const r=records[j];
        insert.run(id,r.ts,r.pos,r.pool,r.name,r.rarity,Number(r.isNew));
      }
    }
  }
  if(commit)writeTransaction(compare);else compare(database());
  return {total:records.length,added,duplicates:records.length-added};
}
export function snapshot(role,kind){
  const row=database().prepare("SELECT observed,data FROM snapshots WHERE role=? AND kind=?").get(role,kind);
  return row?{observed:row.observed,data:JSON.parse(row.data)}:null;
}
export function saveScan(role,scan){
  saveScans(role,[scan]);
}
function validScan({kind,data,at}){
  if(!Number.isSafeInteger(at)||at<0||Number.isNaN(new Date(at).getTime()))return false;
  if(kind==="Depot")return !!data&&typeof data==="object"&&!Array.isArray(data)&&
    Object.entries(data).every(([id,n])=>id.trim()&&Number.isSafeInteger(n)&&n>=0);
  if(kind==="OperBox")return Array.isArray(data)&&data.every(op=>
    typeof op?.id==="string"&&op.id.trim()&&typeof op.name==="string"&&op.name.trim());
  return false;
}
export function saveScans(role,scans){
  const profile=requireRole(role);
  if(profile.game!=="arknights"||!Array.isArray(scans)||!scans.length)throw Error("请在选择角色后重新识别。");
  for(const scan of scans){
    if(scan?.role!==role||profile.server!==scan.client)throw Error("识别客户端与所选角色不匹配，请检查区服和角色。");
    if(!validScan(scan))throw Error("识别结果无效。");
  }
  writeTransaction(d=>{
    const upsert=d.prepare(`INSERT INTO snapshots VALUES (?,?,?,?)
      ON CONFLICT(role,kind) DO UPDATE SET observed=excluded.observed,data=excluded.data
      WHERE excluded.observed>=snapshots.observed`);
    for(const scan of scans)upsert.run(role,scan.kind,scan.at,JSON.stringify(scan.data));
  });
}
export function listGoals(role){requireRole(role);return database().prepare("SELECT id,title,reserves FROM goals WHERE role=? ORDER BY rowid").all(role).map(g=>({...g,reserves:JSON.parse(g.reserves)}));}
export function addGoal(role,title,reserves={}){
  const profile=requireRole(role);
  if(typeof title!=="string"||!title.trim()||title.length>200||!reserves||Array.isArray(reserves)||typeof reserves!=="object"||Object.keys(reserves).length>40)throw Error("目标格式不正确。");
  writeTransaction(d=>{
    const requested=Object.entries(reserves);
    const inventory=requested.length?snapshot(role,"Depot")?.data:null;
    const holds=new Map();
    if(requested.length)for(const g of listGoals(role)){
      for(const [id,n] of Object.entries(g.reserves))holds.set(id,(holds.get(id)??0)+n);
    }
    for(const [id,n] of requested){
      if(profile.game!=="arknights"||!Object.hasOwn(items,id)||!Number.isSafeInteger(n)||n<=0)throw Error("材料及预留数量无效。");
      if(!inventory)throw Error("请先识别仓库并保存到当前角色。");
      if(!Number.isSafeInteger(inventory[id]))throw Error("最近的仓库快照未识别到"+items[id]+"。");
      const used=holds.get(id)??0,free=Math.max(0,inventory[id]-used);
      if(n>free)throw Error(items[id]+"可预留数量不足。库存 "+inventory[id]+"，已预留 "+used+"，还可预留 "+free+"。");
    }
    d.prepare("INSERT INTO goals VALUES (?,?,?,?)").run(randomUUID(),role,title.trim(),JSON.stringify(reserves));
  });
}
export function removeGoal(role,id){requireRole(role);database().prepare("DELETE FROM goals WHERE id=? AND role=?").run(id,role);}
export function localFacts(role,message){
  const profile=roleById(role);
  if(!profile||typeof message!=="string")return null;
  if(/我的(?:养成)?目标|有哪些养成目标/.test(message))return listGoals(role).map(g=>g.title).join("、")||"当前角色还没有目标。";
  if(profile.game!=="arknights")return null;
  if(/能攒几抽|有几抽|能抽几次|能抽多少|能抽几抽|有多少抽/.test(message)&&!/抽卡记录|寻访记录/.test(message)){
    const dep=snapshot(role,"Depot");if(!dep)return "请先识别仓库并保存到当前角色。";
    const a=dep.data, calc=estimateHeadhuntPulls({originium:a["4002"]||0,orundum:a["4003"]||0,singleTickets:a["7003"]||0,tenPullTickets:a["7004"]||0,yellowCertificates:a["4004"]||0});
    return "按 "+new Date(dep.observed).toLocaleString("zh-CN")+" 的仓库快照，上限折算 "+calc.totalPulls+" 抽。其中源石和合成玉折 "+calc.currencyPulls+" 抽，凭证 "+calc.ticketPulls+" 抽，黄票兑换 "+calc.exchangePulls+" 抽。未识别的项目按零计入。";
  }
  const training=/几级|多少级|精几|精英|等级|潜能|几潜|练度/.test(message);
  if(/我|仓库|库存/.test(message)&&(training||/多少|几个|库存/.test(message))){
    if(!training){
      const subjects=parseInventoryRequest(message)?.subjects;
      const names=subjects?.length?subjects:[itemNames.find(name=>message.includes(name))].filter(Boolean);
      if(names.length){
        const dep=snapshot(role,"Depot");
        if(!dep)return "当前角色尚无仓库快照。";
        const text=names.map(name=>inventoryCountReply(name,dep.data)).join(" ");
        return text+" 快照时间 "+new Date(dep.observed).toLocaleString("zh-CN");
      }
      if(!/干员/.test(message))return null;
    }
    const box=snapshot(role,"OperBox");
    if(!box)return null;
    const name=operatorNames.find(n=>message.includes(n));
    const operator=name?box.data.find(o=>o.name===name):box.data.find(o=>message.includes(o.name));
    if(operator)return operator.name+"：精英 "+(operator.elite??"未识别")+"，等级 "+(operator.level??"未识别")+"，潜能 "+(operator.potential??"未识别")+"。快照时间 "+new Date(box.observed).toLocaleString("zh-CN");
    if(name)return "最近的干员快照未识别到"+name+"。";
  }
  return null;
}

export function reserveInput(name,count){
  if(name==null||name===""){
    if(count)throw Error("请填写要预留的材料名称或编号。");
    return {};
  }
  if(typeof name!=="string")throw Error("请填写材料名称或编号。");
  return {[materialId(name)]:count};
}

export function saveSanitySnapshot(role,{current,max=135,at=Date.now()}){
  requireRole(role);
  if(!Number.isFinite(current)||current<0||!Number.isFinite(max)||max<=0)return null;
  const observed=Number.isSafeInteger(at)?at:Date.now();
  database().prepare(`INSERT INTO sanity_snapshots VALUES (?,?,?,?)
    ON CONFLICT(role) DO UPDATE SET current=excluded.current,max=excluded.max,observed=excluded.observed
    WHERE excluded.observed>=sanity_snapshots.observed`).run(role,Math.trunc(current),Math.trunc(max),observed);
  return latestSanitySnapshot(role);
}

export function latestSanitySnapshot(role){
  if(!role)return null;
  return database().prepare("SELECT current,max,observed FROM sanity_snapshots WHERE role=?").get(role)||null;
}

export function listScheduleRows(role=null){
  const rows=role
    ?database().prepare("SELECT * FROM schedules WHERE role IS NULL OR role=? ORDER BY created_at DESC").all(role)
    :database().prepare("SELECT * FROM schedules ORDER BY created_at DESC").all();
  return rows.map(r=>({...r,enabled:!!r.enabled}));
}

export function getScheduleRow(id){
  const r=database().prepare("SELECT * FROM schedules WHERE id=?").get(id);
  return r?{...r,enabled:!!r.enabled}:null;
}

export function insertScheduleRow({id=randomUUID(),role=null,name,cron,kind="reminder",message,enabled=true}){
  if(role)requireRole(role);
  const now=Date.now();
  database().prepare("INSERT INTO schedules(id,role,name,cron,kind,message,enabled,last_run,created_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(id,role||null,name,cron,kind,message,enabled?1:0,null,now);
  return getScheduleRow(id);
}

export function setScheduleEnabled(id,enabled){
  const res=database().prepare("UPDATE schedules SET enabled=? WHERE id=?").run(enabled?1:0,id);
  if(!res.changes)throw Error("定时任务不存在。");
  return getScheduleRow(id);
}

export function markScheduleLastRun(id,ts=Date.now()){
  database().prepare("UPDATE schedules SET last_run=? WHERE id=?").run(ts,id);
}

export function deleteScheduleRow(id){
  return database().prepare("DELETE FROM schedules WHERE id=?").run(id).changes>0;
}

export function listLongTermMemoryRows(role=null){
  const rows=role
    ?database().prepare("SELECT * FROM long_term_memories WHERE role IS NULL OR role=? ORDER BY importance DESC, last_accessed DESC").all(role)
    :database().prepare("SELECT * FROM long_term_memories ORDER BY importance DESC, last_accessed DESC").all();
  return rows.map(r=>({
    ...r,
    tags:JSON.parse(r.tags||"[]"),
    embedding:r.embedding?JSON.parse(r.embedding):null,
  }));
}

export function upsertLongTermMemoryRow({id=randomUUID(),role=null,category="note",content,tags=[],importance=3,source="assistant",embedding=null}){
  if(role)requireRole(role);
  const now=Date.now();
  const safeImportance=Math.max(1,Math.min(5,Math.round(Number(importance)||3)));
  const tagJson=JSON.stringify(Array.isArray(tags)?[...new Set(tags.map(String).filter(Boolean))]:[]);
  const embJson=Array.isArray(embedding)?JSON.stringify(embedding):null;
  database().prepare(`INSERT INTO long_term_memories(id,role,category,content,tags,importance,source,embedding,access_count,last_accessed,created_at)
    VALUES (?,?,?,?,?,?,?,?,1,?,?)
    ON CONFLICT(id) DO UPDATE SET
      category=excluded.category,
      content=excluded.content,
      tags=excluded.tags,
      importance=excluded.importance,
      source=excluded.source,
      embedding=COALESCE(excluded.embedding, long_term_memories.embedding),
      last_accessed=excluded.last_accessed`)
    .run(id,role||null,category,content,tagJson,safeImportance,source,embJson,now,now);
  return database().prepare("SELECT * FROM long_term_memories WHERE id=?").get(id);
}

export function touchLongTermMemoryRows(ids=[]){
  if(!ids.length)return;
  const now=Date.now();
  const stmt=database().prepare("UPDATE long_term_memories SET access_count=access_count+1, last_accessed=? WHERE id=?");
  writeTransaction(()=>{for(const id of ids)stmt.run(now,id);});
}

export function deleteLongTermMemoryRow(id){
  return database().prepare("DELETE FROM long_term_memories WHERE id=?").run(id).changes>0;
}

export function dataDirPath(){
  return appDataDir();
}
