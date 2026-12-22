import ctypes
import json
import os
import struct
import subprocess
import sys
import time
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from win32_window import bring_window_front, find_pc_window, resolve_win32_methods


def resolve_data_dir(override: str = "") -> Path:
    return Path(
        override
        or os.environ.get("RIIC_BUTLER_DATA_DIR")
        or (Path(os.environ.get("LOCALAPPDATA") or str(Path.home())) / "RIIC-Butler")
    )


def atomic_write_bytes(target: Path, payload: bytes):
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(f"{target.name}.{os.getpid()}.tmp")
    tmp.write_bytes(payload)
    os.replace(tmp, target)


def atomic_write_json(target: Path, payload: dict):
    atomic_write_bytes(target, json.dumps(payload, ensure_ascii=False).encode("utf8"))


def target_needs_elevation(hwnd) -> bool:
    if not hwnd or ctypes.windll.shell32.IsUserAnAdmin():
        return False
    kernel32 = ctypes.windll.kernel32
    advapi32 = ctypes.windll.advapi32
    pid = ctypes.c_ulong(0)
    ctypes.windll.user32.GetWindowThreadProcessId(ctypes.c_void_p(hwnd), ctypes.byref(pid))
    if not pid.value:
        return False
    proc = kernel32.OpenProcess(0x1000, False, pid.value)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not proc:
        return ctypes.GetLastError() == 5
    try:
        token = ctypes.c_void_p()
        if not advapi32.OpenProcessToken(proc, 0x0008, ctypes.byref(token)):  # TOKEN_QUERY
            return ctypes.GetLastError() == 5
        try:
            elevated = ctypes.c_uint32(0)
            needed = ctypes.c_uint32(0)
            ok = advapi32.GetTokenInformation(token, 20, ctypes.byref(elevated), ctypes.sizeof(elevated), ctypes.byref(needed))
            if not ok:
                return False
            return bool(elevated.value)
        finally:
            kernel32.CloseHandle(token)
    finally:
        kernel32.CloseHandle(proc)


def pid_is_alive(pid: int) -> bool:
    if not pid or pid <= 0:
        return False
    kernel32 = ctypes.windll.kernel32
    proc = kernel32.OpenProcess(0x1000, False, int(pid))
    if not proc:
        return ctypes.GetLastError() == 5
    try:
        code = ctypes.c_uint32(0)
        if not kernel32.GetExitCodeProcess(proc, ctypes.byref(code)):
            return False
        return code.value == 259  # STILL_ACTIVE
    finally:
        kernel32.CloseHandle(proc)


def ensure_asst_loaded(root: Path, client: str, data_dir: Path):
    sys.path.insert(0, str(root / "Python"))
    from asst.asst import Asst
    if not getattr(Asst, "_Asst__lib", None):
        resource = root / "resource/global" / client
        logs = data_dir / "maa"
        logs.mkdir(parents=True, exist_ok=True)
        if not Asst.load(root, resource if resource.is_dir() else None, logs):
            return None
    return Asst


def capture_pc(root: Path, client: str, connection: dict, data_dir: Path):
    hwnd = find_pc_window()
    if not hwnd:
        return None, "未检测到明日方舟 PC 客户端窗口"
    try:
        Asst = ensure_asst_loaded(root, client, data_dir)
        if not Asst:
            return None, "加载 MaaCore 运行库失败"
        core = Asst()
        attach = getattr(Asst._Asst__lib, "AsstAttachWindow", None)
        snap = getattr(Asst._Asst__lib, "AsstAsyncScreencap", None)
        if not attach or not snap:
            return None, "当前 MaaCore 版本不支持窗口截图绑定"
        attach.argtypes = [ctypes.c_void_p, ctypes.c_void_p] + [ctypes.c_uint64] * 3
        attach.restype = ctypes.c_uint8
        snap.argtypes = [ctypes.c_void_p, ctypes.c_uint8]
        win32 = connection.get("Extras", {}).get("Win32Extra", {})
        capture, alt_capture, mouse, keyboard = resolve_win32_methods(win32, capture_only=True)
        if not any(attach(core._Asst__ptr, hwnd, method, mouse, keyboard) for method in (capture, alt_capture)):
            return None, "无法绑定明日方舟 PC 游戏窗口（若游戏以管理员权限运行，请使用同等权限运行可露希尔）"
        snap(core._Asst__ptr, 1)
        image = core.get_image(16 * 1024 * 1024)
        if not image:
            return None, "PC 客户端窗口返回空画面（可能正在最小化或渲染切换）"
        return image, None
    except Exception as exc:
        return None, f"PC 画面抓取异常：{exc}"


def execute_pc_click(root: Path, client: str, connection: dict, x: int, y: int, data_dir: Path, prefer_seize: bool = False, state: dict | None = None):
    hwnd = find_pc_window()
    if not hwnd:
        return None, "", "未检测到明日方舟 PC 客户端窗口"
    try:
        Asst = ensure_asst_loaded(root, client, data_dir)
        if not Asst:
            return None, "", "加载 MaaCore 运行库失败"
        attach = getattr(Asst._Asst__lib, "AsstAttachWindow", None)
        snap = getattr(Asst._Asst__lib, "AsstAsyncScreencap", None)
        click_fn = getattr(Asst._Asst__lib, "AsstAsyncClick", None)
        if not attach or not snap or not click_fn:
            return None, "", "当前 MaaCore 版本不支持桌面点击接口"
        attach.argtypes = [ctypes.c_void_p, ctypes.c_void_p] + [ctypes.c_uint64] * 3
        attach.restype = ctypes.c_uint8
        snap.argtypes = [ctypes.c_void_p, ctypes.c_uint8]
        click_fn.argtypes = [ctypes.c_void_p, ctypes.c_int32, ctypes.c_int32, ctypes.c_uint8]

        win32 = connection.get("Extras", {}).get("Win32Extra", {})
        capture, alt_capture, mouse, keyboard = resolve_win32_methods(win32, capture_only=False, prefer_seize=prefer_seize)
        method_label = "Seize" if mouse == 1 else "PostMessageWithCursorPos"

        core = state.get("core") if state else None
        if not state or core is None or state.get("hwnd") != hwnd or state.get("mouse") != mouse or state.get("capture") != capture:
            if state:
                state["core"] = None
            core = Asst()
            if mouse == 1:
                bring_window_front(hwnd)
            if not any(attach(core._Asst__ptr, hwnd, method, mouse, keyboard) for method in (capture, alt_capture)):
                return None, method_label, "无法绑定明日方舟 PC 游戏窗口"
            if state is not None:
                state.update({"core": core, "hwnd": hwnd, "mouse": mouse, "capture": capture})
        elif mouse == 1:
            bring_window_front(hwnd)

        click_fn(core._Asst__ptr, int(x), int(y), 1)
        time.sleep(0.35)
        snap(core._Asst__ptr, 1)
        image = core.get_image(16 * 1024 * 1024)
        if not image:
            return None, method_label, "点击后抓屏为空"
        return image, method_label, None
    except Exception as exc:
        if state is not None:
            state["core"] = None
        return None, "", f"PC 点击执行异常：{exc}"


def focus_pc_window(root: Path, client: str, connection: dict, data_dir: Path):
    hwnd = find_pc_window()
    if not hwnd:
        return None, False, "未检测到明日方舟 PC 客户端窗口"
    focused = bring_window_front(hwnd)
    image, err = capture_pc(root, client, connection, data_dir)
    if not image:
        return None, focused, err
    return image, focused, None


def delegate_pc_action(root: Path, out_file: Path, data_dir: Path, parent_pid: int, payload: dict):
    worker_file = data_dir / "pip-worker.json"
    stop_file = data_dir / "pip-worker-stop"
    req_file = data_dir / "pip-click-req.json"
    res_file = data_dir / "pip-click-res.json"
    worker_info = None
    try:
        if worker_file.is_file():
            worker_info = json.loads(worker_file.read_text(encoding="utf8"))
    except Exception:
        worker_info = None

    if not worker_info or not worker_info.get("ready") or not pid_is_alive(int(worker_info.get("pid") or 0)):
        stop_file.unlink(missing_ok=True)
        worker_file.unlink(missing_ok=True)
        args_list = ["-I", str(Path(__file__).resolve()), str(root), str(out_file), f"--data-dir={data_dir}", "--click-worker"]
        if parent_pid > 0:
            args_list.append(f"--parent-pid={parent_pid}")
        command = (
            "$ErrorActionPreference='Stop'; try { "
            "Start-Process -FilePath $env:RIIC_PIP_PY -ArgumentList $env:RIIC_PIP_ARGS "
            "-Verb RunAs -WindowStyle Hidden | Out-Null; exit 0 "
            "} catch { exit 9 }"
        )
        shell = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
        spawned = subprocess.run(
            [str(shell), "-NoProfile", "-NonInteractive", "-Command", command],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            env={**os.environ, "RIIC_PIP_PY": sys.executable, "RIIC_PIP_ARGS": subprocess.list2cmdline(args_list)},
        )
        if spawned.returncode != 0:
            return {"ok": False, "mode": "PC", "error": "游戏以管理员权限运行，需要一次 Windows 管理员授权才能控制游戏窗口。"}
        wait_until = time.monotonic() + 12.0
        ready = False
        while time.monotonic() < wait_until:
            try:
                if worker_file.is_file():
                    info = json.loads(worker_file.read_text(encoding="utf8"))
                    if info.get("ready") and pid_is_alive(int(info.get("pid") or 0)):
                        ready = True
                        break
            except Exception:
                pass
            time.sleep(0.15)
        if not ready:
            return {"ok": False, "mode": "PC", "error": "PC 前台控制助手启动超时"}

    req_id = uuid.uuid4().hex
    res_file.unlink(missing_ok=True)
    atomic_write_json(req_file, {
        "id": req_id,
        "root": str(root),
        "outFile": str(out_file),
        **payload,
    })
    wait_until = time.monotonic() + 12.0
    while time.monotonic() < wait_until:
        try:
            if res_file.is_file():
                res = json.loads(res_file.read_text(encoding="utf8"))
                if res.get("id") == req_id:
                    res_file.unlink(missing_ok=True)
                    return res
        except Exception:
            pass
        time.sleep(0.08)
    return {"ok": False, "mode": "PC", "error": "等待 PC 游戏窗口响应超时"}


def run_click_worker(data_dir: Path, parent_pid: int):
    worker_file = data_dir / "pip-worker.json"
    stop_file = data_dir / "pip-worker-stop"
    req_file = data_dir / "pip-click-req.json"
    res_file = data_dir / "pip-click-res.json"
    stop_file.unlink(missing_ok=True)
    state = {"core": None, "hwnd": None, "mouse": None, "capture": None}
    atomic_write_json(worker_file, {"pid": os.getpid(), "ready": True, "ts": int(time.time() * 1000)})
    last_activity = time.monotonic()
    last_parent_check = 0.0
    try:
        while True:
            if stop_file.exists():
                break
            now = time.monotonic()
            if now - last_activity > 1200:
                break
            if parent_pid > 0 and now - last_parent_check >= 1.5:
                last_parent_check = now
                if not pid_is_alive(parent_pid):
                    break
            if req_file.is_file():
                last_activity = now
                try:
                    req = json.loads(req_file.read_text(encoding="utf8"))
                except Exception:
                    req = None
                req_file.unlink(missing_ok=True)
                if isinstance(req, dict):
                    req_root = Path(req["root"])
                    out_file = Path(req["outFile"])
                    cfg_path = req_root / "config/gui.new.json"
                    if not cfg_path.is_file():
                        atomic_write_json(res_file, {"id": req.get("id"), "ok": False, "mode": "PC", "error": "未找到 config/gui.new.json"})
                        continue
                    settings = json.loads(cfg_path.read_text(encoding="utf-8-sig"))
                    gui = settings["Configurations"][settings["Current"]]["Gui"]
                    connection = gui.get("ConnectSettings", {})
                    client = gui.get("RuntimeSettings", {}).get("ClientType", "Official")
                    if req.get("action") == "focus":
                        image, focused, err = focus_pc_window(req_root, client, connection, data_dir)
                        if image:
                            atomic_write_bytes(out_file, image)
                            atomic_write_json(res_file, {"id": req.get("id"), "ok": True, "mode": "PC", "focused": bool(focused), "bytes": len(image)})
                        else:
                            atomic_write_json(res_file, {"id": req.get("id"), "ok": False, "mode": "PC", "focused": bool(focused), "error": err or "切前台失败"})
                        continue
                    cx = max(0, min(1279, int(req.get("x", 0))))
                    cy = max(0, min(719, int(req.get("y", 0))))
                    image, method_label, err = execute_pc_click(
                        req_root, client, connection, cx, cy, data_dir, prefer_seize=bool(req.get("preferSeize", True)), state=state
                    )
                    if image:
                        atomic_write_bytes(out_file, image)
                        atomic_write_json(res_file, {
                            "id": req.get("id"),
                            "ok": True,
                            "mode": "PC",
                            "method": method_label,
                            "clicked": [cx, cy],
                            "bytes": len(image),
                        })
                    else:
                        atomic_write_json(res_file, {"id": req.get("id"), "ok": False, "mode": "PC", "error": err or "点击失败"})
            time.sleep(0.06)
    finally:
        state["core"] = None
        worker_file.unlink(missing_ok=True)
        stop_file.unlink(missing_ok=True)


def png_dimensions(png_bytes: bytes | None):
    if png_bytes and len(png_bytes) >= 24 and png_bytes[:8] == b"\x89PNG\r\n\x1a\n" and png_bytes[12:16] == b"IHDR":
        w, h = struct.unpack(">II", png_bytes[16:24])
        if w > 0 and h > 0:
            return w, h
    return None


def click_adb(root: Path, connection: dict, x: int, y: int, out_file: Path):
    adb = root / connection.get("AdbPath", "")
    address = str(connection.get("Address", "")).strip()
    if not adb.is_file() or not address:
        return None, "ADB 路径或地址未配置"
    dims = None
    if out_file.is_file():
        try:
            dims = png_dimensions(out_file.read_bytes())
        except Exception:
            dims = None
    if not dims:
        img0, err0 = capture_adb(root, connection)
        if not img0:
            return None, err0
        dims = png_dimensions(img0)
    w, h = dims or (1280, 720)
    px = max(0, min(w - 1, round(x * w / 1280.0)))
    py = max(0, min(h - 1, round(y * h / 720.0)))
    try:
        if ":" in address:
            subprocess.run([str(adb), "connect", address], capture_output=True, timeout=4)
        tap = subprocess.run([str(adb), "-s", address, "shell", "input", "tap", str(px), str(py)], capture_output=True, timeout=6)
        if tap.returncode != 0:
            return None, "ADB 点击命令执行失败"
        time.sleep(0.35)
        return capture_adb(root, connection)
    except Exception as exc:
        return None, f"ADB 点击异常：{exc}"


def capture_adb(root: Path, connection: dict):
    adb = root / connection.get("AdbPath", "")
    address = str(connection.get("Address", "")).strip()
    if not adb.is_file() or not address:
        return None, "MAA 配置中缺少 ADB 路径或模拟器连接地址"
    try:
        if ":" in address:
            subprocess.run([str(adb), "connect", address], capture_output=True, timeout=4)
        res = subprocess.run([str(adb), "-s", address, "exec-out", "screencap", "-p"], capture_output=True, timeout=8)
        png = res.stdout.replace(b"\r\n", b"\n") if res.stdout.startswith(b"\x89PNG\r\n") else res.stdout
        if res.returncode == 0 and png.startswith(b"\x89PNG"):
            return png, None
        return None, "ADB 截图未返回有效 PNG（请确认模拟器已开启明日方舟且 ADB 已连通）"
    except Exception as exc:
        return None, f"ADB 截图异常：{exc}"


def run_ocr(image_bytes: bytes):
    try:
        import cv2
        import numpy as np
        from rapidocr_onnxruntime import RapidOCR
    except Exception:
        return []
    frame = cv2.imdecode(np.frombuffer(image_bytes, dtype=np.uint8), cv2.IMREAD_COLOR)
    if frame is None:
        return []
    h, w = frame.shape[:2]
    scale_x = 1280.0 / max(1, w)
    scale_y = 720.0 / max(1, h)
    reader = RapidOCR(intra_op_num_threads=2, inter_op_num_threads=2)
    lines, _ = reader(frame)
    out = []
    for box, text, score in lines or []:
        if float(score) < 0.65:
            continue
        xs = [p[0] * scale_x for p in box]
        ys = [p[1] * scale_y for p in box]
        out.append({
            "text": str(text).strip(),
            "score": round(float(score), 2),
            "rect": [round(min(xs)), round(min(ys)), round(max(xs) - min(xs)), round(max(ys) - min(ys))],
        })
    return out[:60]


def main():
    if len(sys.argv) < 3:
        print(json.dumps({"ok": False, "error": "缺少参数"}, ensure_ascii=False))
        return 1
    root = Path(sys.argv[1])
    out_file = Path(sys.argv[2])
    flags = sys.argv[3:]
    with_ocr = "--ocr" in flags
    prefer_seize = "--seize" in flags
    is_focus = "--focus" in flags
    is_worker = "--click-worker" in flags
    data_dir_arg = ""
    parent_pid = 0
    click_xy = None
    i = 0
    while i < len(flags):
        flag = flags[i]
        if flag.startswith("--data-dir="):
            data_dir_arg = flag.split("=", 1)[1]
        elif flag.startswith("--parent-pid="):
            try:
                parent_pid = int(flag.split("=", 1)[1])
            except ValueError:
                parent_pid = 0
        elif flag == "--click" and i + 2 < len(flags):
            click_xy = (
                max(0, min(1279, int(round(float(flags[i + 1]))))),
                max(0, min(719, int(round(float(flags[i + 2]))))),
            )
            i += 2
        i += 1
    data_dir = resolve_data_dir(data_dir_arg)

    if is_worker:
        run_click_worker(data_dir, parent_pid)
        return 0

    cfg_path = root / "config/gui.new.json"
    if not cfg_path.is_file():
        print(json.dumps({"ok": False, "error": "未找到 MAA 配置文件 config/gui.new.json"}, ensure_ascii=False))
        return 2

    settings = json.loads(cfg_path.read_text(encoding="utf-8-sig"))
    gui = settings["Configurations"][settings["Current"]]["Gui"]
    connection = gui.get("ConnectSettings", {})
    client = gui.get("RuntimeSettings", {}).get("ClientType", "Official")
    profile = connection.get("Config", "")

    if is_focus:
        if profile != "PC":
            print(json.dumps({"ok": False, "mode": profile or "ADB", "error": "仅 PC 客户端需要切前台窗口"}, ensure_ascii=False))
            return 3
        hwnd = find_pc_window()
        if not hwnd:
            print(json.dumps({"ok": False, "mode": "PC", "error": "未检测到明日方舟 PC 客户端窗口"}, ensure_ascii=False))
            return 3
        if target_needs_elevation(hwnd):
            res = delegate_pc_action(root, out_file, data_dir, parent_pid, {"action": "focus"})
            print(json.dumps(res, ensure_ascii=False))
            return 0 if res.get("ok") else 3
        image, focused, err = focus_pc_window(root, client, connection, data_dir)
        if not image:
            print(json.dumps({"ok": False, "mode": "PC", "focused": bool(focused), "error": err or "切前台失败"}, ensure_ascii=False))
            return 3
        atomic_write_bytes(out_file, image)
        print(json.dumps({"ok": True, "mode": "PC", "focused": bool(focused), "bytes": len(image)}, ensure_ascii=False))
        return 0

    if click_xy is not None:
        cx, cy = click_xy
        if profile == "PC":
            hwnd = find_pc_window()
            if not hwnd:
                print(json.dumps({"ok": False, "mode": "PC", "error": "未检测到明日方舟 PC 客户端窗口"}, ensure_ascii=False))
                return 3
            if target_needs_elevation(hwnd):
                res = delegate_pc_action(
                    root, out_file, data_dir, parent_pid, {"action": "click", "x": int(cx), "y": int(cy), "preferSeize": bool(prefer_seize)}
                )
                print(json.dumps(res, ensure_ascii=False))
                return 0 if res.get("ok") else 3
            image, method_label, err = execute_pc_click(root, client, connection, cx, cy, data_dir, prefer_seize=prefer_seize)
        else:
            method_label = "adb-tap"
            image, err = click_adb(root, connection, cx, cy, out_file)

        if not image:
            print(json.dumps({"ok": False, "mode": profile or "ADB", "method": method_label, "error": err}, ensure_ascii=False))
            return 3
        atomic_write_bytes(out_file, image)
        print(json.dumps({
            "ok": True,
            "mode": profile or "ADB",
            "method": method_label,
            "clicked": [cx, cy],
            "bytes": len(image),
        }, ensure_ascii=False))
        return 0

    if profile == "PC":
        image, err = capture_pc(root, client, connection, data_dir)
    else:
        image, err = capture_adb(root, connection)

    if not image:
        print(json.dumps({"ok": False, "mode": profile or "unknown", "error": err}, ensure_ascii=False))
        return 3

    atomic_write_bytes(out_file, image)

    ocr_lines = run_ocr(image) if with_ocr else []
    print(json.dumps({
        "ok": True,
        "mode": profile or "ADB",
        "bytes": len(image),
        "ocrCount": len(ocr_lines),
        "ocr": ocr_lines,
    }, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
