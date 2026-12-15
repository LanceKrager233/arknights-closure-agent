import test from "node:test";
import assert from "node:assert/strict";
import {mkdir,mkdtemp,writeFile,rm} from "node:fs/promises";
import {writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {checkedMaaEntry,findMaaEntry,maaTool,readMaaEntry,saveMaaEntry} from "./desktop-maa.mjs";

test("a manual selection made during MAA discovery wins", {skip:process.platform!=="win32"}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),"riic-maa-concurrent-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const config=join(dir,"maa.json");
  const entry=join(dir,"selected.lnk");
  await writeFile(entry,"");
  await writeFile(join(dir,"MAA.exe"),"");
  function* roots(){
    writeFileSync(config,JSON.stringify({entry}));
    yield dir;
  }
  assert.equal(await findMaaEntry({roots:roots(),config}),entry);
  assert.equal(await readMaaEntry(config),entry);
});

test("MAA discovery rejects unrelated shortcuts and respects depth and exclusions", {skip:process.platform!=="win32"}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),"riic-maa-scan-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const config=join(dir,"maa.json");
  await writeFile(join(dir,"DumaAssistant.lnk"),"");
  await writeFile(join(dir,"MAA-uninstall.lnk"),"");
  await mkdir(join(dir,"node_modules"));
  await writeFile(join(dir,"node_modules","MAA.exe"),"");
  const bin=join(dir,"bundle","bin");
  await mkdir(bin,{recursive:true});
  const exe=join(bin,"MaaAssistantArknights.exe");
  await writeFile(exe,"");
  assert.equal(await findMaaEntry({roots:[dir],config,maxDepth:1}),null);
  const shortcut=join(dir,"MAA.exe - 快捷方式.lnk");
  await writeFile(shortcut,"");
  assert.equal(await findMaaEntry({roots:[dir,join(dir,"bundle")],config,maxDepth:1}),exe);
  await rm(exe);
  assert.equal(await findMaaEntry({roots:[dir],config}),shortcut);
});

test("MAA uses only a valid local executable or shortcut from a saved profile", {skip:process.platform!=="win32"}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),"riic-maa-choice-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const config=join(dir,"maa.json");
  const entry=join(dir,"other.cmd");
  await writeFile(entry,"");
  await writeFile(config,"\uFEFF"+JSON.stringify({entry}));
  assert.equal(await findMaaEntry({roots:[dir],config}),null);
  const custom=join(dir,"自定义入口.lnk");
  await writeFile(custom,"");
  await saveMaaEntry(custom,config);
  assert.equal(await findMaaEntry({roots:[],config}),custom);
});

test("MAA tool launches only its configured fixed entry",{skip:process.platform!=="win32"},async()=>{const dir=await mkdtemp(join(tmpdir(),"riic-maa-"));try{const entry=join(dir,"MAA.exe"),config=join(dir,"profile","maa.json");await writeFile(entry,"");const calls=[],tool=maaTool(entry,value=>calls.push(value));assert.equal(tool.inputSchema.safeParse({path:"other.exe"}).success,false);assert.deepEqual(await tool.execute({}),{status:"launch_requested",entrySource:"provided"});assert.deepEqual(calls,[entry]);await saveMaaEntry(entry,config);assert.equal(await readMaaEntry(config),entry);await assert.rejects(checkedMaaEntry(join(dir,"bad.cmd")));}finally{await rm(dir,{recursive:true,force:true});}});

test("finds MAA in a common nested folder",{skip:process.platform!=="win32"},async()=>{const dir=await mkdtemp(join(tmpdir(),"riic-find-maa-"));try{const folder=join(dir,"MAA-v5","bin"),config=join(dir,"profile","maa.json");await import("node:fs/promises").then(fs=>fs.mkdir(folder,{recursive:true}));const entry=join(folder,"MAA.exe");await writeFile(entry,"");assert.equal(await findMaaEntry({roots:[dir],maxDepth:3,config}),entry);assert.equal(await readMaaEntry(config),entry);}finally{await rm(dir,{recursive:true,force:true});}});

