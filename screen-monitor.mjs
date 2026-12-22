import { execFile } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { findMaaEntry } from "./desktop-maa.mjs";
import { appDataDir, resolvePythonExecutable, resolveShortcutTarget } from "./runtime-paths.mjs";
import { emitSchedulerEvent } from "./scheduler.mjs";

const execFileAsync = promisify(execFile);
const SCREEN_PY = fileURLToPath(new URL("./maa-screen.py", import.meta.url));

let latest = {
  bytes: null,
  ts: 0,
  source: "idle",
  mode: "",
  activeTask: "",
  actionText: "",
  rect: null,
  ocr: [],
  error: null,
};

let monitorTimer = null;
let monitorState = { enabled: false, intervalMs: 2000, capturing: false };

function livePngPath() {
  return path.join(appDataDir(), "live-screen.png");
}

export function getScreenTelemetry() {
  return {
    hasFrame: Boolean(latest.bytes?.length),
    ts: latest.ts,
    source: latest.source,
    mode: latest.mode,
    activeTask: latest.activeTask,
    actionText: latest.actionText,
    rect: latest.rect,
    ocrCount: latest.ocr?.length || 0,
    ocr: latest.ocr || [],
    error: latest.error,
    monitor: { enabled: monitorState.enabled, intervalMs: monitorState.intervalMs },
  };
}

export function getLatestFrameBytes() {
  return latest.bytes;
}

export function updateLiveFrame({ bytes, source = "maacore", mode = "", activeTask = "", actionText = "", rect = null, ocr = null }) {
  if (bytes?.length) {
    latest.bytes = bytes;
    latest.error = null;
  }
  latest.ts = Date.now();
  if (source) latest.source = source;
  if (mode !== undefined) latest.mode = mode;
  if (activeTask !== undefined) latest.activeTask = activeTask;
  if (actionText !== undefined) latest.actionText = actionText;
  if (rect !== undefined) latest.rect = rect;
  if (Array.isArray(ocr)) latest.ocr = ocr;
  emitSchedulerEvent("screen", getScreenTelemetry());
}

export function updateActionTelemetry(partial) {
  latest = { ...latest, ...partial, ts: Date.now() };
  emitSchedulerEvent("screen", getScreenTelemetry());
}

export async function captureLiveScreen({ withOcr = false, fallbackBridgeImage = null } = {}) {
  const py = await resolvePythonExecutable();
  const entry = await findMaaEntry().catch(() => null);
  if (!py || !entry) {
    if (fallbackBridgeImage?.length) {
      updateLiveFrame({ bytes: fallbackBridgeImage, source: "maa-bridge", actionText: "来自 MAA 远程截图" });
      return { ok: true, ...getScreenTelemetry() };
    }
    const reason = !entry
      ? "尚未找到 MAA 入口，请先在「本机设置 -> 选择 MAA 入口」中指定。"
      : "未检测到可用的 Python 3（可安装 Python 或配置 .env 中 RIIC_PYTHON）。";
    latest.error = reason;
    emitSchedulerEvent("screen", getScreenTelemetry());
    return { ok: false, error: reason, ...getScreenTelemetry() };
  }

  const exe = await resolveShortcutTarget(entry);
  const root = path.dirname(exe);
  const outPng = livePngPath();
  await mkdir(path.dirname(outPng), { recursive: true });
  const args = [...py.prefixArgs, "-I", SCREEN_PY, root, outPng, ...(withOcr ? ["--ocr"] : [])];

  try {
    const { stdout } = await execFileAsync(py.command, args, { windowsHide: true, timeout: 15000 });
    const result = JSON.parse(stdout.trim());
    if (!result.ok) {
      latest.error = result.error || "抓屏失败";
      emitSchedulerEvent("screen", getScreenTelemetry());
      return { ok: false, error: latest.error, ...getScreenTelemetry() };
    }
    const bytes = await readFile(outPng);
    updateLiveFrame({
      bytes,
      source: "live-grab",
      mode: result.mode || "",
      actionText: withOcr ? `画面已刷新 · OCR 识别 ${result.ocrCount || 0} 处文字` : "实时抓屏正常",
      ocr: result.ocr || [],
    });
    return { ok: true, ...getScreenTelemetry() };
  } catch (err) {
    let parsed = null;
    try {
      parsed = err.stdout ? JSON.parse(err.stdout.trim()) : null;
    } catch {}
    const msg = parsed?.error || "实时画面抓取失败，请确认明日方舟窗口或模拟器正在运行。";
    latest.error = msg;
    emitSchedulerEvent("screen", getScreenTelemetry());
    return { ok: false, error: msg, ...getScreenTelemetry() };
  }
}

export function setMonitorMode({ enabled, intervalMs = 2000, getBridgeImage = null } = {}) {
  const safeInterval = Math.max(1000, Math.min(Number(intervalMs) || 2000, 15000));
  if (monitorTimer) {
    clearInterval(monitorTimer);
    monitorTimer = null;
  }
  monitorState.enabled = Boolean(enabled);
  monitorState.intervalMs = safeInterval;
  if (!monitorState.enabled) {
    emitSchedulerEvent("screen", getScreenTelemetry());
    return getScreenTelemetry();
  }

  const tick = async () => {
    if (!monitorState.enabled || monitorState.capturing) return;
    // Skip duplicate capture if a running MaaCore job updated frame within last 1.2s
    if (latest.activeTask && Date.now() - latest.ts < 1200) return;
    monitorState.capturing = true;
    try {
      await captureLiveScreen({ withOcr: false, fallbackBridgeImage: getBridgeImage?.() || null });
    } finally {
      monitorState.capturing = false;
    }
  };

  void tick();
  monitorTimer = setInterval(tick, safeInterval);
  monitorTimer.unref?.();
  emitSchedulerEvent("screen", getScreenTelemetry());
  return getScreenTelemetry();
}

export function stopScreenMonitor() {
  if (monitorTimer) {
    clearInterval(monitorTimer);
    monitorTimer = null;
  }
  monitorState.enabled = false;
}
