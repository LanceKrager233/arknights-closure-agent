import assert from "node:assert/strict";
import test,{after} from "node:test";
import {DatabaseSync} from "node:sqlite";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";

const root=mkdtempSync(path.join(tmpdir(),"closure-player-test-"));
const previous=process.env.LOCALAPPDATA;
process.env.LOCALAPPDATA=root;
const {addRole,eraseRole,roles,saveScans,saveScan,snapshot,localFacts,addGoal,listGoals,
  removeGoal,reserveInput,closePlayerStore}=await import("./player-store.mjs");
after(()=>{
  closePlayerStore();
  if(previous===undefined)delete process.env.LOCALAPPDATA;
  else process.env.LOCALAPPDATA=previous;
  rmSync(root,{force:true,recursive:true});
});

const roleFor=uid=>addRole("arknights","Official",uid).id;
const depot=(role,data,at=100)=>({role,client:"Official",kind:"Depot",at,data});
const box=(role,data,at=100)=>({role,client:"Official",kind:"OperBox",at,data});

test("auto-save rejects a different client, role, game, or broken scan and keeps the latest valid snapshot",()=>{
  const role=roleFor("fresh"),other=roleFor("other"),endfield=addRole("endfield","CN","fresh").id;
  const original=depot(role,{4003:600},200);
  saveScan(role,original);
  saveScan(role,depot(role,{4003:100},100));
  assert.throws(()=>saveScan(role,{...original,client:"Bilibili",at:300}),/区服/);
  assert.throws(()=>saveScan(role,{...original,client:undefined}),/区服/);
  assert.throws(()=>saveScan(other,original),/角色/);
  assert.throws(()=>saveScan(endfield,{...original,role:endfield,client:"CN"}),/角色/);
  for(const data of [null,[],{"4003":-1},{"4003":"10"},{4003:1.1},{4003:Infinity}]){
    assert.throws(()=>saveScan(role,depot(role,data,300)),/识别结果/);
  }
  assert.throws(()=>saveScan(role,depot(role,{},Number.MAX_SAFE_INTEGER)),/识别结果/);
  assert.throws(()=>saveScan(role,box(role,[{}])),/识别结果/);
  closePlayerStore();
  assert.deepEqual(snapshot(role,"Depot"),{observed:200,data:{4003:600}});
  assert.equal(snapshot(other,"Depot"),null);
});

test("a failed second insert rolls back the whole manual archive",()=>{
  const role=roleFor("atomic");
  const file=path.join(root,"RIIC-Butler","player.sqlite");
  const check=new DatabaseSync(file);
  try{
    check.exec(`CREATE TRIGGER simulate_failure BEFORE INSERT ON snapshots
      WHEN NEW.kind='OperBox' BEGIN SELECT RAISE(ABORT,'simulated failure'); END`);
    assert.throws(()=>saveScans(role,[depot(role,{4003:10}),box(role,[])]),/simulated failure/);
    assert.equal(snapshot(role,"Depot"),null);
  }finally{
    check.exec("DROP TRIGGER IF EXISTS simulate_failure");
    check.close();
  }
  saveScans(role,[depot(role,{4003:10}),box(role,[])]);
  assert.equal(snapshot(role,"Depot").data["4003"],10);
  assert.deepEqual(snapshot(role,"OperBox").data,[]);
});

test("reservations accept unique aliases, distinguish missing from zero and release stock only for the owning role",()=>{
  const role=roleFor("goals"),other=roleFor("other-goals");
  assert.equal(roleFor(" goals "),role);
  assert.deepEqual(reserveInput(" 黄票 ",2),{4004:2});
  assert.throws(()=>reserveInput("寻访数据契约",1),/编号/);
  assert.deepEqual(reserveInput("LMTGS_COIN_4101",1),{LMTGS_COIN_4101:1});
  assert.throws(()=>reserveInput("",3),/填写/);
  assert.throws(()=>addGoal(role,"预留",{4004:2}),/请先识别/);
  saveScan(role,depot(role,{4004:5,4002:0}));
  addGoal(role,"一",{4004:3});
  assert.throws(()=>addGoal(role,"二",{4004:3}),/还可预留 2/);
  assert.throws(()=>addGoal(role,"二",{4004:2,4003:1}),/未识别到合成玉/);
  assert.throws(()=>addGoal(role,"二",{4002:1}),/库存 0/);
  closePlayerStore();
  const [first]=listGoals(role);
  removeGoal(other,first.id);
  assert.equal(listGoals(role).length,1);
  removeGoal(role,first.id);
  addGoal(role,"三",{4004:5});
  assert.equal(localFacts(role,"我的目标"),"三");
  assert.equal(localFacts(role,"我的养成目标"),"三");
  addGoal(other,"独立目标");
  eraseRole(role);
  assert.equal(snapshot(role,"Depot"),null);
  assert.ok(!roles().some(r=>r.id===role));
  assert.equal(localFacts(other,"我的目标"),"独立目标");
});

test("saved profile distinguishes alternate operators, unknown values, and pull estimates from history",()=>{
  const role=roleFor("profile");
  const chen={id:"chen",name:"陈",level:10};
  saveScans(role,[box(role,[chen,{id:"chen2",name:"假日威龙陈",level:70}]),
    depot(role,{4002:10,4003:1200,7003:1,7004:1,4004:258})]);
  assert.match(localFacts(role,"我的假日威龙陈几级"),/^假日威龙陈.*等级 70.*潜能 未识别/);
  saveScan(role,box(role,[chen],200));
  assert.match(localFacts(role,"我的假日威龙陈几级"),/未识别到假日威龙陈/);
  assert.match(localFacts(role,"我的陈几级"),/^陈.*等级 10/);
  assert.match(localFacts(role,"我的陈多少级"),/^陈.*等级 10/);
  assert.match(localFacts(role,"我还有多少黄票"),/258 个高级凭证/);
  assert.match(localFacts(role,"我现在有几抽"),/上限折算 54 抽/);
  assert.equal(localFacts(role,"我有多少抽卡记录"),null);
});
