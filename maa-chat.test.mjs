import test from "node:test";
import assert from "node:assert/strict";
import {prepareReadQueries,createChatRunner} from "./maa-chat.mjs";

test("a pending wake blocks duplicate wakes and game execution, not chat proposals",async()=>{
  const result=Promise.withResolvers();
  const calls=[];
  const runner=createChatRunner({},0,(...args)=>{calls.push(args);return result.promise;});
  const waking=runner.wake("Official","PC");
  assert.equal(runner.waking,true);
  assert.match(await runner.wake("Official","PC"),/唤醒正在进行/);
  assert.deepEqual(calls,[["Official","PC"]]);
  const task=runner.propose({steps:[{action:"ReadSanity"}]});
  assert.throws(()=>runner.start(task.id),/正在唤醒/);
  assert.equal(runner.inspect(task.id).status,"ready");
  result.resolve("已完成唤醒");
  assert.equal(await waking,"已完成唤醒");
  assert.equal(runner.waking,false);
  assert.equal((await runner.stop(task.id)).status,"stopped");
});
test("a failed wake releases the game for another command",async()=>{
  let attempts=0;
  const runner=createChatRunner({},0,async()=>{if(++attempts===1)throw Error("超时");return "完成";});
  await assert.rejects(runner.wake("Official","PC"),/超时/);
  assert.equal(runner.waking,false);
  assert.equal(await runner.wake("Official","PC"),"完成");
});

test("mixed reads handle tool metadata and share one depot scan",()=>{
  const {plan,inventory}=prepareReadQueries([
    {action:"InspectMaterial",items:["固源岩","轻锰矿"],refresh:true},
    {action:"ReadSanity"},{action:"ReadSanity"},{action:"InspectMaterial",value:"固源岩"},
    {action:"DepotExport",value:"csv"},{action:"DepotExport",value:"markdown"}
  ]);
  assert.deepEqual(plan.steps,[{action:"ReadSanity"},{action:"Depot"}]);
  assert.deepEqual(inventory,{subjects:["固源岩","轻锰矿"],formats:["csv","markdown"],full:true,fresh:true});
  assert.equal(prepareReadQueries([{action:"InspectMaterial",value:"固源岩"}]).plan,null);
  assert.throws(()=>prepareReadQueries([{action:"LinkStart-Mission"}]),/确认任务/);
});
test("invalid proposals and completed tasks do not evict a pending confirmation",async()=>{
  const runner=createChatRunner({},0),plan={steps:[{action:"ReadSanity"}]};
  const waiting=runner.propose(plan);
  for(let i=0;i<34;i++)await runner.stop(runner.propose(plan).id);
  assert.throws(()=>runner.propose({steps:[]}));
  assert.equal(runner.inspect(waiting.id).status,"ready");
});
