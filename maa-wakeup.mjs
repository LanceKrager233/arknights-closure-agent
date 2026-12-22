import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMaaEntry } from "./desktop-maa.mjs";
import { gameShortcut, shortcutFolders } from "./windows-folders.mjs";
import { stat } from "node:fs/promises";
import { mumuTool, readEntry } from "./desktop-game.mjs";
import { appDataDir, resolvePythonExecutable } from "./runtime-paths.mjs";

const run = promisify(execFile);
export async function wakeMaa(client,connection) {
  try {
    const ps = path.join(process.env.SystemRoot,"System32/WindowsPowerShell/v1.0/powershell.exe");
    const command = "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); (Get-Process MAA -ErrorAction SilentlyContinue | Select-Object -First 1).Path";
    let entry = (await run(ps,["-NoProfile","-Command",command],{windowsHide:true})).stdout.trim() || await findMaaEntry();
    if (entry?.toLowerCase().endsWith(".lnk")) {
      entry = (await run(ps,["-NoProfile","-Command","[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); (New-Object -ComObject WScript.Shell).CreateShortcut($env:MAA_LINK).TargetPath"],{windowsHide:true,env:{...process.env,MAA_LINK:entry}})).stdout.trim();
    }
    if (!entry) return "请先选择 MAA 入口。";
    if (connection === "MuMuEmulator12") {
      const player = await mumuTool().execute({});
      if (player.status === "needs_mumu_entry") return "博士，未找到 MuMu 模拟器入口。";
    }
    let game = "";
    if (connection === "PC") {
      const candidates = [await readEntry(), await gameShortcut("official", await shortcutFolders())];
      for (let target of candidates.filter(Boolean)) {
        if (target.toLowerCase().endsWith(".lnk")) {
          const resolveLink = "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); (New-Object -ComObject WScript.Shell).CreateShortcut($env:GAME_LINK).TargetPath";
          target = (await run(ps, ["-NoProfile", "-Command", resolveLink], {windowsHide:true, env:{...process.env, GAME_LINK:target}})).stdout.trim();
        }
        const name = path.basename(target).toLowerCase();
        if (name === "launcher.exe") target = path.join(path.dirname(target), "games", "Arknights Game", "Arknights.exe");
        else if (name !== "arknights.exe") continue;
        if ((await stat(target).catch(() => null))?.isFile()) {
          game = target;
          break;
        }
      }
    }
    const py = await resolvePythonExecutable();
    if (!py) return "未检测到可用的 Python 3（可安装 Python 或在 .env 中设置 RIIC_PYTHON）。";
    await run(py.command, [...py.prefixArgs, "-I", fileURLToPath(new URL("./maa-wakeup.py", import.meta.url)), path.dirname(entry), client, connection, game], {
      windowsHide: true,
      timeout: 270000,
      env: { ...process.env, RIIC_BUTLER_DATA_DIR: appDataDir() },
    });
    return "博士，MAA 已完成开始唤醒。";
  } catch (error) {
    if(error.code===6) return "未找到 PC 游戏本体，请用「选择游戏入口」指定 Arknights.exe。";
    if(error.code===9) return "Windows 未授权启动 PC 唤醒助手。";
    if(error.code===8) return "已请求启动明日方舟，但等待游戏窗口超时。";
    if(error.code===7) return "MAA 绑定 PC 游戏窗口失败，请检查 MAA 版本及窗口连接设置。";
    if (error.killed) return "等待唤醒回执超时，请检查游戏画面。可以继续发送指令。";
    if (error.code === 4) return "MAA 连接失败，请先打开模拟器，在 MAA 里确认连接地址。";
    if (error.code === 5) return "MAA 未完成唤醒，请查看游戏画面。";
    return "无法加载唤醒配置，请确认已安装 Python 3，并在 MAA 中配置模拟器连接和客户端。";
  }
}
