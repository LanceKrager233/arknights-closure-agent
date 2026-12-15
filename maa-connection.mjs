import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {randomUUID} from "node:crypto";
import {readFile,writeFile,rename,rm} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import path from "node:path";
import {checkedMaaEntry,findMaaEntry,maaTool} from "./desktop-maa.mjs";
import {protectSecret} from "./model-settings.mjs";

const run=promisify(execFile);
const ps=path.join(process.env.SystemRoot||"C:/Windows","System32/WindowsPowerShell/v1.0/powershell.exe");
const script=fileURLToPath(new URL("./maa-native.ps1",import.meta.url));
export const nativeActions={"Native-Combat":"理智作战","Native-Remaining":"剩余理智","Native-Update":"更新数据"};

export async function writeEndpoints(file,port,protect=protectSecret){
  if(!Number.isInteger(port)||port<1||port>65535)throw Error("MAA 连接端口无效。");
  const original=await readFile(file,"utf8");
  const config=JSON.parse(original.replace(/^\uFEFF/,""));
  const remote=config.Configurations?.[config.Current]?.Gui?.RemoteControl;
  if(!remote||typeof remote!=="object"||Array.isArray(remote))throw Error("当前配置缺少 MAA 远程控制设置。");
  for(const [key,endpoint] of [["RemoteControlGetTaskEndpointUri","poll"],["RemoteControlReportStatusUri","report"]]){
    remote[key]=await protect("http://127.0.0.1:"+port+"/maa/"+endpoint);
  }
  if(!remote.RemoteControlDeviceIdentity)remote.RemoteControlDeviceIdentity=await protect(randomUUID());
  const temp=file+"."+randomUUID();
  try{
    const prefix=original.startsWith("\uFEFF")?"\uFEFF":"";
    await writeFile(temp,prefix+JSON.stringify(config,null,2),"utf8");
    if(await readFile(file,"utf8")!==original)throw Error("MAA 配置已变更，请重试。");
    await rename(temp,file);
  }finally{await rm(temp,{force:true});}
}

export async function nativeCommand(action,port,task){
  const args=["-NoProfile","-NonInteractive","-File",script,"-Action",action,"-Port",String(port)];
  if(task)args.push("-Task",task);
  await run(ps,args,{windowsHide:true,timeout:20000});
}
async function hasMaaExited(){
  const {stdout}=await run(ps,["-NoProfile","-NonInteractive","-Command","@(Get-Process -Name MAA,MaaAssistantArknights -ErrorAction SilentlyContinue).Count"],{windowsHide:true,timeout:5000});
  return stdout.trim()==="0";
}

async function saveAndStart(port,isOnline){
  const entry=await findMaaEntry();
  if(!entry)throw Error("未发现本机 MAA，请先选择 MAA 入口。");
  let exe=entry;
  if(path.extname(entry).toLowerCase()===".lnk"){
    const {stdout}=await run(ps,["-NoProfile","-NonInteractive","-Command","[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); (New-Object -ComObject WScript.Shell).CreateShortcut($env:MAA_LINK).TargetPath"],{windowsHide:true,timeout:5000,env:{...process.env,MAA_LINK:entry}});
    exe=stdout.trim();
    if(path.extname(exe).toLowerCase()!==".exe")throw Error("MAA 快捷方式未指向有效程序。");
    await checkedMaaEntry(exe);
  }
  if(isOnline())return {message:"MAA 已连接。"};
  await writeEndpoints(path.join(path.dirname(exe),"config","gui.new.json"),port);
  if(isOnline())return {message:"MAA 已连接。"};
  await maaTool(entry).execute({});
  return {message:"端点已保存，已请求启动 MAA。"};
}

export function createMaaConnection({command=nativeCommand,exited=hasMaaExited,start=saveAndStart}={}){
  let connecting,watcher,online=false,setupMessage="";

  function stopWatching(){
    clearInterval(watcher);
    watcher=undefined;
  }
  function maaConnected(){
    stopWatching();
    online=true;
    setupMessage="";
  }
  function waitForExit(port){
    let checking=false;
    const timer=setInterval(async()=>{
      if(checking||timer!==watcher)return;
      checking=true;
      try {
        // A retry or an incoming poll can supersede this check while PowerShell runs.
        if(await exited() && timer===watcher)await connectMaa(port);
      }catch{
        if(timer===watcher){
          stopWatching();
          setupMessage="未能自动连接，请点自动连接重试。";
        }
      }finally{checking=false;}
    },4000);
    watcher=timer;
    timer.unref?.();
  }

  async function configure(port){
    try{
      await command("configure",port);
      return {message:"已向 MAA 写入两个端点，正在等待轮询。"};
    }catch(error){
      if(online)return {message:"MAA 已连接。"};
      if(error.code===10)return start(port,()=>online);
      if(![11,12,13,14,15].includes(error.code))throw Error("MAA 配置助手未能运行，请检查 PowerShell 是否可用。");
      waitForExit(port);
      return {message:"正在等待 MAA 退出。请在任务结束后从托盘退出 MAA，可露希尔将自动保存地址并重开 MAA。"};
    }
  }

  function connectMaa(port){
    if(connecting)return connecting;
    stopWatching();
    online=false;
    setupMessage="";
    connecting=configure(port).then(result=>{
      if(online)return {message:"MAA 已连接。"};
      setupMessage=result.message;
      return result;
    }).catch(error=>{
      if(!online)setupMessage="未能连接，请点自动连接重试。";
      throw error;
    }).finally(()=>{connecting=undefined;});
    return connecting;
  }
  return {connectMaa,maaConnected,connectionNote:()=>setupMessage};
}

export const {connectMaa,maaConnected,connectionNote}=createMaaConnection();
