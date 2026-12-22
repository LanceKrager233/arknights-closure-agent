import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { stat, mkdir, readFile, writeFile, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { gameShortcut, shortcutFolders } from "./windows-folders.mjs";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { appDataDir } from "./runtime-paths.mjs";
import { createTool } from "@mastra/core/tools";
import { Agent } from "@mastra/core/agent";
import { z } from "zod";

const defaultEntry = path.join(process.env.PUBLIC || "C:\\Users\\Public", "Desktop", "明日方舟.lnk");

export async function checkedEntry(entry) {
  if (process.platform !== "win32") throw new Error("游戏启动需要 Windows 桌面端。");
  if (!/^[a-z]:[\\/]/i.test(entry) || ![".lnk", ".exe"].includes(path.extname(entry).toLowerCase())) {
    throw new Error("请选择本机的游戏快捷方式或启动器。");
  }
  if (!(await stat(entry)).isFile()) throw new Error("游戏入口不是文件。");
  return entry;
}

const configFile = path.join(appDataDir(), "game.json");
function resolveCfg(file) {
  return file === configFile ? path.join(appDataDir(), "game.json") : file;
}

const playerName = /^(?:MuMuPlayer|MuMu模拟器|NemuPlayer)(?:[ -]?\d+)?\.(?:lnk|exe)$/i;

async function savedEmulator(config, playerOnly) {
  try {
    const {entry,kind}=JSON.parse((await readFile(resolveCfg(config),"utf8")).replace(/^\uFEFF/,""));
    if (kind !== "emulator" || typeof entry !== "string") return null;
    const isPlayer=playerName.test(path.basename(entry));
    if (isPlayer!==playerOnly || (!isPlayer && !/\.lnk$/i.test(entry))) return null;
    return await checkedEntry(entry);
  } catch { return null; }
}

export async function findMumuArknightsEntry({home=homedir(),appData=process.env.APPDATA,publicDir=process.env.PUBLIC||"C:\\Users\\Public",config=configFile}={}) {
  const saved = await savedEmulator(config, false);
  if (saved) return saved;
  const candidates=[
    appData&&path.join(appData,"Microsoft","Windows","Start Menu","Programs","明日方舟-MuMu模拟器12","明日方舟-MuMu模拟器12.lnk"),
    path.join(home,"Desktop","明日方舟-MuMu模拟器12.lnk"),
    path.join(publicDir,"Desktop","明日方舟-MuMu模拟器12.lnk"),
  ].filter(Boolean);
  for(const entry of candidates){try{if((await stat(entry)).isFile())return entry;}catch{}}
  return null;
}

export async function findMumuEntry({programFiles=process.env.ProgramFiles||"C:\\Program Files", home=homedir(), publicDir=process.env.PUBLIC||"C:\\Users\\Public", config=configFile}={}){
  const saved = await savedEmulator(config, true);
  if (saved) return saved;
  const candidates=[
    path.join(programFiles,"YXArkNights-12.0","shell","MuMuPlayer.exe"),
    path.join(programFiles,"Netease","MuMuPlayer-12.0","shell","MuMuPlayer.exe"),
    path.join(programFiles,"MuMuPlayer-12.0","shell","MuMuPlayer.exe"),
    ...[home,publicDir].flatMap(dir=>["MuMu模拟器12.lnk","MuMu模拟器.lnk","MuMuPlayer.lnk"].map(name=>path.join(dir,"Desktop",name))),
  ];
  for(const entry of candidates){try{if((await stat(entry)).isFile())return entry;}catch{}}
  // The game shortcut starts Arknights as well. It cannot satisfy a player-only request.
  return null;
}

export async function readEntry(file = configFile) {
  const target = resolveCfg(file);
  try { return JSON.parse((await readFile(target, "utf8")).replace(/^\uFEFF/,"")).entry; }
  catch (error) {
    if (error.code === "ENOENT") return process.env.RIIC_ARKNIGHTS_ENTRY || defaultEntry;
    throw error;
  }
}

export async function saveEntry(entry, file = configFile, kind) {
  const target = resolveCfg(file);
  await checkedEntry(entry);
  await mkdir(path.dirname(target), { recursive: true });
  const temp = target + "." + randomUUID();
  try {
    await writeFile(temp, JSON.stringify({ entry, kind }), "utf8");
    await rename(temp, target);
  } finally { await rm(temp, { force: true }); }
}

export async function pickEntry(kind = "official") {
  const officialCandidates = ["明日方舟.lnk", "鹰角启动器.lnk"].flatMap(name =>
    [path.join(homedir(), "Desktop"), path.dirname(defaultEntry)].map(dir => path.join(dir, name))
  );
  const candidates = kind === "emulator" ? [await findMumuArknightsEntry()] : officialCandidates;
  const discovered = await gameShortcut(kind, await shortcutFolders());
  for (const candidate of [discovered,...candidates].filter(Boolean)) {
    try { await checkedEntry(candidate); } catch { continue; }
    await saveEntry(candidate, configFile, kind);
    return candidate;
  }
  return manualGameEntry(kind);
}

export async function manualGameEntry(kind="official"){
  const label = kind === "emulator" ? "模拟器（选择模拟器程序或游戏快捷方式）" : "明日方舟官方 PC 端启动器";
  const dialog = [
    "Add-Type -AssemblyName System.Windows.Forms",
    "$d = New-Object System.Windows.Forms.OpenFileDialog",
    "$d.DereferenceLinks = $false",
    `$d.Title = '${label}'`,
    "$d.Filter = '程序或快捷方式 (*.exe;*.lnk)|*.exe;*.lnk'",
    "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)",
    "if ($d.ShowDialog() -eq 'OK') { [Console]::Write($d.FileName) }",
  ].join("; ");
  const exe = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const { stdout } = await promisify(execFile)(exe, ["-STA", "-NoProfile", "-Command", dialog], { windowsHide: true });
  const entry=stdout.trim();
  if(entry)await saveEntry(entry,configFile,kind);
  return entry||null;
}

async function startGame(entry) {
  const powershell = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  await promisify(execFile)(powershell, ["-NoProfile", "-NonInteractive", "-Command",
    "$ErrorActionPreference='Stop'; Start-Process -FilePath $env:RIIC_GAME_ENTRY"], {
    windowsHide: true, timeout:15000, env: { ...process.env, RIIC_GAME_ENTRY: entry },
  });
}

async function probeMumu(wait){
  if(process.platform!=="win32")return false;
  const powershell=path.join(process.env.SystemRoot,"System32","WindowsPowerShell","v1.0","powershell.exe");
  const check = "if(Get-Process -Name MuMuPlayer,MuMuNxDevice,NemuPlayer -ErrorAction SilentlyContinue){[Console]::Write('running');return}";
  // Poll inside one PowerShell process so a slow startup doesn't spawn ten shells.
  const command = wait ? "for($i=0;$i -lt 10;$i++){if($i){Start-Sleep -Milliseconds 500};"+check+"}" : check;
  try {
    const {stdout}=await promisify(execFile)(powershell,["-NoProfile","-NonInteractive","-Command",command],
      {windowsHide:true,timeout:wait?8000:3000});
    return stdout.trim()==="running";
  } catch {return false;}
}

export function isMumuRunning(){return probeMumu(false);}

async function waitForMumu(running,attempts=10){
  if(running===isMumuRunning)return probeMumu(true);
  for(let i=0;i<attempts;i++){
    if(await running())return true;
    if(i<attempts-1)await delay(500);
  }
  return false;
}

export function gameTool(entry, launch = startGame) {
  return createTool({
    id: "open_arknights",
    description: "仅当用户明确要求在本机打开明日方舟时调用。若尚未配置入口，不启动，并要求用户选择官方 PC 端或模拟器。",
    inputSchema: z.object({}).strict(),
    execute: async () => {
      let resolved=entry??await readEntry();
      try { resolved=await checkedEntry(resolved); }
      catch { return {status:"needs_client_choice",choices:["official","emulator"]}; }
      await launch(resolved);
      return { status: "launch_requested" };
    },
  });
}

export function mumuArknightsTool(launch=startGame,find=findMumuArknightsEntry){
  return createTool({id:"open_mumu_arknights",description:"仅当用户明确要求用 MuMu 模拟器启动明日方舟时调用。自动寻找 MuMu 生成的明日方舟专用快捷方式。",inputSchema:z.object({}).strict(),execute:async()=>{const entry=await find();if(!entry)return{status:"needs_mumu_entry"};await launch(await checkedEntry(entry));return{status:"launch_requested",client:"mumu"};}});
}

export function mumuTool(launch=startGame,find=findMumuEntry,running=isMumuRunning){
  return createTool({id:"open_mumu",description:"仅当用户明确要求打开或启动 MuMu 模拟器本身时调用。返回 running 或 already_running 表示已检测到 MuMu 主进程。",inputSchema:z.object({}).strict(),execute:async()=>{if(await running())return{status:"already_running",client:"mumu"};const entry=await find();if(!entry)return{status:"needs_mumu_entry"};await launch(await checkedEntry(entry));if(await waitForMumu(running))return{status:"running",client:"mumu"};return{status:"launch_requested",client:"mumu"};}});
}

export function createDesktopButler(model) {
  return new Agent({ id: "desktop-butler", name: "可露希尔", model,
    instructions: "回答博士的问题。仅在博士明确要求打开游戏时使用 open_arknights。",
    tools: { open_arknights: gameTool() } });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const entry = await checkedEntry(await readEntry());
  if (process.argv[2] === "--open") {
    await startGame(entry);
    console.log("已请求启动明日方舟");
  } else {
    console.log("游戏入口：" + entry);
  }
}
