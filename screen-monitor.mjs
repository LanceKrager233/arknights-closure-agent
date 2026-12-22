import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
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
  const args = [...py.prefixArgs, "-I", SCREEN_PY, root, outPng, `--data-dir=${appDataDir()}`, ...(withOcr ? ["--ocr"] : [])];

  try {
    const { stdout } = await execFileAsync(py.command, args, { windowsHide: true, timeout: 15000, env: { ...process.env, RIIC_BUTLER_DATA_DIR: appDataDir() } });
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
    // Preserve active live stream frame/status when running an elevated MaaCore session
    if (latest.activeTask && Date.now() - latest.ts < 5000 && latest.bytes?.length) {
      return { ok: true, ...getScreenTelemetry() };
    }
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

export async function clickLiveScreen({ x, y, preferSeize = false } = {}) {
  const numX = Number(x);
  const numY = Number(y);
  if (!Number.isFinite(numX) || !Number.isFinite(numY) || numX < 0 || numX >= 1280 || numY < 0 || numY >= 720) {
    return { ok: false, status: 400, error: "点击坐标无效，应在 1280×720 范围内。", ...getScreenTelemetry() };
  }
  const cx = Math.max(0, Math.min(1279, Math.round(numX)));
  const cy = Math.max(0, Math.min(719, Math.round(numY)));
  const dataDir = appDataDir();
  const outPng = livePngPath();
  await mkdir(path.dirname(outPng), { recursive: true });

  // Forward click to active MaaCore wake/job loop when one already holds the window.
  if (latest.activeTask) {
    const clickReqPath = path.join(dataDir, "pip-click.json");
    const clickResPath = path.join(dataDir, "pip-click-result.json");
    const id = randomUUID();
    await rm(clickResPath, { force: true }).catch(() => {});
    const tmpReq = `${clickReqPath}.${process.pid}.tmp`;
    await writeFile(tmpReq, JSON.stringify({ id, x: cx, y: cy, preferSeize: Boolean(preferSeize) }), "utf8");
    await rename(tmpReq, clickReqPath);
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const res = await readFile(clickResPath, "utf8").then(JSON.parse).catch(() => null);
      if (res?.id === id) {
        await rm(clickResPath, { force: true }).catch(() => {});
        const bytes = await readFile(outPng).catch(() => null);
        updateLiveFrame({
          bytes: bytes || undefined,
          source: "pip-click",
          mode: res.mode || latest.mode,
          activeTask: latest.activeTask,
          actionText: `已向运行中任务转发点击 (${cx}, ${cy})`,
          rect: [Math.max(0, cx - 18), Math.max(0, cy - 18), 36, 36],
        });
        return { ok: true, clicked: [cx, cy], method: res.method || "MaaCore", ...getScreenTelemetry() };
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    return { ok: false, error: "当前任务忙，点击转发超时。", ...getScreenTelemetry() };
  }

  const py = await resolvePythonExecutable();
  const entry = await findMaaEntry().catch(() => null);
  if (!py || !entry) {
    const error = !entry
      ? "尚未找到 MAA 入口，请先在「本机设置 -> 选择 MAA 入口」中指定。"
      : "未检测到可用的 Python 3（可安装 Python 或配置 .env 中 RIIC_PYTHON）。";
    latest.error = error;
    emitSchedulerEvent("screen", getScreenTelemetry());
    return { ok: false, status: 400, error, ...getScreenTelemetry() };
  }

  const exe = await resolveShortcutTarget(entry);
  const root = path.dirname(exe);
  const args = [
    ...py.prefixArgs,
    "-I",
    SCREEN_PY,
    root,
    outPng,
    `--data-dir=${dataDir}`,
    `--parent-pid=${process.pid}`,
    "--click",
    String(cx),
    String(cy),
    ...(preferSeize ? ["--seize"] : []),
  ];

  try {
    const { stdout } = await execFileAsync(py.command, args, {
      windowsHide: true,
      timeout: 20000,
      env: { ...process.env, RIIC_BUTLER_DATA_DIR: dataDir },
    });
    const result = JSON.parse(stdout.trim());
    if (!result.ok) {
      latest.error = result.error || "小窗点击失败";
      emitSchedulerEvent("screen", getScreenTelemetry());
      return { ok: false, error: latest.error, ...getScreenTelemetry() };
    }
    const bytes = await readFile(outPng);
    updateLiveFrame({
      bytes,
      source: "pip-click",
      mode: result.mode || "",
      actionText: `已点击 (${cx}, ${cy}) · ${result.method || "Click"}`,
      rect: [Math.max(0, cx - 18), Math.max(0, cy - 18), 36, 36],
    });
    return { ok: true, clicked: [cx, cy], method: result.method || "", ...getScreenTelemetry() };
  } catch (err) {
    let parsed = null;
    try {
      parsed = err.stdout ? JSON.parse(err.stdout.trim()) : null;
    } catch {}
    const msg = parsed?.error || "小窗点击失败，请确认明日方舟窗口或模拟器正在运行。";
    latest.error = msg;
    emitSchedulerEvent("screen", getScreenTelemetry());
    return { ok: false, error: msg, ...getScreenTelemetry() };
  }
}

export function stopScreenMonitor() {
  if (monitorTimer) {
    clearInterval(monitorTimer);
    monitorTimer = null;
  }
  monitorState.enabled = false;
  void writeFile(path.join(appDataDir(), "pip-worker-stop"), "stop", "utf8").catch(() => {});
}
