"""Everything that talks to Windows: the shortcut, copying the highlighted text, and the clipboard.

The shortcut is registered with Windows, which tells us when it is pressed. Nothing here watches the keyboard.
"""
import ctypes
import sys
import threading
import time
from ctypes import wintypes as w

user32 = ctypes.WinDLL("user32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)


def _declare(function, result, *arguments):
    function.restype, function.argtypes = result, arguments


_declare(user32.GetClipboardData, w.HANDLE, w.UINT)
_declare(user32.SetClipboardData, w.HANDLE, w.UINT, w.HANDLE)
_declare(user32.OpenClipboard, w.BOOL, w.HWND)
_declare(user32.EnumClipboardFormats, w.UINT, w.UINT)
_declare(user32.GetClipboardSequenceNumber, w.DWORD)
_declare(user32.RegisterClipboardFormatW, w.UINT, w.LPCWSTR)
_declare(user32.RegisterHotKey, w.BOOL, w.HWND, ctypes.c_int, w.UINT, w.UINT)
_declare(user32.GetForegroundWindow, w.HWND)
_declare(user32.GetClassNameW, ctypes.c_int, w.HWND, w.LPWSTR, ctypes.c_int)
_declare(user32.GetAsyncKeyState, ctypes.c_short, ctypes.c_int)
_declare(user32.GetAncestor, w.HWND, w.HWND, w.UINT)
_declare(user32.GetWindowLongW, w.LONG, w.HWND, ctypes.c_int)
_declare(user32.SetWindowLongW, w.LONG, w.HWND, ctypes.c_int, w.LONG)
_declare(user32.PostThreadMessageW, w.BOOL, w.DWORD, w.UINT, w.WPARAM, w.LPARAM)
_declare(kernel32.GlobalAlloc, w.HGLOBAL, w.UINT, ctypes.c_size_t)
_declare(kernel32.GlobalFree, w.HGLOBAL, w.HGLOBAL)
_declare(kernel32.GlobalLock, w.LPVOID, w.HGLOBAL)
_declare(kernel32.GlobalUnlock, w.BOOL, w.HGLOBAL)
_declare(kernel32.GlobalSize, ctypes.c_size_t, w.HGLOBAL)
_declare(kernel32.CreateMutexW, w.HANDLE, w.LPVOID, w.BOOL, w.LPCWSTR)

# --- pressing keys --------------------------------------------------------------

SHIFT, CONTROL, ALT, INSERT, WIN_LEFT, WIN_RIGHT = 0x10, 0x11, 0x12, 0x2D, 0x5B, 0x5C


class _Key(ctypes.Structure):
    _fields_ = [("vk", w.WORD), ("scan", w.WORD), ("flags", w.DWORD), ("time", w.DWORD), ("extra", ctypes.c_size_t)]


class _Mouse(ctypes.Structure):  # only here to give the union its proper size
    _fields_ = [("x", w.LONG), ("y", w.LONG), ("data", w.DWORD), ("flags", w.DWORD), ("time", w.DWORD), ("extra", ctypes.c_size_t)]


class _Either(ctypes.Union):
    _fields_ = [("key", _Key), ("mouse", _Mouse)]


class _Input(ctypes.Structure):
    _fields_ = [("type", w.DWORD), ("either", _Either)]


_declare(user32.SendInput, w.UINT, w.UINT, ctypes.POINTER(_Input), ctypes.c_int)


def press(*keys: int) -> None:
    """Press keys together and let them go, last one first."""
    _send([(k, False) for k in keys] + [(k, True) for k in reversed(keys)])


def _send(steps: list[tuple[int, bool]]) -> None:
    events = (_Input * len(steps))()
    for event, (key, up) in zip(events, steps):
        event.type = 1
        flags = (2 if up else 0) | (1 if key == INSERT else 0)
        event.either.key = _Key(key, user32.MapVirtualKeyW(key, 0), flags, 0, 0)
    user32.SendInput(len(steps), events, ctypes.sizeof(_Input))


def _wait_for_release(keys: list[int]) -> None:
    """The shortcut's own keys must be up, or Ctrl+C would arrive as Ctrl+Alt+C."""
    end = time.monotonic() + 1.5
    while time.monotonic() < end:
        held = [k for k in keys if user32.GetAsyncKeyState(k) & 0x8000]
        if not held:
            return
        time.sleep(0.01)
    _send([(k, True) for k in held])


# --- the clipboard ---------------------------------------------------------------

TEXT = 13
# These hold drawing handles, not plain memory. Windows rebuilds them from the formats we do keep.
_NOT_MEMORY = {2, 3, 9, 14, *range(0x80, 0x90), *range(0x300, 0x400)}


class _Clipboard:
    def __enter__(self):
        for _ in range(50):
            if user32.OpenClipboard(None):
                return self
            time.sleep(0.01)  # another program has it open
        raise OSError("The clipboard is busy")

    def __exit__(self, *_):
        user32.CloseClipboard()


def _get(kind: int) -> bytes | None:
    handle = user32.GetClipboardData(kind)
    if not handle:
        return None
    size, pointer = kernel32.GlobalSize(handle), kernel32.GlobalLock(handle)
    if not pointer:
        return None
    try:
        return ctypes.string_at(pointer, size)
    finally:
        kernel32.GlobalUnlock(handle)


def _put(kind: int, data: bytes) -> None:
    handle = kernel32.GlobalAlloc(2, max(1, len(data)))
    if not handle:
        return
    ctypes.memmove(kernel32.GlobalLock(handle), data, len(data))
    kernel32.GlobalUnlock(handle)
    if not user32.SetClipboardData(kind, handle):
        kernel32.GlobalFree(handle)


def save_clipboard() -> dict[int, bytes]:
    saved, kind = {}, 0
    with _Clipboard():
        while kind := user32.EnumClipboardFormats(kind):
            if kind not in _NOT_MEMORY and (data := _get(kind)) is not None:
                saved[kind] = data
    return saved


def restore_clipboard(saved: dict[int, bytes]) -> None:
    with _Clipboard():
        user32.EmptyClipboard()
        for kind, data in saved.items():
            _put(kind, data)
        if saved:  # it is already in the clipboard history once
            _put(user32.RegisterClipboardFormatW("ExcludeClipboardContentFromMonitorProcessing"), b"\0")


def clipboard_text() -> str:
    with _Clipboard():
        data = _get(TEXT) or b""
    return data.decode("utf-16-le", "ignore").split("\0")[0]


# In these, Ctrl+C can stop the program that is running, so they get the older copy keys.
_TERMINALS = {"ConsoleWindowClass", "CASCADIA_HOSTING_WINDOW_CLASS", "mintty", "PuTTY"}


def highlighted_text(shortcut_keys: list[int]) -> str:
    """Copy what is highlighted in the program in front, then put the clipboard back as it was."""
    _wait_for_release(shortcut_keys)
    saved = save_clipboard()
    before = user32.GetClipboardSequenceNumber()
    name = ctypes.create_unicode_buffer(256)
    user32.GetClassNameW(user32.GetForegroundWindow(), name, 256)
    press(CONTROL, INSERT if name.value in _TERMINALS else ord("C"))
    end = time.monotonic() + 1.2
    while user32.GetClipboardSequenceNumber() == before:
        if time.monotonic() > end:
            return ""
        time.sleep(0.01)
    time.sleep(0.06)  # some programs fill the clipboard in several steps
    try:
        return clipboard_text()
    finally:
        restore_clipboard(saved)


# --- the shortcut -----------------------------------------------------------------

_MODIFIERS = {"Ctrl": (2, CONTROL), "Alt": (1, ALT), "Shift": (4, SHIFT)}
SHORTCUTS = ["Ctrl+Alt+A", "Ctrl+Alt+S", "Ctrl+Alt+Space", "Ctrl+Shift+F9", "F9"]


def _parse(shortcut: str) -> tuple[int, int, list[int]]:
    *modifiers, last = shortcut.split("+")
    key = 0x20 if last == "Space" else 0x6F + int(last[1:]) if last[0] == "F" and last[1:] else ord(last)
    flags = 0x4000  # holding the keys down counts once
    for name in modifiers:
        flags |= _MODIFIERS[name][0]
    return flags, key, [key, *(_MODIFIERS[name][1] for name in modifiers)]


class Shortcut:
    """Waits for the shortcut on a thread of its own and hands over the highlighted text."""

    def __init__(self, on_press, on_text) -> None:
        self.on_press, self.on_text = on_press, on_text
        self._thread = self._id = None

    def use(self, shortcut: str) -> bool:
        """Switch to this shortcut. False if another program already owns it."""
        self.stop()
        answer: list[bool] = []
        ready = threading.Event()
        self._thread = threading.Thread(target=self._listen, args=(shortcut, answer, ready), daemon=True)
        self._thread.start()
        ready.wait(5)
        return answer == [True]

    def stop(self) -> None:
        if self._thread and self._thread.is_alive():
            user32.PostThreadMessageW(self._id, 0x0012, 0, 0)  # WM_QUIT
            self._thread.join(3)

    def _listen(self, shortcut, answer, ready) -> None:
        flags, key, keys = _parse(shortcut)
        message = w.MSG()
        user32.PeekMessageW(ctypes.byref(message), None, 0, 0, 0)  # gives this thread its message queue
        self._id = kernel32.GetCurrentThreadId()
        answer.append(bool(user32.RegisterHotKey(None, 1, flags, key)))
        ready.set()
        if not answer[0]:
            return
        while user32.GetMessageW(ctypes.byref(message), None, 0, 0) > 0:
            if message.message == 0x0312:  # WM_HOTKEY
                self.on_press()
                try:
                    text = highlighted_text(keys)
                except OSError:
                    text = ""
                self.on_text(text)
        user32.UnregisterHotKey(None, 1)


# --- the rest ----------------------------------------------------------------------


def only_copy() -> bool:
    """False if Aloud is already running."""
    only_copy.handle = kernel32.CreateMutexW(None, False, "AloudHelper")
    return ctypes.get_last_error() != 183


def sharp_text() -> None:
    try:
        ctypes.WinDLL("shcore").SetProcessDpiAwareness(1)
    except (OSError, AttributeError):
        pass


def work_area() -> tuple[int, int, int, int]:
    """The main screen without the taskbar."""
    area = w.RECT()
    user32.SystemParametersInfoW(0x30, 0, ctypes.byref(area), 0)
    return area.left, area.top, area.right, area.bottom


def never_take_focus(window_id: int) -> None:
    """Clicking the bar must not take the cursor, or the highlight, away from the program in front."""
    window = user32.GetAncestor(window_id, 2)
    user32.SetWindowLongW(window, -20, user32.GetWindowLongW(window, -20) | 0x08000000 | 0x80)
    try:  # rounded corners, from Windows 11 on
        ctypes.WinDLL("dwmapi").DwmSetWindowAttribute(w.HWND(window), 33, ctypes.byref(ctypes.c_int(2)), 4)
    except OSError:
        pass


_RUN = r"Software\Microsoft\Windows\CurrentVersion\Run"


def starts_with_windows() -> bool:
    import winreg

    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, _RUN) as key:
            winreg.QueryValueEx(key, "Aloud")
            return True
    except OSError:
        return False


def start_with_windows(on: bool) -> None:
    import winreg

    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, _RUN) as key:
        if on:
            winreg.SetValueEx(key, "Aloud", 0, winreg.REG_SZ, f'"{sys.executable}"')
        elif starts_with_windows():
            winreg.DeleteValue(key, "Aloud")
