import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { stat, mkdir, readFile, writeFile, rename, rm, readdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { shortcutFolders } from "./windows-folders.mjs";
import path from "node:path";
import { appDataDir } from "./runtime-paths.mjs";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";

const defaultEntry=path.join(process.env.PUBLIC||"C:\\Users\\Public","Desktop","MAA.lnk");
const configFile=path.join(appDataDir(),"maa.json");
function resolveCfg(file){return file===configFile?path.join(appDataDir(),"maa.json"):file;}
const executableNames=new Set(["maa.exe","maaassistantarknights.exe"]);
const skipDirectories=new Set(["node_modules",".git","windowsapps"]);
const maaShortcut=/^maa(?:assistantarknights)?(?:\.exe)?(?:[ -]?v?\d+(?:\.\d+)*)?(?:\s*-\s*(?:快捷方式|shortcut))?\.lnk$/i;

function matchesEntry(name) {
  return executableNames.has(name.toLowerCase()) || maaShortcut.test(name);
}

function defaultSearchRoots(){
  const home=homedir();
  return [
    process.env.RIIC_MAA_ENTRY,
    path.join(process.env.PUBLIC||"C:\\Users\\Public","Desktop"),
    path.join(home,"Desktop"),path.join(home,"Downloads"),path.join(home,"Documents"),
    process.env.LOCALAPPDATA&&path.join(process.env.LOCALAPPDATA,"Programs"),
    process.env.ProgramFiles,process.env["ProgramFiles(x86)"],
    process.env.APPDATA&&path.join(process.env.APPDATA,"Microsoft","Windows","Start Menu","Programs"),
    process.env.ProgramData&&path.join(process.env.ProgramData,"Microsoft","Windows","Start Menu","Programs"),
  ].filter(Boolean);
}

async function existingFile(value){try{return (await stat(value)).isFile();}catch{return false;}}

async function discoverMaaEntry({roots,maxDepth=4,config=configFile}){
  const saved=await readMaaEntry(config);
  if(saved) {
    try { return await checkedMaaEntry(saved); } catch { /* stale or unsupported entry */ }
  }
  const candidates=[];
  const seen=new Set();
  let level=roots ? [...roots] : [...await shortcutFolders(), ...defaultSearchRoots()];
  // Traverse breadth-first so nested search roots keep their full depth budget.
  for(let depth=0;level.length && depth<=maxDepth;depth++){
    const next=[];
    let cursor=0;
    async function worker(){
      while(cursor<level.length){
        const current=path.resolve(level[cursor++]);
        const key=current.toLowerCase();
        if(seen.has(key))continue;
        seen.add(key);
        if(depth===0&&matchesEntry(path.basename(current))&&await existingFile(current)){
          candidates.push(current);
          continue;
        }
        let entries;
        try { entries=await readdir(current,{withFileTypes:true}); } catch { continue; }
        for(const item of entries){
          if(item.isFile()&&matchesEntry(item.name))candidates.push(path.join(current,item.name));
          else if(item.isDirectory()&&depth<maxDepth&&!skipDirectories.has(item.name.toLowerCase())){
            next.push(path.join(current,item.name));
          }
        }
      }
    }
    await Promise.all(Array.from({length:Math.min(level.length,4)},worker));
    level=next;
  }
  const entry=candidates.sort((a,b)=>{
    const ae=executableNames.has(path.basename(a).toLowerCase())?0:1,be=executableNames.has(path.basename(b).toLowerCase())?0:1;
    return ae-be||a.length-b.length||a.localeCompare(b);
  })[0]||null;
  // A manual selection made during a disk scan should take precedence.
  const latest=await readMaaEntry(config);
  if(latest && latest!==saved)return checkedMaaEntry(latest);
  if(entry)await saveMaaEntry(entry,config);
  return entry;
}

let activeSearch;
export function findMaaEntry(options={}){
  if(options.roots || options.config || options.maxDepth!==undefined)return discoverMaaEntry(options);
  activeSearch ??= discoverMaaEntry(options).finally(()=>{activeSearch=undefined;});
  return activeSearch;
}

export async function checkedMaaEntry(entry){
  if(process.platform!=="win32")throw new Error("MAA 启动需要 Windows 桌面端。");
  if(!/^[a-z]:[\\/]/i.test(entry)||![".lnk",".exe"].includes(path.extname(entry).toLowerCase()))throw new Error("请选择本机的 MAA 快捷方式或程序。");
  if(!(await stat(entry)).isFile())throw new Error("MAA 入口不是文件。");
  return entry;
}

export async function readMaaEntry(file=configFile){
  const target=resolveCfg(file);
  try{return JSON.parse((await readFile(target,"utf8")).replace(/^\uFEFF/,"")).entry;}
  catch(error){
    if(error.code==="ENOENT")return file===configFile?(process.env.RIIC_MAA_ENTRY||defaultEntry):null;
    throw error;
  }
}
export async function saveMaaEntry(entry,file=configFile){const target=resolveCfg(file);await checkedMaaEntry(entry);await mkdir(path.dirname(target),{recursive:true});const temp=target+"."+randomUUID();try{await writeFile(temp,JSON.stringify({entry}),"utf8");await rename(temp,target);}finally{await rm(temp,{force:true});}}

export async function pickMaaEntry(find=findMaaEntry, pick=manualMaaEntry){
  return await find() || await pick();
}

export async function manualMaaEntry(){
  const dialog=["Add-Type -AssemblyName System.Windows.Forms","$d=New-Object System.Windows.Forms.OpenFileDialog","$d.DereferenceLinks=$false","$d.Filter='MAA (*.exe;*.lnk)|*.exe;*.lnk'","[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)","if($d.ShowDialog()-eq 'OK'){[Console]::Write($d.FileName)}"].join("; ");
  const exe=path.join(process.env.SystemRoot,"System32","WindowsPowerShell","v1.0","powershell.exe");
  const {stdout}=await promisify(execFile)(exe,["-STA","-NoProfile","-Command",dialog],{windowsHide:true});
  const entry=stdout.trim();
  if(entry)await saveMaaEntry(entry);
  return entry||null;
}

async function startMaa(entry){const powershell=path.join(process.env.SystemRoot,"System32","WindowsPowerShell","v1.0","powershell.exe");await promisify(execFile)(powershell,["-NoProfile","-NonInteractive","-Command","$ErrorActionPreference='Stop'; Start-Process -FilePath $env:RIIC_MAA_ENTRY"],{windowsHide:true,timeout:15000,env:{...process.env,RIIC_MAA_ENTRY:entry}});}

export function maaTool(entry,launch=startMaa){return createTool({id:"open_maa",description:"仅当用户明确要求在本机打开或启动 MAA 时调用。工具会先使用已保存入口，再自动搜索桌面、下载、文档、开始菜单和常见安装目录；仍找不到时提示用户选择入口。",inputSchema:z.object({}).strict(),execute:async()=>{const resolved=entry??await findMaaEntry();if(!resolved)throw new Error("未找到 MAA，请点击“选择 MAA 入口…”指定 MAA.exe 或快捷方式。");await launch(await checkedMaaEntry(resolved));return{status:"launch_requested",entrySource:entry?"provided":"saved_or_discovered"};}});}

