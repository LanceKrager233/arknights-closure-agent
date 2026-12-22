import test from "node:test";
import assert from "node:assert/strict";
import protocol from "./riic-schedule.cjs";
import {preparePlan} from "./maa-chat.mjs";

function fixture(){
  const doc={plans:["阿米娅","能天使"].map(name=>({rooms:{control:[{operators:[name]}],dormitory:[],hire:[{skip:true}]}}))};
  const info={boxSource:"maa",operbox:[{name:"阿米娅"}],layout:{rooms:[{}]},rotationProfile:{},expiresAt:"2099-01-01",presetLabel:"243"};
  const submitted=[];
  const web={getURL:()=>"https://riic.autos/skills",executeJavaScript:async code=>{
    if(code.includes("function readInputs"))return structuredClone(info);
    const [route]=JSON.parse(code.split(")(...").at(-1).slice(0,-1));
    if(route==="health")return {data:{plannerReady:true,taskQueue:{enabled:true}}};
    if(route==="tasks")return {data:{status:"done",result:{schedule:{shifts:[{rooms:[]}]}}}};
    if(route==="schedule/export")return {data:{maa_document:doc}};
    throw Error(route);
  }};
  const run=protocol.scheduleController(web,async data=>{submitted.push(data);return {job:{status:"running"}}});
  return {run,info,doc,submitted};
}

test("RIIC only dispatches the explicitly confirmed shift once and keeps the exported rooms intact",async()=>{
  const {run,submitted,doc}=fixture();
  const context={thread:"one",role:"doctor"};
  const {token}=await run({...context,action:"schedule"});
  const confirm={...context,token,action:"dispatch",shift:1};
  await assert.rejects(run({...confirm,role:"other"}));
  await assert.rejects(run({...confirm,thread:"two"}));
  await assert.rejects(run({...confirm,shift:5}));
  assert.equal(submitted.length,0);
  const attempts=await Promise.allSettled([run(confirm),run(confirm)]);
  assert.equal(attempts.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(submitted.length,1);
  assert.deepEqual(submitted[0].document,doc);
  const options=protocol.shiftOptions(doc,submitted[0].index);
  assert.deepEqual(options,{mode:10000,facility:["Control"],plan_index:1});
  assert.equal(preparePlan({steps:[{action:"Infrast",optionsJson:JSON.stringify(options)}]}).steps.length,1);
});

test("RIIC rejects modified input, changed exports and cancelled proposals",async()=>{
  const {run,info,doc,submitted}=fixture();
  const {token}=await run({thread:"a",action:"schedule"});
  const confirm={thread:"a",token,action:"dispatch",shift:0};
  info.presetLabel="changed";
  await assert.rejects(run(confirm),/布局/);
  info.presetLabel="243";
  doc.plans.reverse();
  await assert.rejects(run(confirm),/班表/);
  await run({...confirm,action:"discard"});
  await assert.rejects(run(confirm),/失效/);
  assert.equal(submitted.length,0);
});

test("personal queue polls the submitted task, exports only a complete schedule and preserves empty slots",async()=>{
  const {solve}=await import("./riic-solver.cjs");
  const routes=[];
  const doc={plans:[{rooms:{}}]};
  const result=await solve({boxSource:"maa",operbox:[{name:"阿米娅"}]},async(route,payload)=>{
    routes.push(route);
    if(route==="health")return {plannerReady:true,taskQueue:{enabled:true,ready:true}};
    if(route==="tasks")return {status:"pending",taskId:"test"};
    if(route==="tasks/test")return {status:"done",result:{schedule:{execution_complete:true,shifts:[{rooms:[{slots:[null,"阿米娅"]}]}]}}};
    assert.deepEqual(payload.shifts[0].rooms[0].slots,[null,"阿米娅"]);
    return {maa_document:doc};
  });
  assert.deepEqual(routes,["health","tasks","tasks/test","schedule/export"]);
  assert.equal(result,doc);
});
