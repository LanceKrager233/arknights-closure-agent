import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {checkedMaaEntry,findMaaEntry,maaTool,readMaaEntry,saveMaaEntry} from "./desktop-maa.mjs";

test("MAA tool launches only its configured fixed entry",{skip:process.platform!=="win32"},async()=>{const dir=await mkdtemp(join(tmpdir(),"riic-maa-"));try{const entry=join(dir,"MAA.exe"),config=join(dir,"profile","maa.json");await writeFile(entry,"");const calls=[],tool=maaTool(entry,value=>calls.push(value));assert.equal(tool.inputSchema.safeParse({path:"other.exe"}).success,false);assert.deepEqual(await tool.execute({}),{status:"launch_requested",entrySource:"provided"});assert.deepEqual(calls,[entry]);await saveMaaEntry(entry,config);assert.equal(await readMaaEntry(config),entry);await assert.rejects(checkedMaaEntry(join(dir,"bad.cmd")));}finally{await rm(dir,{recursive:true,force:true});}});

test("finds MAA in a common nested folder",{skip:process.platform!=="win32"},async()=>{const dir=await mkdtemp(join(tmpdir(),"riic-find-maa-"));try{const folder=join(dir,"MAA-v5","bin"),config=join(dir,"profile","maa.json");await import("node:fs/promises").then(fs=>fs.mkdir(folder,{recursive:true}));const entry=join(folder,"MAA.exe");await writeFile(entry,"");assert.equal(await findMaaEntry({roots:[dir],maxDepth:3,config}),entry);assert.equal(await readMaaEntry(config),entry);}finally{await rm(dir,{recursive:true,force:true});}});

