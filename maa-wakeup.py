import re
import json
import ctypes
import os
from pathlib import Path
import sys
import subprocess
import tempfile
import time


def resolve_win32_methods(win32, capture_only=False, force_mouse=None):
    inputs = {
        "Seize": 1,
        "SendMessage": 2,
        "PostMessage": 4,
        "SendMessageWithCursorPos": 32,
        "PostMessageWithCursorPos": 64,
        "SendMessageWithWindowPos": 128,
        "PostMessageWithWindowPos": 256,
        "AnchoredTouch": 1 << 10,
    }
    if force_mouse is not None:
        mouse = force_mouse
    else:
        configured_mouse = win32.get("MouseMethod")
        # Fullscreen 1920x1080 windows trigger MaaWin32ControlUnit's WithWindowPos single-monitor
        # guard and abort clicks silently; AnchoredTouch stalls 2s when occluded. Use CursorPos.
        if not capture_only and configured_mouse in (None, "PostMessageWithWindowPos", "SendMessageWithWindowPos", "AnchoredTouch"):
            mouse = 64
        else:
            mouse = inputs.get(configured_mouse, 64)
    keyboard = inputs.get(win32.get("KeyboardMethod"), 2)
    configured_capture = win32.get("ScreencapMethod")
    if capture_only:
        capture = 2 if configured_capture == "FramePool" else 16
    elif mouse in (128, 256) or configured_capture != "FramePool":
        capture = 16
    else:
        capture = 2
    alt_capture = 2 if capture == 16 else 16
    return capture, alt_capture, mouse, keyboard


def bring_window_front(hwnd):
    if not hwnd:
        return
    user32 = ctypes.windll.user32
    if user32.IsIconic(hwnd):
        user32.ShowWindow(hwnd, 9)
    user32.BringWindowToTop(hwnd)
    user32.SetForegroundWindow(hwnd)


def wake(root, check_only, client, profile, game="", job=None, data_dir_override=""):
    settings = json.loads((root / "config/gui.new.json").read_text(encoding="utf-8-sig"))
    gui = settings["Configurations"][settings["Current"]]["Gui"]
    connection = gui["ConnectSettings"]
    if job:
        profile = connection["Config"]
        client = gui["RuntimeSettings"]["ClientType"]
        request = json.loads((job / "request.json").read_text(encoding="utf8"))
    data_dir = Path(
        data_dir_override
        or os.environ.get("RIIC_BUTLER_DATA_DIR")
        or (Path(os.environ.get("LOCALAPPDATA") or str(Path.home())) / "RIIC-Butler")
    )
    wake_live_file = data_dir / "wake-live.json"
    wake_stop_file = data_dir / "wake-stop"
    live_png_file = (job / "live.png") if job else (data_dir / "live-screen.png")
    pc = profile == "PC"
    def atomic_write_json(target: Path, payload: dict):
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp = target.with_name(target.name + ".tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf8")
        os.replace(tmp, target)
    def progress(text):
        if job:
            (job / "progress.txt").write_text(text, encoding="utf8")
        else:
            atomic_write_json(wake_live_file, {
                "active": True,
                "task": "StartUp",
                "actionText": text,
                "rect": None,
                "ts": int(time.time() * 1000),
            })
    if pc and not check_only and not ctypes.windll.shell32.IsUserAnAdmin():
        # Match the PC client's integrity level for PrintWindow and background input.
        progress("等待 Windows 管理员授权")
        args_list = ["-I", str(Path(__file__).resolve()), f"--data-dir={data_dir}", str(root), client, profile, game]
        if job:
            args_list.append(str(job))
        args = subprocess.list2cmdline(args_list)
        # Start-Process -Wait also waits for the game launched by the helper.
        # Only the helper's exit code reports whether the wake task completed.
        # Windows PowerShell 5.1 needs the process handle cached before exit.
        command = ("$ErrorActionPreference='Stop'; try { "
                   "$child=Start-Process -FilePath $env:RIIC_WAKE_PY -ArgumentList $env:RIIC_WAKE_ARGS "
                   "-Verb RunAs -WindowStyle Hidden -PassThru; "
                   "$null=$child.Handle; $child.WaitForExit(); exit $child.ExitCode "
                   "} catch { exit 9 }")
        shell = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
        return subprocess.run([str(shell), "-NoProfile", "-NonInteractive", "-Command", command],
                              stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                              env={**os.environ, "RIIC_WAKE_PY": sys.executable,
                                   "RIIC_WAKE_ARGS": args}).returncode
    if not check_only and not job and wake_stop_file.exists():
        return 11
    progress("正在连接游戏窗口" if pc else "正在连接模拟器")
    adb = root / connection.get("AdbPath", "")
    if not pc and (not adb.is_file() or not connection.get("Address")):
        return 2
    sys.path.insert(0, str(root / "Python"))
    from asst.asst import Asst
    from asst.utils import Message

    if check_only:
        return 0
    address = connection.get("Address", "")
    launched_game = False
    hwnd = None
    if pc:
        # Match physical game-client coordinates on monitors with independent scaling.
        user32 = ctypes.windll.user32
        if hasattr(user32, "SetProcessDpiAwarenessContext"):
            user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
        if hasattr(user32, "SetThreadDpiAwarenessContext"):
            user32.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4))
        else:
            user32.SetProcessDPIAware()
        window = ctypes.windll.user32.FindWindowW
        window.argtypes = [ctypes.c_wchar_p, ctypes.c_wchar_p]
        window.restype = ctypes.c_void_p
        hwnd = window("UnityWndClass", "明日方舟") or window("UnityWndClass", "Arknights")
        if not hwnd:
            if not game:
                return 6
            progress("正在启动明日方舟客户端")
            launched_game = True
            os.startfile(game, cwd=str(Path(game).parent))
            deadline = time.monotonic() + 90
            while not hwnd and time.monotonic() < deadline:
                if not job and wake_stop_file.exists():
                    return 11
                time.sleep(1)
                hwnd = window("UnityWndClass", "明日方舟") or window("UnityWndClass", "Arknights")
            if not hwnd:
                return 8
    deadline = time.monotonic() + 90
    while not pc and time.monotonic() < deadline:
        if not job and wake_stop_file.exists():
            return 11
        try:
            if ":" in address:
                subprocess.run([str(adb), "connect", address], capture_output=True, timeout=5)
            ready = subprocess.run([str(adb), "-s", address, "shell", "getprop", "sys.boot_completed"],
                                   capture_output=True, timeout=5)
            if ready.returncode == 0 and ready.stdout.strip() == b"1":
                break
        except subprocess.TimeoutExpired:
            pass
        time.sleep(2)
    else:
        if not pc:
            return 4
    resource = root / "resource/global" / client
    logs = data_dir / "maa"
    logs.mkdir(parents=True, exist_ok=True)
    if not Asst.load(root, resource if resource.is_dir() else None, logs):
        return 3
    if not job and pc and client == "Official":
        # Extend this installed version's StartUp recognition list for the PC notice.
        tasks = json.loads((root / "resource/tasks/tasks.json").read_text(encoding="utf-8-sig"))
        patch = {
            "StartUpThemes": {"next": ["PcDailySupply", "PcNoticeAcknowledgement", "PcStartButton", *tasks["StartUpThemes"]["next"]]},
            "OfflineConfirm": {"next": ["PcHomeCheck", "PcStartButton", "PcNoticeAcknowledgement", "PcDailySupply", *tasks["OfflineConfirm"]["next"]]},
            "PcDailySupply": {
                "algorithm": "OcrDetect", "text": ["今日配给"], "fullMatch": True,
                "roi": [505, 80, 270, 140], "action": "ClickRect", "specificRect": [625, 625, 30, 30],
                "postDelay": 1500, "maxTimes": 2, "next": ["StartUpThemes#next"]
            },
            "PcAlreadyHome": {"baseTask": "PcHomeCheck", "retryTimes": 0},
            "PcHomeCheck": {
                "algorithm": "OcrDetect", "text": ["基建", "干员", "采购中心"], "fullMatch": True,
                "roi": [600, 130, 680, 590], "action": "DoNothing"
            },
            "PcStartButton": {
                "algorithm": "OcrDetect", "text": ["开始唤醒"], "fullMatch": True,
                "roi": [450, 430, 470, 250], "action": "ClickSelf", "maxTimes": 3,
                "postDelay": 2500, "next": ["StartUpThemes#next"]
            },
            "PcNoticeAcknowledgement": {
                "algorithm": "OcrDetect", "text": ["我知道了"], "fullMatch": True,
                "roi": [700, 640, 230, 80], "action": "ClickSelf", "maxTimes": 2,
                "postDelay": 1200, "next": ["StartUpThemes#next"]
            }
        }
        with tempfile.TemporaryDirectory() as folder:
            resource_dir = Path(folder) / "resource"
            resource_dir.mkdir()
            (resource_dir / "tasks.json").write_text(json.dumps(patch), encoding="utf8")
            if not Asst._Asst__lib.AsstLoadResource(os.fsencode(folder)):
                return 3
    if job and request["type"] == "ReadSanity":
        folder = job / "home-navigation"
        resources = folder / "resource"
        resources.mkdir(parents=True)
        route = {"ClosureReturnHome":{"algorithm":"JustReturn","next":[
            "Home","Home@QuickSwitch@ToHome#next","Home@ReturnButtons#next"]}}
        (resources/"tasks.json").write_text(json.dumps(route),encoding="utf8")
        if not Asst._Asst__lib.AsstLoadResource(os.fsencode(folder)):
            return 3
    completed = False
    failed = False
    settlements = []
    observation = None
    recruit_rows = None
    repeated_menu = 0
    last_menu = None
    wake_repeated_click = 0
    wake_last_click = None
    wake_loop_aborted = False
    fallback_to_seize = False
    active_mouse = 64

    def write_live_state(action_text="", task_name="", rect=None, active=True):
        if job:
            payload = {"task": task_name or request["type"], "actionText": action_text, "rect": rect, "ts": int(time.time() * 1000)}
            atomic_write_json(job / "live.json", payload)
        else:
            atomic_write_json(wake_live_file, {
                "active": active,
                "task": task_name or "StartUp",
                "actionText": action_text,
                "rect": rect,
                "ts": int(time.time() * 1000),
            })

    def extract_rect(details_obj):
        if not isinstance(details_obj, dict):
            return None
        for key in ("rect", "box", "roi"):
            val = details_obj.get(key)
            if isinstance(val, list) and len(val) == 4 and all(isinstance(x, (int, float)) for x in val):
                return [round(float(x)) for x in val]
        return None

    def grab_live_frame(snap_fn):
        if not snap_fn:
            return
        try:
            snap_fn(core._Asst__ptr, 1)
            raw_img = core.get_image(16 * 1024 * 1024)
            if raw_img:
                live_png_file.parent.mkdir(parents=True, exist_ok=True)
                img_tmp = live_png_file.with_name(live_png_file.name + ".tmp")
                img_tmp.write_bytes(raw_img)
                os.replace(img_tmp, live_png_file)
        except Exception:
            pass

    @Asst.CallBackType
    def callback(message, details, _):
        nonlocal completed, failed, observation, recruit_rows, repeated_menu, last_menu
        nonlocal wake_repeated_click, wake_last_click, wake_loop_aborted, fallback_to_seize
        if message == Message.SubTaskStart.value:
            event = json.loads(details)
            step = event.get("details", {})
            task_name = step.get("task", "") or (event.get("first") or [""])[0]
            rect = extract_rect(step)
            if task_name:
                label = f"正在执行：{task_name}"
                if not job and step.get("action") in {"ClickSelf", "ClickRect"}:
                    key = (tuple(event.get("first", [])), task_name)
                    wake_repeated_click = wake_repeated_click + 1 if key == wake_last_click else 1
                    wake_last_click = key
                    label = f"正在点击 {task_name}（第 {wake_repeated_click} 次）"
                    if pc and active_mouse != 1 and wake_repeated_click >= 3:
                        fallback_to_seize = True
                    else:
                        limit = 8 if task_name in {"GameStart", "StartUp@GameStart"} else 10
                        if wake_repeated_click >= limit:
                            wake_loop_aborted = True
                elif not job and step.get("action") == "DoNothing":
                    wake_repeated_click = 0
                write_live_state(label, task_name, rect, active=True)
        elif message == Message.SubTaskExtraInfo.value:
            event = json.loads(details)
            rect = extract_rect(event.get("details"))
            if rect:
                write_live_state(f"识别命中：{event.get('what', '')}", event.get("what", ""), rect, active=True)
        if job:
            if request["type"] in {"Depot", "OperBox"} and message == Message.SubTaskStart.value:
                event = json.loads(details)
                step = event.get("details", {})
                if step.get("action") in {"ClickSelf", "ClickRect"}:
                    current = (tuple(event.get("first", [])), step.get("task"))
                    repeated_menu = repeated_menu + 1 if current == last_menu else 1
                    last_menu = current
                    target = "仓库" if request["type"] == "Depot" else "干员列表"
                    progress(f"正在进入{target}（{current[1]}，第 {repeated_menu} 次）")
            if request["type"] == "Fight" and message == Message.SubTaskStart.value:
                event = json.loads(details)
                task = event.get("details", {}).get("task", "")
                if event.get("first") == ["StageBegin"]:
                    is_menu = task.split("@")[-1] == "Open"
                    repeated_menu = repeated_menu + 1 if is_menu else 0
                    if is_menu:
                        progress(f"正在打开终端导航（第 {repeated_menu} 次）")
            if request["type"] == "Fight" and message == Message.SubTaskExtraInfo.value:
                event = json.loads(details)
                if event.get("what") == "StageDrops":
                    payload = event["details"]
                    settlements.append({"stage":payload.get("stage", {}).get("stageCode"),
                                        "drops":payload.get("drops", [])})
                    (job/"fight-results.json").write_text(json.dumps(settlements),encoding="utf8")
            if message == Message.TaskChainCompleted.value:
                completed = True
            elif message == Message.TaskChainError.value:
                failed = True
            elif message == Message.SubTaskExtraInfo.value and request.get("recruitCalc"):
                event = json.loads(details)
                if event.get("what") == "RecruitResult":
                    recruit_rows = [{"level": row.get("level"), "tags": row.get("tags", []),
                                    "opers": [op.get("name", "") for op in row.get("opers", [])]}
                                   for row in event.get("details", {}).get("result", [])]
            elif message == Message.SubTaskExtraInfo.value and request["type"] in {"Depot", "OperBox"}:
                event = json.loads(details)
                payload = event.get("details", {})
                if event.get("what") == "OperBoxInfo":
                    progress(f"正在识别干员，已读到 {len(payload.get('own_opers', []))} 名")
                if event.get("what") == "DepotInfo":
                    data = payload.get("data", {})
                    data = json.loads(data) if isinstance(data, str) else data
                    progress(f"正在识别仓库，已读到 {len(data)} 种物品")
                if event.get("what") == request["type"] + "Info" and payload.get("done") is True:
                    if request["type"] == "Depot":
                        values = payload.get("data", {})
                        values = json.loads(values) if isinstance(values, str) else values
                        observation = {k:v for k,v in values.items() if isinstance(v,int) and v >= 0}
                    else:
                        observation = [{k:op[k] for k in ("id","name","elite","level","potential","rarity") if k in op}
                                       for op in payload.get("own_opers", []) if op.get("id") and op.get("name")]
            return
        if message == Message.TaskChainCompleted.value:
            completed = json.loads(details).get("taskchain") == ("Custom" if pc and client == "Official" else "StartUp")
        elif message == Message.TaskChainError.value:
            failed = True

    pip_click_file = data_dir / "pip-click.json"
    pip_click_res_file = data_dir / "pip-click-result.json"
    win32_cfg = connection.get("Extras", {}).get("Win32Extra", {}) if pc else {}
    capture_only = bool(job and request["type"] == "Capture")
    attach_fn = getattr(Asst._Asst__lib, "AsstAttachWindow", None) if pc else None
    if pc and not attach_fn:
        return 7
    if pc:
        attach_fn.argtypes = [ctypes.c_void_p, ctypes.c_void_p] + [ctypes.c_uint64] * 3
        attach_fn.restype = ctypes.c_uint8
    snap_fn = getattr(Asst._Asst__lib, "AsstAsyncScreencap", None)
    if snap_fn:
        snap_fn.argtypes = [ctypes.c_void_p, ctypes.c_uint8]
    click_fn = getattr(Asst._Asst__lib, "AsstAsyncClick", None)
    if click_fn:
        click_fn.argtypes = [ctypes.c_void_p, ctypes.c_int32, ctypes.c_int32, ctypes.c_uint8]

    def attach_core(force_mouse=None):
        nonlocal active_mouse
        inst = Asst(callback=callback)
        if pc:
            capture, alt_capture, mouse_val, keyboard_val = resolve_win32_methods(
                win32_cfg, capture_only=capture_only, force_mouse=force_mouse
            )
            active_mouse = mouse_val
            if mouse_val == 1:
                bring_window_front(hwnd)
            if not any(attach_fn(inst._Asst__ptr, hwnd, method, mouse_val, keyboard_val) for method in (capture, alt_capture)):
                return None, 7
            return inst, 0
        if not inst.connect(str(adb), address, profile):
            return None, 4
        return inst, 0

    core, attach_err = attach_core()
    if attach_err:
        return attach_err
    if job and pc and request["type"] in {"Depot", "OperBox", "ReadSanity", "Fight"}:
        progress("已绑定游戏窗口，正在前往指定关卡" if request["type"] == "Fight" else "已绑定明日方舟游戏窗口，正在开始识别")

    def handle_pending_pip_click():
        if not click_fn or not pip_click_file.exists():
            return
        try:
            req = json.loads(pip_click_file.read_text(encoding="utf8"))
        except Exception:
            req = None
        try:
            pip_click_file.unlink(missing_ok=True)
        except Exception:
            pass
        if not isinstance(req, dict):
            return
        cx = max(0, min(1279, int(round(float(req.get("x", 0))))))
        cy = max(0, min(719, int(round(float(req.get("y", 0))))))
        if pc and (req.get("preferSeize") or active_mouse == 1):
            bring_window_front(hwnd)
        click_fn(core._Asst__ptr, cx, cy, 1)
        time.sleep(0.35)
        grab_live_frame(snap_fn)
        atomic_write_json(pip_click_res_file, {
            "id": req.get("id", ""),
            "ok": True,
            "mode": "PC" if pc else profile,
            "method": "Seize" if active_mouse == 1 else ("PostMessageWithCursorPos" if pc else "ADB"),
            "clicked": [cx, cy],
        })

    def poll_until_done(deadline_sec=None, allow_seize_fallback=False):
        last_frame_at = 0.0
        end_at = (time.monotonic() + deadline_sec) if deadline_sec else None
        while core.running():
            handle_pending_pip_click()
            if job and repeated_menu >= 8:
                core.stop()
                return 12
            if allow_seize_fallback and not job and pc and fallback_to_seize and active_mouse != 1:
                core.stop()
                return "FALLBACK_SEIZE"
            if not job and wake_loop_aborted:
                core.stop()
                return 12
            if wake_stop_file.exists() or (job and (job / "stop").exists()):
                core.stop()
                return 11
            now = time.monotonic()
            if end_at and now > end_at:
                core.stop()
                return 13
            if snap_fn and now - last_frame_at >= 1.0:
                last_frame_at = now
                grab_live_frame(snap_fn)
            time.sleep(0.25)
        return None

    if job:
        if request["type"] == "ReadSanity":
            try:
                import cv2
                import numpy as np
                from rapidocr_onnxruntime import RapidOCR
            except ImportError:
                return 17
            progress("正在通过游戏内导航返回主页")
            if not core.append_task("Custom", {"task_names":["ClosureReturnHome"]}) or not core.start():
                return 18
            deadline = time.monotonic() + 35
            while core.running():
                if (job/"stop").exists() or time.monotonic()>deadline:
                    core.stop()
                    return 11 if (job/"stop").exists() else 18
                time.sleep(0.2)
            if not completed or failed:
                return 18
            progress("正在读取主页终端卡片上的理智")
            reader = RapidOCR(intra_op_num_threads=2, inter_op_num_threads=2)
            snap = Asst._Asst__lib.AsstAsyncScreencap
            snap.argtypes = [ctypes.c_void_p, ctypes.c_uint8]
            for _ in range(3):
                snap(core._Asst__ptr, 1)
                raw = core.get_image(16 * 1024 * 1024)
                if not raw:
                    continue
                frame = cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), cv2.IMREAD_COLOR)
                frame = cv2.resize(frame, (1280,720))
                def numbers(box, pattern):
                    x,y,w,h = box
                    crop = cv2.resize(frame[y:y+h,x:x+w],None,fx=2,fy=2)
                    lines, _ = reader(crop)
                    values = set()
                    for _, text, score in lines or []:
                        match = re.fullmatch(pattern, re.sub(r"\s+", "", text))
                        if match and float(score)>=0.8:
                            values.add(int(match[1]))
                    return values
                limits = numbers((728,224,168,50), r"理智[/／](\d{1,3})")
                if len(limits)==1 and min(limits)>0:
                    current = numbers((727,124,168,107), r"[+＋]?(\d{1,4})")
                    if len(current)==1:
                        cv2.imwrite(str(job/"screen.png"),frame[95:285,695:1030])
                        (job/"sanity.json").write_text(json.dumps([current.pop(),limits.pop()]),encoding="utf8")
                        return 0
                time.sleep(0.4)
            return 16
        if request["type"] == "Capture":
            snap = Asst._Asst__lib.AsstAsyncScreencap
            snap.argtypes = [ctypes.c_void_p, ctypes.c_uint8]
            snap(core._Asst__ptr, 1)
            image = core.get_image(16 * 1024 * 1024)
            if not image:
                return 5
            (job / "screen.png").write_bytes(image)
            return 0
        if (job / "stop").exists():
            return 11
        if request["type"] in {"StartUp", "CloseDown"}:
            request["params"].setdefault("client_type", client)
        # SingleStep caches the stage inside MaaCore; keep consecutive commands in one instance.
        batch = request.get("sequence") if request["type"] == "SingleStep" else None
        for params in batch or [request["params"]]:
            if not core.append_task(request["type"], params):
                return 5
        if not core.start():
            return 5
        interrupted = poll_until_done()
        if interrupted is not None:
            return interrupted
        if request.get("recruitCalc"):
            if recruit_rows is None:
                return 5
            (job / "recruit.json").write_text(json.dumps(recruit_rows, ensure_ascii=False), encoding="utf8")
        if request["type"] in {"Depot", "OperBox"}:
            if observation is None:
                return 5
            (job / "result.json").write_text(json.dumps({"kind":request["type"],"data":observation,
                "at":int(time.time()*1000),"client":client}, ensure_ascii=False), encoding="utf8")
        return 0 if completed and not failed else 5
    try:
        if pc and client == "Official" and not launched_game:
            progress("正在检查游戏是否已在主界面")
            if not core.append_task("Custom", {"task_names": ["PcAlreadyHome"]}) or not core.start():
                return 5
            interrupted = poll_until_done(deadline_sec=40)
            if interrupted is not None:
                return interrupted
            if completed:
                grab_live_frame(snap_fn)
                write_live_state("已在游戏主界面", "PcAlreadyHome", active=False)
                return 0
            completed = False
            failed = False
        wake_deadline = time.monotonic() + 240
        for attempt in (0, 1):
            progress("正在执行开始唤醒流程" if attempt == 0 else "后台点击未推进，已自动切换前台点击模式 (Seize)")
            if not core.append_task("StartUp", {"client_type": client, "start_game_enabled": not pc}):
                return 5
            if pc and client == "Official" and not core.append_task("Custom", {"task_names": ["PcHomeCheck"]}):
                return 5
            if not core.start():
                return 5
            remaining = max(30, int(wake_deadline - time.monotonic()))
            interrupted = poll_until_done(deadline_sec=remaining, allow_seize_fallback=(attempt == 0))
            if interrupted == "FALLBACK_SEIZE" and attempt == 0 and pc:
                core = None
                completed = False
                failed = False
                wake_repeated_click = 0
                wake_last_click = None
                wake_loop_aborted = False
                fallback_to_seize = False
                core, attach_err = attach_core(force_mouse=1)
                if attach_err:
                    return attach_err
                continue
            if interrupted is not None:
                return interrupted
            break
        grab_live_frame(snap_fn)
        if completed and pc and os.environ.get("RIIC_WAKE_PROOF") and live_png_file.is_file():
            Path(os.environ["RIIC_WAKE_PROOF"]).write_bytes(live_png_file.read_bytes())
        return 0 if completed and not failed else 5
    finally:
        write_live_state(
            "唤醒已完成" if completed and not failed else "唤醒已结束",
            "StartUp",
            active=False,
        )


def _cli_entry(argv):
    data_dir_arg = ""
    pos = []
    for arg in argv[1:]:
        if arg.startswith("--data-dir="):
            data_dir_arg = arg.split("=", 1)[1]
        elif arg != "--check":
            pos.append(arg)
    check_only = "--check" in argv[1:]
    return wake(
        Path(pos[0]),
        check_only,
        pos[1] if len(pos) > 1 else "",
        pos[2] if len(pos) > 2 else "",
        pos[3] if len(pos) > 3 else "",
        Path(pos[4]) if len(pos) > 4 else None,
        data_dir_override=data_dir_arg,
    )


if __name__ == "__main__":
    sys.exit(_cli_entry(sys.argv))
