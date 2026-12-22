import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { access, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
export const REPO_ROOT = path.dirname(fileURLToPath(import.meta.url));

let envLoaded = false;
export function loadDotEnv(root = REPO_ROOT) {
  if (envLoaded) return;
  envLoaded = true;
  const envFile = path.join(root, ".env");
  if (!existsSync(envFile)) return;
  try {
    const raw = readFileSync(envFile, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (!Object.hasOwn(process.env, key) && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
        process.env[key] = val;
      }
    }
  } catch {}
}

export function appDataDir() {
  const custom = process.env.RIIC_BUTLER_DATA_DIR?.trim();
  if (custom) return path.resolve(REPO_ROOT, custom);
  if (process.env.LOCALAPPDATA?.trim()) {
    return path.join(process.env.LOCALAPPDATA.trim(), "RIIC-Butler");
  }
  return path.join(homedir(), ".riic-butler");
}

export function resolveKnowledgeRoot() {
  const envDir = process.env.RIIC_BUTLER_KB_DIR?.trim();
  if (envDir) return path.resolve(REPO_ROOT, envDir);
  const userKb = path.join(homedir(), "Documents", "knowledge", "RIIC-knowledge");
  if (existsSync(path.join(userKb, "docs"))) return userKb;
  return REPO_ROOT;
}

let cachedPython = null;
export async function resolvePythonExecutable({ refresh = false } = {}) {
  if (cachedPython && !refresh) return cachedPython;
  const candidates = [];
  if (process.env.RIIC_PYTHON?.trim()) candidates.push({ cmd: process.env.RIIC_PYTHON.trim(), args: [] });
  candidates.push(
    { cmd: "python", args: [] },
    { cmd: "py", args: ["-3"] },
    { cmd: "python3", args: [] }
  );
  if (process.platform === "win32") {
    const localPy = path.join(process.env.LOCALAPPDATA || homedir(), "Programs", "Python");
    for (const ver of ["Python313", "Python312", "Python311", "Python310"]) {
      const exe = path.join(localPy, ver, "python.exe");
      if (existsSync(exe)) candidates.push({ cmd: exe, args: [] });
    }
  }

  for (const cand of candidates) {
    try {
      const { stdout } = await execFileAsync(
        cand.cmd,
        [...cand.args, "-c", "import sys; print(sys.executable)"],
        { windowsHide: true, timeout: 4000 }
      );
      const exePath = stdout.trim();
      if (exePath) {
        cachedPython = { command: cand.cmd, prefixArgs: cand.args, executable: exePath };
        return cachedPython;
      }
    } catch {}
  }
  return null;
}

async function fileExists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

export async function resolveShortcutTarget(entry) {
  if (!entry) return null;
  if (!entry.toLowerCase().endsWith(".lnk") || process.platform !== "win32") return entry;
  try {
    const ps = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const cmd = "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); (New-Object -ComObject WScript.Shell).CreateShortcut($env:MAA_LINK).TargetPath";
    const { stdout } = await execFileAsync(ps, ["-NoProfile", "-NonInteractive", "-Command", cmd], {
      windowsHide: true,
      timeout: 4000,
      env: { ...process.env, MAA_LINK: entry },
    });
    return stdout.trim() || entry;
  } catch {
    return entry;
  }
}

export async function checkPythonCapabilities(pythonInfo) {
  if (!pythonInfo) return { available: false, rapidocr: false, cv2: false };
  try {
    const probe = "import json; mods={}; [mods.__setitem__(m, __import__(m) is not None) for m in ()]; " +
      "def has(m):\n try: __import__(m); return True\n except Exception: return False\n" +
      "print(json.dumps({'cv2':has('cv2'),'rapidocr':has('rapidocr_onnxruntime'),'numpy':has('numpy')}))";
    const { stdout } = await execFileAsync(
      pythonInfo.command,
      [...pythonInfo.prefixArgs, "-c", probe],
      { windowsHide: true, timeout: 6000 }
    );
    return { available: true, executable: pythonInfo.executable, ...JSON.parse(stdout.trim()) };
  } catch {
    return { available: true, executable: pythonInfo.executable, cv2: false, rapidocr: false, numpy: false };
  }
}

export async function inspectMaaInstallation(entry) {
  if (!entry) return { found: false };
  const target = await resolveShortcutTarget(entry);
  const root = path.dirname(target);
  const coreDll = path.join(root, "MaaCore.dll");
  const pyBinding = path.join(root, "Python", "asst", "asst.py");
  const guiConfig = path.join(root, "config", "gui.new.json");
  const [hasExe, hasCore, hasPy, hasConfig] = await Promise.all([
    fileExists(target),
    fileExists(coreDll),
    fileExists(pyBinding),
    fileExists(guiConfig),
  ]);
  let gui = null;
  if (hasConfig) {
    try {
      const parsed = JSON.parse((await readFile(guiConfig, "utf8")).replace(/^\uFEFF/, ""));
      const current = parsed.Configurations?.[parsed.Current]?.Gui;
      gui = {
        configName: parsed.Current || "Default",
        clientType: current?.RuntimeSettings?.ClientType || "",
        connectConfig: current?.ConnectSettings?.Config || "",
        address: current?.ConnectSettings?.Address || "",
      };
    } catch {}
  }
  return {
    found: hasExe,
    entry,
    executable: target,
    root,
    hasCoreDll: hasCore,
    hasPythonBinding: hasPy,
    hasConfig,
    gui,
  };
}
