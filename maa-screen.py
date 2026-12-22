import ctypes
import json
import os
import subprocess
import sys
from pathlib import Path


def capture_pc(root: Path):
    user32 = ctypes.windll.user32
    if hasattr(user32, "SetProcessDpiAwarenessContext"):
        user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
    find_window = user32.FindWindowW
    find_window.argtypes = [ctypes.c_wchar_p, ctypes.c_wchar_p]
    find_window.restype = ctypes.c_void_p
    hwnd = find_window("UnityWndClass", "明日方舟") or find_window("UnityWndClass", "Arknights")
    if not hwnd:
        return None, "未检测到明日方舟 PC 客户端窗口"

    sys.path.insert(0, str(root / "Python"))
    try:
        from asst.asst import Asst
        core = Asst()
        attach = getattr(Asst._Asst__lib, "AsstAttachWindow", None)
        snap = getattr(Asst._Asst__lib, "AsstAsyncScreencap", None)
        if not attach or not snap:
            return None, "当前 MaaCore 版本不支持窗口截图绑定"
        attach.argtypes = [ctypes.c_void_p, ctypes.c_void_p] + [ctypes.c_uint64] * 3
        attach.restype = ctypes.c_uint8
        snap.argtypes = [ctypes.c_void_p, ctypes.c_uint8]
        keyboard = 2
        mouse = 1 << 10
        if not any(attach(core._Asst__ptr, hwnd, method, mouse, keyboard) for method in (2, 16)):
            return None, "无法绑定明日方舟 PC 游戏窗口（若游戏以管理员权限运行，请使用同等权限运行可露希尔）"
        snap(core._Asst__ptr, 1)
        image = core.get_image(16 * 1024 * 1024)
        if not image:
            return None, "PC 客户端窗口返回空画面（可能正在最小化或渲染切换）"
        return image, None
    except Exception as exc:
        return None, f"PC 画面抓取异常：{exc}"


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
    with_ocr = "--ocr" in sys.argv[3:]

    cfg_path = root / "config/gui.new.json"
    if not cfg_path.is_file():
        print(json.dumps({"ok": False, "error": "未找到 MAA 配置文件 config/gui.new.json"}, ensure_ascii=False))
        return 2

    settings = json.loads(cfg_path.read_text(encoding="utf-8-sig"))
    gui = settings["Configurations"][settings["Current"]]["Gui"]
    connection = gui.get("ConnectSettings", {})
    profile = connection.get("Config", "")

    if profile == "PC":
        image, err = capture_pc(root)
    else:
        image, err = capture_adb(root, connection)

    if not image:
        print(json.dumps({"ok": False, "mode": profile or "unknown", "error": err}, ensure_ascii=False))
        return 3

    out_file.parent.mkdir(parents=True, exist_ok=True)
    tmp = out_file.with_suffix(".tmp")
    tmp.write_bytes(image)
    os.replace(tmp, out_file)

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
