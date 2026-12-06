import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { searchKnowledge } from "./knowledge.mjs";

test("local knowledge search ranks MAA protocol sections and returns sources",async()=>{
  const root=await mkdtemp(path.join(tmpdir(),"riic-kb-")),docs=path.join(root,"docs","8-MAA自动化");await mkdir(docs,{recursive:true});
  try{
    await writeFile(path.join(docs,"协议.md"),"# MAA 基建排班协议\n\n## 空数组\n显式空数组表示设施保持原样；缺少设施键使用默认语义。","utf8");
    await writeFile(path.join(docs,"连接.md"),"# MAA 连接\n\n## ADB\n先检查 adb devices。","utf8");
    const [first]=await searchKnowledge("MAA 自定义基建空数组和缺少字段有什么区别",{root});
    assert.equal(first.section,"空数组");assert.match(first.content,/保持原样/);assert.equal(first.source,"docs/8-MAA自动化/协议.md");
  }finally{await rm(root,{recursive:true,force:true});}
});

