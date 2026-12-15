import assert from "node:assert/strict";
import test from "node:test";
import { createMaaBridge } from "./maa-bridge.mjs";

function setup(t){
  t.mock.timers.enable({apis:["Date"],now:new Date("2026-01-01")});
  const bridge=createMaaBridge();
  const poll=(device="a")=>bridge.poll({device}).tasks;
  const queue=(type="LinkStart-Base")=>bridge.enqueue({type}).id;
  const report=(task,status="SUCCESS",device="a",payload="")=>bridge.report({task,status,device,payload});
  const job=id=>bridge.state().jobs.find(j=>j.id===id);
  poll();
  return {bridge,poll,queue,report,job};
}

test("same-device polls reuse task ids until a matching final report",t=>{
  const {bridge,poll,queue,report,job}=setup(t);
  const id=queue();
  const issued=[{id,type:"LinkStart-Base",params:""}];
  assert.deepEqual(poll(),issued);
  assert.deepEqual(poll("b"),[]);
  report(id,"SUCCESS","b");
  assert.deepEqual(poll(),issued);
  t.mock.timers.tick(30000);
  assert.equal(bridge.state().online,false);
  assert.deepEqual(poll(),issued);
  report(id);
  report(id,"FAILED");
  assert.equal(job(id).status,"SUCCESS");
  assert.deepEqual(poll(),[]);
});

test("a new device can take over only after expiry, without old work or screenshots",t=>{
  const {bridge,poll,queue,report,job}=setup(t);
  const image=queue("CaptureImage");
  const sent=queue();
  poll();
  report(image,"SUCCESS","a","iVBORw0KGgo=");
  assert.equal(bridge.state().imageId,image);
  const waiting=queue();
  t.mock.timers.tick(29999);
  assert.deepEqual(poll("b"),[]);
  assert.equal(bridge.state().device,"a");
  t.mock.timers.tick(1);
  assert.deepEqual(poll("b"),[]);
  assert.equal(bridge.state().device,"b");
  assert.equal(bridge.image(),undefined);
  assert.equal(bridge.state().imageId,undefined);
  report(sent,"SUCCESS","a");
  report(sent,"SUCCESS","b");
  for(const id of [waiting,sent])assert.equal(job(id).status,"已失效");
  const fresh=queue();
  assert.deepEqual(poll("b").map(task=>task.id),[fresh]);
  t.mock.timers.tick(30000);
  assert.deepEqual(poll(),[]);
});

test("cancellation is idempotent and drops obsolete queued stops when a receipt wins",t=>{
  const {bridge,poll,queue,report,job}=setup(t);
  const waiting=queue();
  bridge.cancel(waiting);
  assert.deepEqual(poll(),[]);
  const id=queue();
  poll();
  bridge.cancel(id);
  bridge.cancel(id);
  assert.equal(bridge.state().jobs.filter(j=>j.type==="StopTask").length,1);
  report(id);
  assert.equal(job(id).status,"SUCCESS");
  assert.deepEqual(poll(),[]);
});

test("stop receipt alone never claims task completion, a late real result wins",t=>{
  const {bridge,poll,queue,report,job}=setup(t);
  for(const status of ["SUCCESS","FAILED"]){
    const id=queue();
    poll();
    bridge.cancel(id);
    const [stop]=poll();
    assert.equal(stop.type,"StopTask");
    assert.deepEqual(poll(),[stop]);
    report(stop.id,status);
    assert.equal(job(id).status,"结果未知");
    assert.match(job(id).note,status==="SUCCESS"?/成功/:/失败/);
    report(id,"FAILED");
    assert.equal(job(id).status,"FAILED");
    assert.equal(job(id).note,"");
    assert.deepEqual(poll(),[]);
  }
});

test("no delayed stop or replay after cancelling a disconnected task",t=>{
  const {bridge,poll,queue,report,job}=setup(t);
  const id=queue();
  poll();
  t.mock.timers.tick(31000);
  bridge.cancel(id);
  assert.equal(job(id).status,"结果未知");
  assert.deepEqual(poll(),[]);
  report(id);
  assert.equal(job(id).status,"SUCCESS");
});

test("cancel still works at capacity and never evicts other active jobs",t=>{
  const {bridge,poll,queue,report}=setup(t);
  const ids=Array.from({length:80},()=>queue());
  assert.throws(()=>queue(),/队列已满/);
  poll();
  const target=ids.pop();
  bridge.cancel(target);
  const tasks=poll();
  assert.deepEqual(tasks.filter(j=>j.type!=="StopTask").map(j=>j.id),ids);
  const stop=tasks.find(j=>j.type==="StopTask");
  report(stop.id);
  queue();
  assert.equal(bridge.state().jobs.length,80);
});

test("more than one queue worth of interrupted tasks can be recycled",t=>{
  const {bridge,poll,queue,report}=setup(t);
  for(let i=0;i<110;i++){
    const id=queue();
    poll();
    bridge.cancel(id);
    const [stop]=poll();
    report(stop.id);
  }
  assert.ok(bridge.state().jobs.length<=80);
  assert.deepEqual(poll(),[]);
});

test("full queue cancellation retracts a pending stop even after the original slot was reused",t=>{
  const {bridge,poll,queue,report}=setup(t);
  const ids=Array.from({length:80},()=>queue());
  poll();
  const target=ids.pop();
  bridge.cancel(target);
  report(target,"SUCCESS","b");
  assert.equal(bridge.state().jobs[0].type,"StopTask");
  report(target);
  const next=queue();
  assert.deepEqual(poll().map(j=>j.id),[...ids,next]);
});

test("replacing a disconnected device frees a full queue without dispatching stale work",t=>{
  const {poll,queue}=setup(t);
  for(let i=0;i<80;i++)queue();
  t.mock.timers.tick(30000);
  assert.deepEqual(poll("b"),[]);
  const id=queue();
  assert.deepEqual(poll("b"),[{id,type:"LinkStart-Base",params:""}]);
});
