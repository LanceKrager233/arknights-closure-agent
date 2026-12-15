import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,readFile,readdir,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createMaaConnection,writeEndpoints} from "./maa-connection.mjs";

function simulatedConnection(t, overrides={}){
  let timer,attempts=0,starts=0;
  t.mock.method(globalThis,"setInterval",callback=>(timer={callback}));
  t.mock.method(globalThis,"clearInterval",handle=>{if(handle===timer)timer=undefined;});
  const connection=createMaaConnection({
    async command(){
      if(++attempts===1)throw Object.assign(new Error(),{code:13});
    },
    exited:async()=>true,
    start:async()=>{starts++;return {message:"started"};},
    ...overrides,
  });
  return {...connection,attempts:()=>attempts,starts:()=>starts,timer:()=>timer};
}

test("a successful manual retry cancels a pending or in-flight exit check",async t=>{
  const probe=Promise.withResolvers();
  const c=simulatedConnection(t,{exited:()=>probe.promise});
  assert.match((await c.connectMaa(5218)).message,/等待 MAA 退出/);
  const check=c.timer().callback();
  const retry=c.connectMaa(5218);
  assert.equal(c.connectMaa(5218),retry);
  await retry;
  probe.resolve(true);
  await check;
  assert.equal(c.timer(),undefined);
  assert.equal(c.attempts(),2);
  assert.equal(c.starts(),0);
  assert.match(c.connectionNote(),/等待轮询/);
});

test("an accepted MAA poll suppresses any later automatic relaunch",async t=>{
  const c=simulatedConnection(t);
  await c.connectMaa(5218);
  const old=c.timer();
  c.maaConnected();
  await old.callback();
  assert.equal(c.attempts(),1);
  assert.equal(c.timer(),undefined);
  assert.equal(c.connectionNote(),"");
});

test("the requested automatic reconnect after MAA exits runs once",async t=>{
  let calls=0;
  const c=simulatedConnection(t,{
    async command(){throw Object.assign(new Error(),{code:++calls===1?13:10});},
  });
  await c.connectMaa(5218);
  const old=c.timer();
  await old.callback();
  await old.callback();
  assert.equal(c.starts(),1);
  assert.equal(c.timer(),undefined);
  assert.equal(c.connectionNote(),"started");
});

async function profile(t) {
  const dir=await mkdtemp(join(tmpdir(),"riic-endpoints-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,"gui.new.json");
  const remote={RemoteControlDeviceIdentity:"device",other:42};
  const config={Current:"active",Configurations:{active:{Gui:{RemoteControl:remote}},other:{keep:true}}};
  await writeFile(file,"\uFEFF"+JSON.stringify(config));
  return {dir,file,config,remote};
}

test("only the active MAA profile receives the two protected local endpoints",async t=>{
  const {file,config,remote}=await profile(t);
  await writeEndpoints(file,5218,async value=>"test:"+value);
  remote.RemoteControlGetTaskEndpointUri="test:http://127.0.0.1:5218/maa/poll";
  remote.RemoteControlReportStatusUri="test:http://127.0.0.1:5218/maa/report";
  const data=await readFile(file,"utf8");
  assert.equal(data[0],"\uFEFF");
  assert.deepEqual(JSON.parse(data.slice(1)),config);
});

test("invalid ports and concurrent MAA config changes cannot overwrite a profile",async t=>{
  const {dir,file}=await profile(t);
  await assert.rejects(writeEndpoints(file,65536,async()=>assert.fail()),/端口/);
  await assert.rejects(writeEndpoints(file,5218,async value=>{
    await writeFile(file,"{}");
    return "test:"+value;
  }),/已变更/);
  assert.equal(await readFile(file,"utf8"),"{}");
  assert.deepEqual(await readdir(dir),["gui.new.json"]);
});
