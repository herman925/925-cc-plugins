"""Keep local desktop credential input and filesystem permissions outside chat."""

import csv
import ctypes
import json
import os
from pathlib import Path
import subprocess


class DesktopError(Exception):
    pass


def orca_local(*arguments):
    command = os.environ.get("ORCA_CLI_COMMAND") or "orca"
    try:
        result = subprocess.run(
            [command, *arguments, "--environment", "local", "--json"],
            stdin=subprocess.DEVNULL, capture_output=True, check=True, timeout=10,
        )
        return json.loads(result.stdout)
    except (OSError, ValueError, subprocess.SubprocessError):
        raise DesktopError("could not verify a local Orca desktop for private setup") from None


def windows_console_has(pid):
    kernel = ctypes.windll.kernel32
    active_session = kernel.WTSGetActiveConsoleSessionId()
    for process_id in (os.getpid(), pid):
        session = ctypes.c_ulong()
        if not kernel.ProcessIdToSessionId(process_id, ctypes.byref(session)):
            return False
        if session.value != active_session or session.value == 0:
            return False
    user = ctypes.windll.user32
    user.OpenInputDesktop.restype = ctypes.c_void_p
    user.CloseDesktop.argtypes = [ctypes.c_void_p]
    user.GetUserObjectInformationW.argtypes = [
        ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p, ctypes.c_ulong, ctypes.c_void_p,
    ]
    desktop = user.OpenInputDesktop(0, False, 1)  # DESKTOP_READOBJECTS
    if not desktop:
        return False
    try:
        name = ctypes.create_unicode_buffer(128)
        return (user.GetUserObjectInformationW(desktop, 2, name, ctypes.sizeof(name), None)
                and name.value == "Default")  # UOI_NAME
    finally:
        user.CloseDesktop(desktop)


def verify_local_desktop():
    if os.name != "nt":
        raise DesktopError("private setup is available only on a verified local Windows Orca desktop")
    status = orca_local("status")
    workspace = orca_local("worktree", "current")
    app = status.get("result", {}).get("app", {})
    worktree = workspace.get("result", {}).get("worktree", {})
    status_runtime = status.get("_meta", {}).get("runtimeId")
    workspace_runtime = workspace.get("_meta", {}).get("runtimeId")
    if (not status_runtime or status_runtime != workspace_runtime or worktree.get("hostId") != "local"
            or not worktree.get("path") or not Path.cwd().resolve().is_relative_to(Path(worktree["path"]).resolve())
            or not app.get("running") or not isinstance(app.get("pid"), int)
            or not windows_console_has(app["pid"])):
        raise DesktopError("the executing workspace has no verified interactive local Orca desktop")


def prompt_token(project_id, path, replacing, require_admin):
    verify_local_desktop()
    try:
        from tkinter import TclError, Tk, simpledialog
    except ImportError:
        raise DesktopError("this host's Python installation has no Tk desktop dialog") from None
    try:
        root = Tk()
        root.withdraw()
        try:
            verb = "Replace the saved token for" if replacing else "Enter a token for"
            role = "Admin access is required.\n" if require_admin else ""
            return simpledialog.askstring(
                "Webpage Review private token",
                f"{verb} {project_id}.\n{role}\nSave to this host:\n{path}",
                parent=root, show="*",
            )
        finally:
            root.destroy()
    except TclError:
        raise DesktopError("the private desktop dialog could not be opened") from None


def restrict_windows_file(path):
    # Apply the ACL to an empty file before writing any credential bytes.
    system = Path(os.environ["SystemRoot"]) / "System32"
    try:
        result = subprocess.run(
            [system / "whoami.exe", "/user", "/fo", "csv", "/nh"],
            stdin=subprocess.DEVNULL, capture_output=True, check=True,
            timeout=10, creationflags=subprocess.CREATE_NO_WINDOW,
        )
        sid = next(csv.reader(result.stdout.decode("ascii", errors="replace").splitlines()))[1]
        if not sid.startswith("S-1-"):
            raise ValueError("missing Windows user SID")
    except (IndexError, OSError, StopIteration, ValueError, subprocess.SubprocessError):
        raise DesktopError("could not restrict the token file to the executing Windows user") from None

    security = ctypes.windll.advapi32
    security.ConvertStringSecurityDescriptorToSecurityDescriptorW.argtypes = [
        ctypes.c_wchar_p, ctypes.c_ulong, ctypes.POINTER(ctypes.c_void_p), ctypes.c_void_p,
    ]
    security.SetFileSecurityW.argtypes = [ctypes.c_wchar_p, ctypes.c_ulong, ctypes.c_void_p]
    free = ctypes.windll.kernel32.LocalFree
    free.argtypes = [ctypes.c_void_p]
    free.restype = ctypes.c_void_p
    descriptor = ctypes.c_void_p()
    sddl = f"D:P(A;;FA;;;{sid})"  # Protected DACL, full access for one SID.
    if not security.ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, 1, ctypes.byref(descriptor), None):
        raise DesktopError("could not construct a private Windows token file ACL")
    try:
        if not security.SetFileSecurityW(str(path), 0x80000004, descriptor):
            raise DesktopError("could not restrict the token file to the executing Windows user")
    finally:
        free(descriptor)
