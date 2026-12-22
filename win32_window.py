import ctypes
import os
import time


WIN32_INPUTS = {
    "Seize": 1,
    "SendMessage": 2,
    "PostMessage": 4,
    "SendMessageWithCursorPos": 32,
    "PostMessageWithCursorPos": 64,
    "SendMessageWithWindowPos": 128,
    "PostMessageWithWindowPos": 256,
    "AnchoredTouch": 1 << 10,
}


def resolve_win32_methods(
    win32: dict,
    capture_only: bool = False,
    force_mouse: int | None = None,
    prefer_seize: bool | None = None,
):
    """Resolve Win32 MaaCore capture/mouse/keyboard flags.

    Defaults interactive desktop automation to foreground Seize (1) unless
    explicitly overridden by prefer_seize=False or RIIC_WIN32_BACKGROUND=1.
    """
    configured_mouse = (win32 or {}).get("MouseMethod")
    if force_mouse is not None:
        mouse = int(force_mouse)
    elif prefer_seize is True:
        mouse = 1
    elif prefer_seize is False:
        mouse = 64
    elif not capture_only:
        if os.environ.get("RIIC_WIN32_BACKGROUND") == "1":
            if configured_mouse in (None, "PostMessageWithWindowPos", "SendMessageWithWindowPos", "AnchoredTouch"):
                mouse = 64
            else:
                mouse = WIN32_INPUTS.get(configured_mouse, 64)
        else:
            mouse = 1
    else:
        mouse = WIN32_INPUTS.get(configured_mouse, 64)

    keyboard = WIN32_INPUTS.get((win32 or {}).get("KeyboardMethod"), 2)
    configured_capture = (win32 or {}).get("ScreencapMethod")
    capture = 2 if configured_capture == "FramePool" and mouse not in (128, 256) else 16
    alt_capture = 16 if capture == 2 else 2
    return capture, alt_capture, mouse, keyboard


def enable_dpi_awareness():
    user32 = ctypes.windll.user32
    if hasattr(user32, "SetProcessDpiAwarenessContext"):
        user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
    if hasattr(user32, "SetThreadDpiAwarenessContext"):
        user32.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4))
    elif hasattr(user32, "SetProcessDPIAware"):
        user32.SetProcessDPIAware()


def find_pc_window():
    enable_dpi_awareness()
    find_window = ctypes.windll.user32.FindWindowW
    find_window.argtypes = [ctypes.c_wchar_p, ctypes.c_wchar_p]
    find_window.restype = ctypes.c_void_p
    return find_window("UnityWndClass", "明日方舟") or find_window("UnityWndClass", "Arknights")


def _configure_user32_signatures(user32, kernel32):
    user32.IsIconic.argtypes = [ctypes.c_void_p]
    user32.IsIconic.restype = ctypes.c_bool
    user32.ShowWindow.argtypes = [ctypes.c_void_p, ctypes.c_int]
    user32.ShowWindow.restype = ctypes.c_bool
    user32.GetForegroundWindow.argtypes = []
    user32.GetForegroundWindow.restype = ctypes.c_void_p
    user32.GetWindowThreadProcessId.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_ulong)]
    user32.GetWindowThreadProcessId.restype = ctypes.c_ulong
    user32.AttachThreadInput.argtypes = [ctypes.c_ulong, ctypes.c_ulong, ctypes.c_bool]
    user32.AttachThreadInput.restype = ctypes.c_bool
    user32.BringWindowToTop.argtypes = [ctypes.c_void_p]
    user32.BringWindowToTop.restype = ctypes.c_bool
    user32.SetForegroundWindow.argtypes = [ctypes.c_void_p]
    user32.SetForegroundWindow.restype = ctypes.c_bool
    user32.AllowSetForegroundWindow.argtypes = [ctypes.c_ulong]
    user32.AllowSetForegroundWindow.restype = ctypes.c_bool
    user32.SetWindowPos.argtypes = [
        ctypes.c_void_p,
        ctypes.c_void_p,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_uint,
    ]
    user32.SetWindowPos.restype = ctypes.c_bool
    user32.keybd_event.argtypes = [ctypes.c_ubyte, ctypes.c_ubyte, ctypes.c_ulong, ctypes.c_void_p]
    kernel32.GetCurrentThreadId.argtypes = []
    kernel32.GetCurrentThreadId.restype = ctypes.c_ulong


def bring_window_front(hwnd) -> bool:
    """Reliably restore and raise the game window above foreground browser windows."""
    if not hwnd:
        return False
    hwnd_val = hwnd.value if isinstance(hwnd, ctypes.c_void_p) else int(hwnd)
    if not hwnd_val:
        return False
    user32 = ctypes.windll.user32
    kernel32 = ctypes.windll.kernel32
    _configure_user32_signatures(user32, kernel32)
    hwnd_p = ctypes.c_void_p(hwnd_val)

    was_fg = (user32.GetForegroundWindow() or 0) == hwnd_val
    if user32.IsIconic(hwnd_p):
        user32.ShowWindow(hwnd_p, 9)  # SW_RESTORE
    else:
        user32.ShowWindow(hwnd_p, 5)  # SW_SHOW

    if was_fg:
        user32.BringWindowToTop(hwnd_p)
        return True

    fg = user32.GetForegroundWindow() or 0
    fg_tid = user32.GetWindowThreadProcessId(ctypes.c_void_p(fg), None) if fg else 0
    target_tid = user32.GetWindowThreadProcessId(hwnd_p, None)
    cur_tid = kernel32.GetCurrentThreadId()

    attached_fg = bool(fg_tid and fg_tid != cur_tid and user32.AttachThreadInput(cur_tid, fg_tid, True))
    attached_target = bool(
        target_tid and target_tid != cur_tid and target_tid != fg_tid and user32.AttachThreadInput(cur_tid, target_tid, True)
    )
    try:
        user32.AllowSetForegroundWindow(0xFFFFFFFF)
        user32.BringWindowToTop(hwnd_p)
        user32.SetForegroundWindow(hwnd_p)

        if (user32.GetForegroundWindow() or 0) != hwnd_val:
            # Brief VK_MENU tap lifts Windows foreground-lock checks for desktop sessions.
            user32.keybd_event(0x12, 0x38, 1, None)
            user32.keybd_event(0x12, 0x38, 3, None)
            user32.BringWindowToTop(hwnd_p)
            user32.SetForegroundWindow(hwnd_p)

        if (user32.GetForegroundWindow() or 0) != hwnd_val:
            swp_flags = 0x0001 | 0x0002 | 0x0040  # SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW
            user32.SetWindowPos(hwnd_p, ctypes.c_void_p(-1), 0, 0, 0, 0, swp_flags)
            user32.SetWindowPos(hwnd_p, ctypes.c_void_p(-2), 0, 0, 0, 0, swp_flags)
            user32.BringWindowToTop(hwnd_p)
            user32.SetForegroundWindow(hwnd_p)
    finally:
        if attached_target:
            user32.AttachThreadInput(cur_tid, target_tid, False)
        if attached_fg:
            user32.AttachThreadInput(cur_tid, fg_tid, False)

    time.sleep(0.08)
    return (user32.GetForegroundWindow() or 0) == hwnd_val
