#!/usr/bin/env python3
"""Reproducible Python ZIP packager for this Antigravity Neon workspace kit.

Usage:
  python3 scripts/repack_bundle.py --output blood-dicom-kit-custom.zip
"""

import argparse
import os
import zipfile
from pathlib import Path

EXCLUDE_DIRS = {".git", "__pycache__", ".venv", "venv", "node_modules", "target", ".blood-cache"}
EXCLUDE_SUFFIXES = {".zip", ".pyc", ".mkv", ".mp4"}


def repack(root: Path, output_zip: Path, prefix: str) -> tuple[int, int]:
    count = 0
    with zipfile.ZipFile(output_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = sorted(d for d in dirnames if d not in EXCLUDE_DIRS)
            for fname in sorted(filenames):
                fpath = Path(dirpath) / fname
                if fpath.suffix.lower() in EXCLUDE_SUFFIXES or fpath.resolve() == output_zip.resolve():
                    continue
                rel = fpath.relative_to(root).as_posix()
                info = zipfile.ZipInfo(f"{prefix}/{rel}")
                info.compress_type = zipfile.ZIP_DEFLATED
                info.external_attr = (0o755 if fpath.suffix == ".py" else 0o644) << 16
                zf.writestr(info, fpath.read_bytes())
                count += 1
    return count, output_zip.stat().st_size


def main() -> None:
    parser = argparse.ArgumentParser(description="Repack workspace kit into a clean ZIP archive.")
    parser.add_argument("--root", default=".", help="Workspace root directory")
    parser.add_argument("--output", default="blood-dicom-webgpu-antigravity-neon-kit-v2.zip", help="Output ZIP path")
    parser.add_argument("--prefix", default="blood-dicom-webgpu-antigravity-neon-kit-v2", help="Top-level folder inside ZIP")
    args = parser.parse_args()

    root = Path(args.root).resolve()
    out = Path(args.output).resolve()
    count, size = repack(root, out, args.prefix)
    print(f"Packed {count} files into {out} ({size:,} bytes).")


if __name__ == "__main__":
    main()
