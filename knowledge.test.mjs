import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { searchKnowledge } from "./knowledge.mjs";

async function fixture(t){
  const root=await mkdtemp(path.join(tmpdir(),"closure-kb-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(path.join(root,"docs"));
  return root;
}

test("long paragraphs and adjacent tables keep the actual matched text and source line",async t=>{
  const root=await fixture(t);
  const large="普通内容".repeat(720);
  await writeFile(path.join(root,"docs","long.md"),"# 测试\n"+large+" 命中片段\n\n## 第二段\n"+large+"\n独特词条");
  const [first]=await searchKnowledge("命中片段",{root});
  assert.match(first.content,/命中片段/);
  assert.ok(first.content.length<=2200);
  assert.equal(first.line,2);
  const [second]=await searchKnowledge("独特词条",{root});
  assert.match(second.content,/独特词条/);
  assert.equal(second.line,6);
});

test("full width input matches Latin words in either direction",async t=>{
  const root=await fixture(t);
  await writeFile(path.join(root,"docs","readme.md"),"# 连接\nMAA ＡＤＢ");
  assert.equal((await searchKnowledge("ＭＡＡ",{root})).length,1);
  assert.equal((await searchKnowledge("ADB",{root})).length,1);
});

test("overlapping chunks do not duplicate the end of a long article",async t=>{
  const root=await fixture(t);
  await writeFile(path.join(root,"docs","long.md"),"# 测试\n"+"普通内容".repeat(1150)+" 独特检索");
  assert.equal((await searchKnowledge("独特检索",{root})).length,1);
});

test("local knowledge search ranks MAA protocol sections and returns sources",async()=>{
  const root=await mkdtemp(path.join(tmpdir(),"riic-kb-")),docs=path.join(root,"docs","8-MAA自动化");await mkdir(docs,{recursive:true});
  try{
    await writeFile(path.join(docs,"协议.md"),"# MAA 基建排班协议\n\n## 空数组\n显式空数组表示设施保持原样；缺少设施键使用默认语义。","utf8");
    await writeFile(path.join(docs,"连接.md"),"# MAA 连接\n\n## ADB\n先检查 adb devices。","utf8");
    const [first]=await searchKnowledge("MAA 自定义基建空数组和缺少字段有什么区别",{root});
    assert.equal(first.section,"空数组");assert.match(first.content,/保持原样/);assert.equal(first.source,"docs/8-MAA自动化/协议.md");
  }finally{await rm(root,{recursive:true,force:true});}
});


test("operator nicknames rank their official name and excerpts keep their original line number",async()=>{
  const root=await mkdtemp(path.join(tmpdir(),"closure-kb-")),docs=path.join(root,"docs");
  await mkdir(docs);
  try{
    await writeFile(path.join(docs,"干员.md"),"---\ntitle: 资料\n---\n# 罗德岛\n\n## 闪灵\n\n闪灵的基建技能见下表。\n\n## 桑葚\n桑葚的基建技能见下表。");
    const [result]=await searchKnowledge("闪羊羊基建技能",{root});
    assert.equal(result.section,"闪灵");
    assert.equal(result.line,8);
    assert.equal(result.content.split("\n")[0],"闪灵的基建技能见下表。");
  }finally{await rm(root,{recursive:true,force:true});}
});

test("knowledge index refreshes changed and removed documents without a process restart",async t=>{
  t.mock.timers.enable({apis:["Date"],now:new Date("2026-01-01")});
  const root=await mkdtemp(path.join(tmpdir(),"closure-kb-")),docs=path.join(root,"docs"),file=path.join(docs,"指南.md");
  await mkdir(docs);
  try{
    await writeFile(file,"# 配置\n版本 Alpha");
    assert.match((await searchKnowledge("Alpha",{root}))[0].content,/Alpha/);
    await writeFile(file,"# 配置\n新的版本 Bravo");
    t.mock.timers.tick(16000);
    const [first,second]=await Promise.all([searchKnowledge("Bravo",{root}),searchKnowledge("Alpha",{root})]);
    assert.match(first[0].content,/Bravo/);
    assert.deepEqual(second,[]);
    await rm(file);
    t.mock.timers.tick(16000);
    assert.deepEqual(await searchKnowledge("Bravo",{root}),[]);
  }finally{await rm(root,{recursive:true,force:true});}
});
