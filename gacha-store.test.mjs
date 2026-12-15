import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";

test("SQLite persists across restart, rolls back batch conflicts and cascades on role deletion",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"closure-gacha-"));
  const previous=process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA=dir;
  const {addRole,eraseRole,mergeGacha,gachaRecords,closePlayerStore}=await import("./player-store.mjs");
  t.after(async()=>{
    closePlayerStore();
    if(previous===undefined)delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA=previous;
    await rm(dir,{recursive:true,force:true,maxRetries:3});
  });
  const uid="987654321";
  const {id}=addRole("arknights","Official",uid);
  const row={ts:1723456789,pos:0,pool:"测试寻访",name:"能天使",rarity:6,isNew:true};
  mergeGacha(id,{uid,records:[row]},true);
  closePlayerStore();
  assert.deepEqual(gachaRecords(id),[row]);
  assert.throws(()=>mergeGacha(id,{uid,records:[{...row,ts:row.ts-1},row,{...row,pos:1}]},true),/冲突/);
  assert.deepEqual(gachaRecords(id),[row]);
  eraseRole(id);
  closePlayerStore();
  const db=new DatabaseSync(join(dir,"RIIC-Butler","player.sqlite"),{readOnly:true});
  try{assert.equal(db.prepare("SELECT count(*) n FROM gacha_pulls").get().n,0);}
  finally{db.close();}
});
