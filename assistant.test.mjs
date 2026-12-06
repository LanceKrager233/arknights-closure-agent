import assert from "node:assert/strict";
import test from "node:test";
import {makeAssistant} from "./assistant.mjs";
test("chat routes skill lookup, explicit launch, and ambiguous requests separately",async()=>{
  let launches=0,maaLaunches=0;
  const assistant=makeAssistant({execute:async()=>{launches++;}},{execute:async()=>{maaLaunches++;}});
  async function say(message){const run=await assistant.createRun();const r=await run.start({inputData:{message}});assert.equal(r.status,"success");return r.result;}
  assert.match((await say("查阿米娅的基建技能")).text,/精2/);
  await say("不要打开明日方舟");
  assert.equal(launches,0);
  assert.equal((await say("帮我打开明日方舟")).source,"本机游戏启动器");
  assert.equal(launches,1);
  assert.equal((await say("启动官方明日方舟")).source,"本机游戏启动器");
  assert.equal(launches,2);
  await say("怎么打开 MAA"); await say("先别打开 MAA"); assert.equal(maaLaunches,0);
  assert.equal((await say("打开 MAA")).source,"本机 MAA");assert.equal(maaLaunches,1);
});
test("routes an explicit MuMu Arknights request to the MuMu tool",async()=>{let launches=0;const assistant=makeAssistant({execute:async()=>{}},{execute:async()=>{}},{execute:async()=>{launches++;return{status:"launch_requested"};}});for(const message of ["帮我启动MuMu模拟器里面的明日方舟","帮我启动 MuMu 模拟器里面的明日方舟"]){const run=await assistant.createRun();const result=await run.start({inputData:{message}});assert.equal(result.status,"success");assert.equal(result.result.source,"MuMu 模拟器");}assert.equal(launches,2);});
test("routes a MuMu-only request to the player tool",async()=>{let launches=0;const assistant=makeAssistant({execute:async()=>{}},{execute:async()=>{}},{execute:async()=>{}},{execute:async()=>{launches++;return{status:"launch_requested"};}});const run=await assistant.createRun();const result=await run.start({inputData:{message:"启动mumu模拟器"}});assert.equal(result.status,"success");assert.equal(launches,1);});

test("asks which client to use when no game entry is configured",async()=>{
  const assistant=makeAssistant({execute:async()=>({status:"needs_client_choice"})},{execute:async()=>{}});
  const run=await assistant.createRun();const result=await run.start({inputData:{message:"打开明日方舟"}});
  assert.equal(result.status,"success");assert.equal(result.result.action,"choose_game_client");assert.match(result.result.text,/官方 PC 端.*模拟器/);
});
