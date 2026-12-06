import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gameTool, checkedEntry, mumuArknightsTool, mumuTool } from "./desktop-game.mjs";

test("desktop tool only launches the configured entry", { skip: process.platform !== "win32" }, async () => {
  const folder = await mkdtemp(join(tmpdir(), "riic-game-"));
  try {
    const entry = join(folder, "游戏.lnk");
    await writeFile(entry, "");
    const calls = [];
    const tool = gameTool(entry, value => calls.push(value));
    assert.equal(tool.inputSchema.safeParse({ path: "other.exe" }).success, false);
    assert.deepEqual(await tool.execute({}), { status: "launch_requested" });
    assert.deepEqual(calls, [entry]);
    await assert.rejects(checkedEntry(join(folder, "bad.cmd")));
    await assert.rejects(checkedEntry(join(folder, "missing.exe")));
  } finally { await rm(folder, { recursive: true, force: true }); }
});
test("MuMu tool launches its discovered Arknights shortcut",{skip:process.platform!=="win32"},async()=>{const folder=await mkdtemp(join(tmpdir(),"riic-mumu-"));try{const entry=join(folder,"明日方舟-MuMu模拟器12.lnk");await writeFile(entry,"");const calls=[];const tool=mumuArknightsTool(value=>calls.push(value),async()=>entry);assert.deepEqual(await tool.execute({}),{status:"launch_requested",client:"mumu"});assert.deepEqual(calls,[entry]);}finally{await rm(folder,{recursive:true,force:true});}});
test("MuMu app tool confirms the player process",{skip:process.platform!=="win32"},async()=>{const folder=await mkdtemp(join(tmpdir(),"riic-mumu-app-"));try{const entry=join(folder,"MuMuPlayer.exe");await writeFile(entry,"");const calls=[];let checks=0;assert.deepEqual(await mumuTool(value=>calls.push(value),async()=>entry,async()=>++checks>=2).execute({}),{status:"running",client:"mumu"});assert.deepEqual(calls,[entry]);assert.deepEqual(await mumuTool(async()=>{throw Error("must not launch")},async()=>entry,async()=>true).execute({}),{status:"already_running",client:"mumu"});}finally{await rm(folder,{recursive:true,force:true});}});
test("each local profile remembers its own game entry", {skip:process.platform !== "win32"}, async()=>{
  const {saveEntry,readEntry}=await import("./desktop-game.mjs");
  const dir=await mkdtemp(join(tmpdir(),"riic-profile-"));
  try {
    const file=join(dir,"profile","game.json");
    for(const name of ["启动器.exe","模拟器.lnk"]){
      const entry=join(dir,name);
      await writeFile(entry,"");
      await saveEntry(entry,file);
      assert.equal(await readEntry(file),entry);
    }
  } finally {await rm(dir,{recursive:true,force:true});}
});
