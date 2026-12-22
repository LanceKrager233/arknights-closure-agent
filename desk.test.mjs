import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("desktop API in an isolated profile", {timeout:30000}, async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),"closure-api-"));
  const docs=path.join(dir,"docs");
  await mkdir(docs);
  await writeFile(path.join(docs,"protocol.md"),"# MAA 排班协议\n## 自定义基建\n空数组和缺少字段的区别。");
  const child=spawn(process.execPath,[fileURLToPath(new URL("./desk.mjs",import.meta.url))],{
    env:{...process.env,LOCALAPPDATA:dir,RIIC_BUTLER_KB_DIR:dir,RIIC_BUTLER_PORT:"0"},
    windowsHide:true,stdio:["ignore","pipe","inherit"]
  });
  const exited=once(child,"exit");
  t.after(async()=>{
    child.kill();await exited;
    await rm(dir,{recursive:true,force:true,maxRetries:3});
  });
  const output=createInterface({input:child.stdout});
  let origin;
  for await(const line of output){
    if(/^http:\/\/127\.0\.0\.1:\d+$/.test(line)){origin=line;break;}
  }
  assert.ok(origin,"server failed to start");
  function post(route,data,method="POST"){
    return fetch(origin+route,{method,headers:{origin,"content-type":"application/json; charset=utf-8"},body:JSON.stringify(data)});
  }
  const chat=data=>post("/chat",data);
  await t.test("Heybox preview, role-bound import, idempotency, chat and clear",async()=>{
    const create=async(uid,game="arknights")=>(await (await post("/player",{action:"addRole",game,server:"Official",uid})).json()).value.id;
    const role=await create("123456"),other=await create("654321"),endfield=await create("123456","endfield");
    const api=async(action,args={},status=200)=>{
      const r=await post("/gacha",{action,role,...args});
      assert.equal(r.status,status);
      assert.equal(r.headers.get("cache-control"),"no-store");
      return (await r.json()).value;
    };
    const input={info:{uid:"123456"},data:{1712345678:{p:"标准寻访",c:[["能天使",5,true],["芬",2,false],["芬",2,false]]}}};
    await api("preview",{role:other,input},400);
    await api("preview",{role:endfield,input},400);
    await api("preview",{url:"http://localhost/test"},400);
    const first=await api("preview",{input});
    assert.equal(first.added,3);assert.equal(first.six,1);
    assert.deepEqual(await api("records"),[]);
    await api("commit",{role:other,token:first.token},400);
    await api("commit",{token:first.token});
    await api("commit",{token:first.token},400);
    const duplicate=await api("preview",{input});
    assert.equal(duplicate.duplicates,3);
    assert.equal(duplicate.token,undefined);
    input.data[1712345690]={p:"中坚寻访",c:[["银灰",5,false]]};
    const next=await api("preview",{input});
    assert.equal(next.added,1);
    await api("commit",{token:next.token});
    input.data[1712345678].c[0][0]="银灰";
    await api("preview",{input},400);
    assert.deepEqual((await api("records")).map(r=>r.name),["能天使","芬","芬","银灰"]);
    assert.deepEqual(await api("records",{role:other}),[]);
    const reply=await (await chat({role,mode:"model",message:"分析我的抽卡记录"})).json();
    assert.match(reply.text,/共 4 抽/);
    assert.match(reply.text,/50\.00%/);
    assert.equal(reply.action,"gacha_details");
    const scoped=await (await chat({role,message:"标准寻访的六星率"})).json();
    assert.match(scoped.text,/33\.33%/);
    const missing=await (await chat({role,message:"联合行动的六星率"})).json();
    assert.match(missing.text,/没有「联合行动」/);
    const ranking=await (await chat({role,message:"查看六星排行"})).json();
    assert.match(ranking.text,/能天使 × 1/);
    assert.deepEqual(await api("clear"),{removed:4});
    assert.deepEqual(await api("records"),[]);
    assert.equal((await (await chat({message:"导入小黑盒抽卡记录"})).json()).action,"gacha");
  });
  await t.test("local protocol shortcut uses the KB, not the operator 空",async()=>{
    const r=await chat({message:"MAA 自定义基建里，空数组和缺少字段有什么区别？"});
    assert.equal(r.headers.get("cache-control"),"no-store");
    assert.equal((await r.json()).sources[0].title,"MAA 排班协议");
    assert.equal((await (await chat({message:"空的基建技能"})).json()).operators[0].name,"空");
    assert.equal((await (await chat({message:"看看今年的更新"})).json()).source,"本地指令");
    assert.equal((await chat({message:"我的".repeat(240)+"问题"})).status,200);
  });
  await t.test("a full context fits and both games report missing model settings",async()=>{
    const history=Array.from({length:12},()=>({role:"assistant",content:"测".repeat(2000)}));
    for(const game of ["endfield","arknights"]){
      const r=await chat({game,mode:"model",message:"你好",history});
      assert.equal(r.status,400);
      assert.equal((await r.json()).source,"模型设置");
    }
    const oversized=await chat({message:"你好",extra:"测".repeat(60000)});
    assert.equal(oversized.status,413);
    assert.match((await oversized.json()).text,/过长/);
    assert.equal((await chat(null)).status,400);
    assert.equal((await post("/chat",{message:"你好"},"DELETE")).status,405);
  });
  await t.test("Endfield room questions include only matching skills",async()=>{
    const ask=async message=>(await (await chat({game:"endfield",message})).json()).text;
    const room=await ask("谁适合总控中枢？");
    assert.match(room,/黎风/);
    assert.doesNotMatch(room,/会客室/);
    assert.match(await ask("会客室"),/线索/);
    assert.match(await ask("工业零点一是几星武器？"),/4 星/);
  });
  await t.test("catalog revalidates without caching personal data",async()=>{
    const r=await fetch(origin+"/skill-catalog");
    assert.equal(r.headers.get("content-encoding"),"gzip");
    assert.ok((await r.json()).operators.length>100);
    const cached=await fetch(origin+"/skill-catalog",{headers:{"If-None-Match":r.headers.get("etag")}});
    assert.equal(cached.status,304);
    assert.equal((await fetch(origin+"/model-settings")).headers.get("cache-control"),"no-store");
  });
  await t.test("explicit model-mode MAA commands prepare locally and remain cancellable",async()=>{
    for(const endpoint of ["/chat","/chat/stream"]){
      const response=await post(endpoint,{mode:"model",message:"刷一遍1-7"});
      assert.equal(response.status,200);
      const {job}=await response.json();
      assert.equal(job.status,"ready");
      assert.match(job.summary,/1-7/);
      const cancelled=await post(endpoint,{mode:"model",message:"取消",chatJob:job.id});
      assert.equal((await cancelled.json()).job.status,"stopped");
    }
  });
  await t.test("a pending plan cannot be reused by another account or after deletion",async()=>{
    const create=async uid=>(await (await post("/player",{action:"addRole",game:"arknights",server:"Official",uid})).json()).value.id;
    const role=await create("test-1"),other=await create("test-2");
    const {job}=await (await chat({role,message:"领取奖励"})).json();
    assert.equal(job.status,"ready");
    // Only request status here, never dispatch a task from an integration test.
    assert.equal((await chat({role:other,chatJob:job.id,message:"进度"})).status,409);
    assert.equal((await (await chat({role,chatJob:job.id,message:"取消"})).json()).job.status,"stopped");
    await post("/player",{action:"eraseRole",role});
    assert.equal((await chat({role,message:"你好"})).status,409);
  });
});
