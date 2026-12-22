import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMaaEntry } from "./desktop-maa.mjs";
import { gameShortcut, shortcutFolders } from "./windows-folders.mjs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { mumuTool, readEntry } from "./desktop-game.mjs";
import { appDataDir, resolvePythonExecutable } from "./runtime-paths.mjs";
import { emitSchedulerEvent } from "./scheduler.mjs";
import { updateActionTelemetry, updateLiveFrame } from "./screen-monitor.mjs";

const run = promisify(execFile);
let activeWakeAbort = null;
let activeWakeDir = null;

export async function stopWake(force = false) {
  if (!activeWakeAbort && !activeWakeDir && !force) return false;
  const dir = activeWakeDir || appDataDir();
  await mkdir(dir, { recursive: true }).catch(() => {});
  await writeFile(path.join(dir, "wake-stop"), "stop", "utf8").catch(() => {});
  emitSchedulerEvent("wake", { active: false, actionText: "正在发送停止信号…" });
  activeWakeAbort?.abort();
  return Boolean(activeWakeAbort || activeWakeDir);
}

export async function wakeMaa(client,connection) {
  const dataDir = appDataDir();
  const wakeLivePath = path.join(dataDir, "wake-live.json");
  const wakeStopPath = path.join(dataDir, "wake-stop");
  const livePngPath = path.join(dataDir, "live-screen.png");
  let ticker = null;
  let abortedByUser = false;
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
    await mkdir(dataDir, { recursive: true });
    await rm(wakeStopPath, { force: true }).catch(() => {});
    await rm(wakeLivePath, { force: true }).catch(() => {});
    activeWakeDir = dataDir;
    activeWakeAbort = new AbortController();
    let lastPngMtime = (await stat(livePngPath).catch(() => null))?.mtimeMs || 0;
    let lastText = "正在准备唤醒…";
    updateActionTelemetry({ activeTask: "StartUp", actionText: lastText, rect: null });
    emitSchedulerEvent("wake", { active: true, actionText: lastText });
    ticker = setInterval(async () => {
      const liveMeta = await stat(livePngPath).catch(() => null);
      const liveJson = await readFile(wakeLivePath, "utf8").then(JSON.parse).catch(() => null);
      if (liveJson?.actionText && liveJson.actionText !== lastText) {
        lastText = liveJson.actionText;
        emitSchedulerEvent("wake", { active: true, task: liveJson.task || "StartUp", actionText: lastText, rect: liveJson.rect || null });
      }
      if (liveMeta && liveMeta.mtimeMs !== lastPngMtime) {
        lastPngMtime = liveMeta.mtimeMs;
        const bytes = await readFile(livePngPath).catch(() => null);
        if (bytes) {
          updateLiveFrame({
            bytes,
            source: "maacore-wake",
            activeTask: liveJson?.task || "StartUp",
            actionText: liveJson?.actionText || lastText,
            rect: liveJson?.rect || null,
          });
        }
      } else if (liveJson) {
        updateActionTelemetry({ activeTask: liveJson.task || "StartUp", actionText: liveJson.actionText || lastText, rect: liveJson.rect || null });
      }
    }, 750);
    await run(py.command, [...py.prefixArgs, "-I", fileURLToPath(new URL("./maa-wakeup.py", import.meta.url)), `--data-dir=${dataDir}`, path.dirname(entry), client, connection, game], {
      windowsHide: true,
      timeout: 270000,
      signal: activeWakeAbort.signal,
      env: { ...process.env, RIIC_BUTLER_DATA_DIR: dataDir },
    });
    return "博士，MAA 已完成开始唤醒。";
  } catch (error) {
    if (error.name === "AbortError") abortedByUser = true;
    // Also stop elevated child cleanly if outer wrapper timed out or was aborted.
    await writeFile(wakeStopPath, "stop", "utf8").catch(() => {});
    if (error.code === 11 || abortedByUser) return "已停止本次唤醒。";
    if (error.code === 12) return "游戏启动界面多次点击未响应（可能被系统窗口或权限拦截），已自动停止唤醒，请查看画面小窗或游戏窗口。";
    if (error.code === 13) return "等待唤醒完成超时，请检查游戏画面。可以继续发送指令。";
    if(error.code===6) return "未找到 PC 游戏本体，请用「选择游戏入口」指定 Arknights.exe。";
    if(error.code===9) return "Windows 未授权启动 PC 唤醒助手。";
    if(error.code===8) return "已请求启动明日方舟，但等待游戏窗口超时。";
    if(error.code===7) return "MAA 绑定 PC 游戏窗口失败，请检查 MAA 版本及窗口连接设置。";
    if (error.killed) return "等待唤醒回执超时，请检查游戏画面。可以继续发送指令。";
    if (error.code === 4) return "MAA 连接失败，请先打开模拟器，在 MAA 里确认连接地址。";
    if (error.code === 5) return "MAA 未完成唤醒，请查看游戏画面。";
    return "无法加载唤醒配置，请确认已安装 Python 3，并在 MAA 中配置模拟器连接和客户端。";
  } finally {
    if (ticker) clearInterval(ticker);
    activeWakeAbort = null;
    activeWakeDir = null;
    updateActionTelemetry({ activeTask: "", actionText: "", rect: null });
    emitSchedulerEvent("wake", { active: false, actionText: "" });
  }
}
