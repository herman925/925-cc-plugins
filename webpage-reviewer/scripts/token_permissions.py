"""Apply a per-user ACL to a new Windows token file."""

import csv
import ctypes
import os
from pathlib import Path
import subprocess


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
        raise PermissionError("could not restrict the token file to the executing Windows user") from None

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
        raise PermissionError("could not construct a private Windows token file ACL")
    try:
        if not security.SetFileSecurityW(str(path), 0x80000004, descriptor):
            raise PermissionError("could not restrict the token file to the executing Windows user")
    finally:
        free(descriptor)
