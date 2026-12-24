r"""Sign only first-party Windows files with a certificate in CurrentUser\My."""

from __future__ import annotations

import os
from pathlib import Path
import re
import subprocess

# Public certificate fingerprint, shared by the Better Endfield Next releases.
BE_CERTIFICATE = "b1bf40f1a225dd20a0603dd4ce828c29a102956e178188e899f82602afc45d96"
BEM_EXECUTABLES = (
    "bem-tools/BetterEndfieldNext.BemConverter.exe",
    "bem-tools/BetterEndfieldNext.BemTools.exe",
    "bem-tools/BemCompose/BetterEndfieldNext.BemCompose.exe",
)


def certificate_thumbprint() -> str:
    expected = os.environ.get("BEM_STUDIO_SIGNER_SHA256", BE_CERTIFICATE)
    if not re.fullmatch(r"[0-9a-fA-F]{64}", expected):
        raise ValueError("Expected a SHA-256 certificate fingerprint")
    # Select an existing private-key handle. Do not export or import keys.
    ps = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    code = r"""
$ErrorActionPreference = 'Stop'
$sha = [System.Security.Cryptography.SHA256]::Create()
$now = Get-Date
$store = New-Object System.Security.Cryptography.X509Certificates.X509Store('My', 'CurrentUser')
$store.Open([System.Security.Cryptography.X509Certificates.OpenFlags]::ReadOnly)
$matchesFound = @($store.Certificates | Where-Object {
    $_.HasPrivateKey -and $_.NotBefore -le $now -and $now -lt $_.NotAfter -and
    [BitConverter]::ToString($sha.ComputeHash($_.RawData)).Replace('-', '') -eq $env:BEM_STUDIO_SIGNER_SHA256
})
$store.Close()
if ($matchesFound.Count -ne 1) { throw 'No unique current signing certificate found in CurrentUser\My.' }
$matchesFound[0].Thumbprint
"""
    result = subprocess.check_output(
        [ps, "-NoProfile", "-NonInteractive", "-Command", code],
        env={**os.environ, "BEM_STUDIO_SIGNER_SHA256": expected},
    ).decode("ascii").strip()
    if not re.fullmatch(r"[0-9A-Fa-f]{40}", result):
        raise ValueError("Unexpected certificate identifier")
    return result


class WindowsSigner:
    def __init__(self):
        import winreg

        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows Kits\Installed Roots") as key:
            sdk = Path(winreg.QueryValueEx(key, "KitsRoot10")[0])
        tool = max(
            (sdk / "bin").glob("10.*/x64/signtool.exe"),
            key=lambda p: tuple(map(int, p.parents[1].name.split("."))),
            default=None,
        )
        if tool is None:
            raise FileNotFoundError("Install the Windows SDK signing tools to build signed packages")
        self.args = [str(tool), "sign", "/s", "My", "/sha1", certificate_thumbprint(), "/fd", "SHA256"]

    def sign(self, *files: Path):
        subprocess.run([*self.args, *files], check=True)

    def installer_hooks(self, build: Path) -> str:
        # Tauri writes its bundle marker after the portable build. Sign the
        # patched application immediately before NSIS reads it. Using generic
        # Tauri signing here would also sign third-party runtime binaries.
        cmd = subprocess.list2cmdline(self.args)
        if any(c in cmd for c in ("'", "$", "%", "\r", "\n")):
            raise ValueError("Unsupported character in the Windows SDK path")
        hook = build / "sign-installer.nsh"
        hook.write_text(
            f"""!macro NSIS_HOOK_PREINSTALL
  !system '{cmd} "${{MAINBINARYSRCPATH}}"' = 0
!macroend
!uninstfinalize '{cmd} "%1"' = 0
""",
            encoding="utf-8-sig",
        )
        return str(hook)
