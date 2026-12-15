import assert from "node:assert/strict";
import test from "node:test";
import {mkdtemp,mkdir,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {projectSearchTool,searchProject} from "./project-search.mjs";

test("project search finds source with line numbers and excludes env secrets",async()=>{const root=await mkdtemp(path.join(tmpdir(),"riic-project-"));try{await mkdir(path.join(root,"apps","arknights"),{recursive:true});await writeFile(path.join(root,"apps","arknights","planner.ts"),"export const plannerReady = true;\n");await writeFile(path.join(root,".env.local"),"PLANNER_SECRET=plannerReady\n");const result=await searchProject("plannerReady",{root});assert.match(result.matches,/planner\.ts:1:/);assert.doesNotMatch(result.matches,/\.env/);}finally{await rm(root,{recursive:true,force:true});}});

async function fixture(t){
  const root=await mkdtemp(path.join(tmpdir(),"riic-project-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}

test("source search honors ignore files and omits RIIC private data even outside git",async t=>{
  const root=await fixture(t);
  await writeFile(path.join(root,".gitignore"),"ignored/\n");
  await writeFile(path.join(root,"source.py"),"indexedMarker = True\n");
  for(const name of ["ignored/custom.md",".tmp/local.json","server/storage/profile.json",
        "server/feedback/item.json","bin/data/db.json","bin/infra-cli.json","test-results/debug.md",
        "Credentials.json","secret.json","cookies.json","docs/internal/note.md","AGENTS.md",
        "work/local.json","outputs/snapshot.json","logs/debug.json","user-data/box.json","Box.json"]){
    const file=path.join(root,name);
    await mkdir(path.dirname(file),{recursive:true});
    await writeFile(file,"indexedMarker forbidden\n");
  }
  const {matches}=await searchProject("indexedMarker",{root});
  assert.match(matches,/source\.py:1:/);
  assert.doesNotMatch(matches,/forbidden/);
});

test("models receive relative source names only",async t=>{
  const root=await fixture(t);
  await writeFile(path.join(root,"desk.html"),"<div>plannerReady</div>");
  const result=await projectSearchTool(root).execute({query:"plannerReady"});
  assert.match(result.matches,/desk\.html:1:/);
  assert.ok(!Object.values(result).includes(root));
});

test("project search supports two-letter acronyms and respects cancellation",async t=>{
  const root=await fixture(t);
  await writeFile(path.join(root,"ui.ts"),"const UI = true;");
  assert.match((await searchProject("ＵＩ",{root})).matches,/ui\.ts:1:/);
  await assert.rejects(searchProject("UI",{root,signal:AbortSignal.abort()}),{name:"AbortError"});
});

test("large search output truncates in UTF-8 bytes without losing all hits",async t=>{
  const root=await fixture(t);
  const line="plannerReady "+"材".repeat(300)+"\n";
  for(let i=0;i<120;i++)await writeFile(path.join(root,i+".ts"),line.repeat(12));
  const result=await searchProject("plannerReady",{root,maxBytes:201});
  assert.equal(result.truncated,true);
  assert.match(result.matches,/plannerReady/);
  assert.ok(Buffer.byteLength(result.matches)<=201);
  assert.doesNotMatch(result.matches,/�/);
});
