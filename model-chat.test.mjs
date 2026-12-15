import assert from "node:assert/strict";
import test from "node:test";
import { MockLanguageModelV4 } from "ai/test";
import { isExplicitMumuOnlyLaunch, isExplicitMumuLaunch } from "./assistant.mjs";
import { modelHistory } from "./chat-context.mjs";

test("questions about launching a client never grant access to a launch tool",()=>{
  for(const message of ["为什么打开MuMu后卡顿","MuMu打开明日方舟时报错","明日方舟打开了吗","如果打开明日方舟会怎样","打开明日方舟？"]){
    for(const check of [isExplicitLaunch,isExplicitMumuLaunch,isExplicitMumuOnlyLaunch])assert.equal(check(message),false,message);
  }
  assert.equal(isExplicitMumuLaunch("用 MuMu 模拟器打开明日方舟"),true);
});
test("model text and history omit hidden content and unexpected fields",()=>{
  assert.equal(cleanDisplayText("<think>hidden</think>**回答**"),"回答");
  assert.doesNotMatch(cleanDisplayText('[system] private'),/private/);
  const entry={role:"user",content:"测".repeat(1997)+"🐈abc",metadata:"private"};
  const history=modelHistory([...Array(15).fill(entry),{role:"system",content:"no"}]);
  assert.equal(history.length,11);
  assert.deepEqual(history[0],{role:"user",content:"测".repeat(1997)+"…"});
});
import { chatWithModel, cleanDisplayText, groundedActionReply, isExplicitLaunch, isExplicitMaaLaunch } from "./assistant.mjs";

test("launch tool is available only for an explicit current command", () => {
  assert.equal(isExplicitLaunch("打开明日方舟"), true);
  assert.equal(isExplicitLaunch("怎么打开明日方舟"), false);
  assert.equal(isExplicitLaunch("先别打开游戏"), false);
  assert.equal(isExplicitMaaLaunch("启动 MAA"),true);
  assert.equal(isExplicitMaaLaunch("怎么打开 MAA"),false);
  assert.equal(isExplicitMaaLaunch("先别打开 MAA"),false);
});

test("action replies are grounded in tool results instead of model wording",()=>{
  assert.equal(groundedActionReply([{tool:"open_mumu",result:{status:"running"}}]),"博士，看到 MuMu 模拟器已经启动啦。");
  assert.equal(groundedActionReply([{tool:"open_arknights",result:{status:"launch_requested"}}]),"博士，已发送明日方舟启动请求。");
  assert.equal(groundedActionReply([{tool:"lookup_base_skills",result:{}}]),null);
});
test("display text removes markdown bold markers",()=>{assert.equal(cleanDisplayText("**前端**在 `apps/arknights`"),"前端在 `apps/arknights`");});

test("model mode calls the local skill tool and reports its trace", async () => {
  let calls = 0;
  const model = new MockLanguageModelV4({ doGenerate: async () => {
    calls++;
    if (calls === 1) return {
      content:[{ type:"tool-call", toolCallId:"lookup-1", toolName:"lookup_base_skills", input:'{"name":"阿米娅"}' }],
      finishReason:{unified:"tool-calls",raw:"tool_calls"}, usage:{inputTokens:{total:10},outputTokens:{total:4}}, warnings:[],
    };
    return {
      content:[{ type:"text", text:"阿米娅精二解锁小提琴独奏。" }],
      finishReason:{unified:"stop",raw:"stop"}, usage:{inputTokens:{total:20},outputTokens:{total:8}}, warnings:[],
    };
  }});
  const result = await chatWithModel({ model, messages:[{role:"user",content:"阿米娅精二才解锁哪个基建技能？"}] });
  assert.equal(result.text, "阿米娅精二解锁小提琴独奏。");
  assert.deepEqual(result.tools, ["lookup_base_skills"]);
  assert.match(JSON.stringify(result.toolResults), /小提琴独奏/);
  assert.equal(result.operators[0].name,"阿米娅");
  assert.match(result.operators[0].portrait,/operator-portrait/);
});
