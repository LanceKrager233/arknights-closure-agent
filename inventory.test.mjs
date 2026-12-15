import assert from "node:assert/strict";
import test from "node:test";
import aliases from "./data/material-aliases.json" with {type:"json"};
import {materialId,mergeInventoryRequest,parseInventoryRequest,readInventory} from "./inventory.mjs";

test("every listed material nickname resolves to the correct inventory rows",()=>{
  for(const [alias,targets] of Object.entries(aliases)){
    const names=[targets].flat(),data=Object.fromEntries(names.map((name,i)=>[materialId(name),i]));
    for(const question of ["我还有多少"+alias,alias+"还有多少？"]){
      const query=parseInventoryRequest(question);
      assert.ok(query,question);
      const report=readInventory(query,{at:1700000000000,data});
      assert.deepEqual(report.rows.map(r=>r.id),names.map(materialId),question);
      assert.deepEqual(report.rows.map(r=>r.count),names.map((_,i)=>i),question);
    }
  }
});

test("conversation reuses the previous materials, distinguishes missing from zero, exports just the requested rows",()=>{
  const rock="固源岩",manganese="轻锰矿";
  const context={recent:[rock,manganese],last:[manganese],full:false};
  const scan={observed:1700000000000,data:{[materialId(rock)]:0,[materialId("扭转醇")]:92}};
  assert.deepEqual(parseInventoryRequest("那紫薯呢",{recent:[rock]}).subjects,[manganese]);
  assert.deepEqual(parseInventoryRequest("重新扫一下",context).subjects,[manganese]);
  const comparison=readInventory(parseInventoryRequest("把刚才这两样导出成表格",context),scan);
  assert.deepEqual(comparison.rows.map(r=>r.count),[0,null]);
  const csv=comparison.exportFiles.csv;
  assert.equal(csv.charCodeAt(0),0xfeff);
  assert.match(csv,/"固源岩",0\r\n/);
  assert.match(csv,/"轻锰矿",$/);
  assert.doesNotMatch(csv,/扭转醇/);
  const full=readInventory(parseInventoryRequest("把仓库导出成表格",context),scan);
  assert.deepEqual(full.inventory,scan.data);
  assert.match(full.exportFiles.csv,/扭转醇/);
  assert.equal(parseInventoryRequest("那紫薯呢"),null);
  assert.equal(parseInventoryRequest("先别查我还有多少土",context),null);
});

test("pending scans merge multiple questions without duplicating materials",()=>{
  const one=parseInventoryRequest("我还有多少土");
  const two=parseInventoryRequest("我还有多少土和紫薯");
  const merged=mergeInventoryRequest(one,two);
  assert.deepEqual(merged.subjects,["固源岩","轻锰矿"]);
  assert.equal(mergeInventoryRequest(merged,parseInventoryRequest("重新扫仓库")).fresh,true);
});

test("same-name event currencies stay distinct and cannot be guessed for spending",()=>{
  const name="寻访数据契约",query=parseInventoryRequest("我有多少"+name);
  const data={LMTGS_COIN_4101:0,LMTGS_COIN_4401:70};
  assert.throws(()=>materialId(name),/编号/);
  const report=readInventory(query,{at:1,data});
  assert.deepEqual(report.rows.map(r=>[r.id,r.count]),Object.entries(data));
  assert.ok(report.rows.every(row=>row.name.includes(row.id)));
  assert.match(readInventory(query,{at:1,data:{}}).text,/没有读到/);
  assert.match(readInventory(query,{at:1,data:{LMTGS_COIN_4101:0}}).text,/0 个寻访数据契约/);
});

test("follow-up exports honor the previous selection across CSV, Markdown and both planner formats",()=>{
  const context={recent:["固源岩","轻锰矿","黄票"],last:["轻锰矿","黄票"],full:false};
  const scan={at:1,data:{[materialId("固源岩")]:32,4004:0}};
  const run=message=>readInventory(parseInventoryRequest(message,context),scan).exportFiles;
  const csv=run("导出成表格").csv;
  assert.match(csv,/轻锰矿/);
  assert.match(csv,/高级凭证/);
  assert.doesNotMatch(csv,/固源岩/);
  assert.doesNotMatch(run("导出md").markdown,/固源岩/);
  assert.deepEqual(JSON.parse(run("这两样导出为明日方舟工具箱").lolicon),{4004:0});
  assert.deepEqual(JSON.parse(run("导出ArkPlanner").arkplanner).items,[{id:"4004",name:"高级凭证",have:0}]);
  assert.deepEqual(JSON.parse(run("导出仓库lolicon").lolicon),scan.data);
});

test("joining a full inventory lookup to pending exports never broadens the selected files",()=>{
  const selected=name=>({last:[name],recent:[name],full:false});
  const query=[parseInventoryRequest("导出csv",selected("黄票")),parseInventoryRequest("重新扫仓库"),
    parseInventoryRequest("导出md",selected("合成玉"))].reduce(mergeInventoryRequest);
  const scan={at:1,data:{4004:1,4003:2,4002:3}};
  const result=readInventory(query,scan);
  assert.deepEqual(result.inventory,scan.data);
  assert.match(result.exportFiles.csv,/高级凭证/);
  assert.doesNotMatch(result.exportFiles.csv,/合成玉|至纯源石/);
  assert.match(result.exportFiles.markdown,/合成玉/);
  assert.doesNotMatch(result.exportFiles.markdown,/高级凭证|至纯源石/);
});
