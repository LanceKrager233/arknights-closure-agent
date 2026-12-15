import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { findMaaEntry } from "./desktop-maa.mjs";

const run=promisify(execFile);
const ps=path.join(process.env.SystemRoot||"C:/Windows","System32/WindowsPowerShell/v1.0/powershell.exe");
const probe=`
$ErrorActionPreference='Stop'
Add-Type -Namespace Closure -Name Windows -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll",CharSet=System.Runtime.InteropServices.CharSet.Unicode)] public static extern System.IntPtr FindWindow(string cls,string title);'
$pc=([Closure.Windows]::FindWindow('UnityWndClass','明日方舟') -ne [IntPtr]::Zero -or [Closure.Windows]::FindWindow('UnityWndClass','Arknights') -ne [IntPtr]::Zero)
$names=@(Get-Process | Select-Object -ExpandProperty ProcessName)
@{window=$pc;process=($names -contains 'Arknights');mumu=[bool]($names -match '^(MuMuPlayer|MuMuNxDevice|NemuPlayer)$')} | ConvertTo-Json -Compress
`;

async function emulatorGame(){
  try{
    const entry=await findMaaEntry();
    if(!entry)return null;
    let exe=entry;
    if(entry.toLowerCase().endsWith(".lnk")){
      const cmd="[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);(New-Object -ComObject WScript.Shell).CreateShortcut($env:MAA_LINK).TargetPath";
      exe=(await run(ps,["-NoProfile","-NonInteractive","-Command",cmd],{env:{...process.env,MAA_LINK:entry},windowsHide:true,timeout:3000})).stdout.trim();
    }
    const root=path.dirname(exe);
    const settings=JSON.parse((await readFile(path.join(root,"config/gui.new.json"),"utf8")).replace(/^\uFEFF/,""));
    const config=settings.Configurations[settings.Current].Gui.ConnectSettings;
    if(!config.Address||!config.AdbPath||config.Config==="PC")return null;
    const adb=path.resolve(root,config.AdbPath);
    if(!/^(?:adb|adb_server|nox_adb)\.exe$/i.test(path.basename(adb)))return null;
    const {stdout}=await run(adb,["-s",String(config.Address),"shell","ps","-A"],{windowsHide:true,timeout:3500});
    if(!/\bPID\b/.test(stdout))return null;
    return /^.*\s(?:com\.hypergryph\.arknights(?:\.bilibili)?|com\.YoStar(?:EN|JP|KR)\.Arknights)\s*$/im.test(stdout);
  }catch{return null;}
}

export async function inspectGame(){
  try{
    const {stdout}=await run(ps,["-NoProfile","-NonInteractive","-Command",probe],{windowsHide:true,timeout:8000});
    const observed=JSON.parse(stdout);
    const android=observed.mumu?await emulatorGame():null;
    const pc=observed.window?"已看到明日方舟 PC 游戏窗口。":observed.process?"已检测到明日方舟 PC 进程，游戏窗口尚未出现。":"当前未检测到明日方舟 PC 游戏窗口或进程。";
    const emulator=observed.mumu?"MuMu 模拟器已运行。"+(android===true?"MAA 配置的安卓设备上也检测到了明日方舟进程。":android===false?"MAA 配置的安卓设备上未检测到明日方舟进程。":"暂未取得模拟器内的游戏进程状态。"):"当前未检测到 MuMu 进程。";
    return {status:"checked",...observed,android,text:"博士，"+pc+emulator};
  }catch{return {status:"unavailable",text:"博士，这次读取 Windows 进程和窗口失败，暂时无法确认游戏状态。"};}
}
export const gameStatusTool=createTool({id:"inspect_game_status",description:"立即只读查看当前 Windows 明日方舟窗口、PC 和 MuMu 进程，以及可读取的安卓游戏进程。用户问是否已打开、要求直接看或确认启动状态时使用。",inputSchema:z.object({}).strict(),execute:inspectGame});
export function asksGameStatus(message){
  const text=message.trim().replace(/[？?！!。\s]/g,"");
  const statusQuestion=/(?:明日方舟|游戏|官服PC端|MuMu(?:模拟器)?).{0,10}(?:是否|有没有|是不是|到底|已经)?.{0,3}(?:开启|启动|打开|运行|开着|开)(?:中|着|成功|起来)?(?:了没有|了没|没有|了吗|没|吗|么)$|(?:确认|查看|看看|检查|检测).{0,12}(?:明日方舟|游戏|MuMu).{0,8}(?:是否|有没有|是不是)(?:已|已经|正常|成功)*(?:开启|启动|打开|运行)(?:了)?$/i;
  if(statusQuestion.test(text)&&!/^(?:怎么|如何|为什么|假如|如果)/.test(text))return true;
  return /^(?:请|麻烦|帮我|你)?(?:直接看(?:一下|看)?|看看(?:开了没|启动了没)|开了没|启动了吗|打开了吗)$/.test(text)||
    /^(?:(?:请|你|帮我|直接|确认|查看|看一下|看看|检查|检测|一下)+)?(?:明日方舟|游戏|官服PC端|PC端|MuMu(?:模拟器)?)(?:是否|有没有|是不是|真的|已经|还在|正在|现在|到底|成功|已|在)*(?:开|开启|运行|启动|打开)(?:着|了|成功)?(?:了吗|了没|没有|没|吗|么|没有啊)?$/i.test(text);
}
