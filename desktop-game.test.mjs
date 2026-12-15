import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gameTool, checkedEntry, mumuArknightsTool, mumuTool, findMumuArknightsEntry, findMumuEntry, saveEntry } from "./desktop-game.mjs";

test("MuMu-only launch cannot open a game shortcut, even if it's the only entry", {skip:process.platform!=="win32"}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),"riic-mumu-only-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const opts={home:dir, appData:dir, publicDir:dir, programFiles:dir, config:join(dir,"game.json")};
  await mkdir(join(dir,"Desktop"));
  const game=join(dir,"Desktop","明日方舟-MuMu模拟器12.lnk");
  await writeFile(game,"");
  assert.equal(await findMumuArknightsEntry(opts),game);
  const tool=mumuTool(()=>assert.fail("must not open the game"),()=>findMumuEntry(opts),async()=>false);
  assert.equal((await tool.execute({})).status,"needs_mumu_entry");
  const player=join(dir,"Desktop","MuMu模拟器12.lnk");
  await writeFile(player,"");
  assert.equal(await findMumuEntry(opts),player);
});

test("MuMu uses the matching saved emulator entry and skips official selections", {skip:process.platform!=="win32"},async t=>{
  const dir=await mkdtemp(join(tmpdir(),"riic-mumu-config-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const opts={home:dir, appData:dir, publicDir:dir, programFiles:dir, config:join(dir,"game.json")};
  const game=join(dir,"我的方舟.lnk"), player=join(dir,"MuMuPlayer.exe");
  await writeFile(game,"");
  await writeFile(player,"");
  await saveEntry(game,opts.config,"emulator");
  assert.equal(await findMumuArknightsEntry(opts),game);
  assert.equal(await findMumuEntry(opts),null);
  await saveEntry(player,opts.config,"emulator");
  assert.equal(await findMumuEntry(opts),player);
  assert.equal(await findMumuArknightsEntry(opts),null);
  await saveEntry(game,opts.config,"official");
  assert.equal(await findMumuArknightsEntry(opts),null);
});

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
