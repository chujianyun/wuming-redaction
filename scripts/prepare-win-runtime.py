#!/usr/bin/env python3
"""Prepare app-local Windows runtime DLLs (MSVC 14.44 CRT + DirectML) for Tauri NSIS bundling.

Why this exists:
- `ort-sys` prebuilt Windows `onnxruntime.lib` is compiled with `/MD` (dynamic VC++ runtime)
  and links `DirectML.dll`.
- Clean Windows 10/11 machines without Microsoft Visual C++ 2015-2022 Redistributable
  otherwise fail on launch with:
  "由于找不到 MSVCP140.dll，无法继续执行代码。"
- Bundling the official Microsoft VC 14.44 CRT redistributable DLLs and `DirectML.dll`
  next to the main executable via Tauri's `bundle.resources` (app-local deployment)
  makes the NSIS installer 100% self-contained and offline-ready with zero UAC elevation.
"""

from __future__ import annotations

import argparse
import glob
import hashlib
import json
import os
import shutil
import sys
import urllib.request
import zipfile
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
CACHE_DIR = Path(os.environ.get("WUMING_VC_REDIST_CACHE", Path.home() / ".cache" / "wuming-redaction" / "vc-redist"))
OUT_BASE = ROOT_DIR / ".win-runtime"

# Official Microsoft Visual Studio 17.14 (VC 14.44) CRT Redistributable packages
# matching the cargo-xwin VC 14.44.17.14 toolchain.
VSIX_SPECS = {
    "x64": {
        "triple": "x86_64-pc-windows-msvc",
        "filename": "Microsoft.VC.14.44.17.14.CRT.Redist.X64.base.vsix",
        "url": "https://download.visualstudio.microsoft.com/download/pr/45d3b8dd-bced-4b37-9974-142f748d710c/4aaf54db0bfc9435f7c3660e1a00237a4b556042bfeea64bde44c2e0194e6ee5/Microsoft.VC.14.44.17.14.CRT.Redist.X64.base.vsix",
        "sha256": "4aaf54db0bfc9435f7c3660e1a00237a4b556042bfeea64bde44c2e0194e6ee5",
        "crt_prefix": "Contents/VC/Redist/MSVC/14.44.35112/x64/Microsoft.VC143.CRT/",
    },
    "arm64": {
        "triple": "aarch64-pc-windows-msvc",
        "filename": "Microsoft.VC.14.44.17.14.CRT.Redist.ARM64.base.vsix",
        "url": "https://download.visualstudio.microsoft.com/download/pr/45d3b8dd-bced-4b37-9974-142f748d710c/fc8f37250188509818258582758a3b704810c77b6d25845486d583ea99d9aa1f/Microsoft.VC.14.44.17.14.CRT.Redist.ARM64.base.vsix",
        "sha256": "fc8f37250188509818258582758a3b704810c77b6d25845486d583ea99d9aa1f",
        "crt_prefix": "Contents/VC/Redist/MSVC/14.44.35112/arm64/Microsoft.VC143.CRT/",
    },
}

# Official redistributable release DLLs required for MSVC C++ / CRT app-local deployment.
REQUIRED_CRT_DLLS = [
    "msvcp140.dll",
    "msvcp140_1.dll",
    "msvcp140_2.dll",
    "msvcp140_atomic_wait.dll",
    "msvcp140_codecvt_ids.dll",
    "vcruntime140.dll",
    "vcruntime140_1.dll",
    "vcruntime140_threads.dll",
    "concrt140.dll",
]


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def ensure_vsix(arch: str) -> Path:
    spec = VSIX_SPECS[arch]
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    vsix_path = CACHE_DIR / spec["filename"]

    if vsix_path.is_file():
        actual = sha256_file(vsix_path)
        if actual == spec["sha256"]:
            return vsix_path
        print(f"WARN: cached {vsix_path.name} hash mismatch ({actual}), re-downloading...", file=sys.stderr)
        vsix_path.unlink()

    print(f"==> Downloading {spec['filename']} ...")
    tmp_path = vsix_path.with_suffix(".vsix.tmp")
    try:
        with urllib.request.urlopen(spec["url"], timeout=60) as resp, tmp_path.open("wb") as out:
            shutil.copyfileobj(resp, out)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise
    actual = sha256_file(tmp_path)
    if actual != spec["sha256"]:
        tmp_path.unlink(missing_ok=True)
        raise RuntimeError(
            f"SHA-256 mismatch for {spec['filename']}: expected {spec['sha256']}, got {actual}"
        )
    tmp_path.replace(vsix_path)
    return vsix_path


def find_directml_dll(triple: str) -> Path | None:
    target_root = Path(
        os.environ.get("DEPLOY_TARGET_DIR")
        or os.environ.get("CARGO_TARGET_DIR")
        or (ROOT_DIR / "src-tauri" / "target")
    )
    direct = target_root / triple / "release" / "DirectML.dll"
    if direct.is_file():
        return direct.resolve()
    ort_cache_patterns = [
        str(Path.home() / "Library" / "Caches" / "ort.pyke.io" / "dfbin" / triple / "*" / "DirectML.dll"),
        str(Path.home() / ".cache" / "ort.pyke.io" / "dfbin" / triple / "*" / "DirectML.dll"),
    ]
    cached: list[Path] = []
    for pat in ort_cache_patterns:
        cached.extend(Path(p) for p in glob.glob(pat) if Path(p).is_file())
    if cached:
        cached.sort(key=lambda p: p.stat().st_mtime, reverse=True)
        return cached[0].resolve()
    return None


def prepare_arch(arch: str, require_directml: bool = True) -> Path:
    spec = VSIX_SPECS[arch]
    triple = spec["triple"]
    vsix_path = ensure_vsix(arch)

    arch_dir = OUT_BASE / arch
    if arch_dir.exists():
        shutil.rmtree(arch_dir)
    arch_dir.mkdir(parents=True, exist_ok=True)

    extracted: list[str] = []
    prefix_lower = spec["crt_prefix"].lower()
    with zipfile.ZipFile(vsix_path, "r") as zf:
        entries_by_name = {
            Path(info.filename).name.lower(): info
            for info in zf.infolist()
            if info.filename.lower().startswith(prefix_lower)
            and info.filename.lower().endswith(".dll")
        }
        for dll_name in REQUIRED_CRT_DLLS:
            info = entries_by_name.get(dll_name.lower())
            if info is None:
                raise RuntimeError(f"Missing {dll_name} in {vsix_path.name} under {spec['crt_prefix']}")
            dst = arch_dir / dll_name
            with zf.open(info, "r") as src, dst.open("wb") as out:
                shutil.copyfileobj(src, out)
            extracted.append(dll_name)

    directml = find_directml_dll(triple)
    if directml is not None:
        shutil.copy2(directml, arch_dir / "DirectML.dll")
        extracted.append("DirectML.dll")
    elif require_directml:
        raise RuntimeError(
            f"DirectML.dll not found for {triple}. Run a Windows build once or check ort.pyke.io cache."
        )
    else:
        print(f"WARN: DirectML.dll not found for {triple}; skipping.", file=sys.stderr)

    # Tauri v2 resolves bundle.resources map keys relative to src-tauri/
    resources_map = {
        f"../.win-runtime/{arch}/{dll}": dll
        for dll in extracted
    }
    overlay_conf = {
        "bundle": {
            "resources": resources_map,
        }
    }
    conf_path = OUT_BASE / f"tauri.{arch}.conf.json"
    conf_path.write_text(json.dumps(overlay_conf, indent=2) + "\n", encoding="utf-8")

    total_kb = sum((arch_dir / dll).stat().st_size for dll in extracted) / 1024
    print(f"==> Prepared {arch} Windows runtime ({len(extracted)} DLLs, {total_kb:.1f} KB) -> {conf_path}")
    return conf_path


def main() -> int:
    parser = argparse.ArgumentParser(description="Prepare app-local Windows runtime DLLs for Tauri NSIS bundling.")
    parser.add_argument("--arch", choices=["x64", "arm64", "all"], default="all")
    parser.add_argument("--optional-directml", action="store_true", help="Do not fail if DirectML.dll is not yet cached")
    args = parser.parse_args()

    arches = ["x64", "arm64"] if args.arch == "all" else [args.arch]
    for arch in arches:
        prepare_arch(arch, require_directml=not args.optional_directml)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
