#!/usr/bin/env python3
"""Blood-Wasm + WebGPU 3D & 2D DICOM Prototype MCP Server (v2, stdio).

Uses FastMCP when installed; seamlessly falls back to a built-in zero-dependency
JSON-RPC 2.0 stdio MCP server so Antigravity IDE works immediately on Python 3.10+.
"""

from __future__ import annotations

import datetime
import gzip
import json
import math
import os
import shutil
import struct
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

WORKSPACE_ROOT = Path(os.environ.get("WORKSPACE_ROOT", ".")).resolve()
LONG_VRS = {b"OB", b"OD", b"OF", b"OL", b"OV", b"OW", b"SQ", b"SV", b"UC", b"UN", b"UR", b"UT", b"UV"}


def _pad_even(data: bytes, pad_byte: bytes = b" ") -> bytes:
    return data if len(data) % 2 == 0 else data + pad_byte


def _encode_elem(group: int, element: int, vr: bytes, value: bytes) -> bytes:
    pad_byte = b"\x00" if vr in (b"UI", b"OB", b"OW", b"UN") else b" "
    val = _pad_even(value, pad_byte)
    if vr in LONG_VRS:
        return struct.pack("<HH2sHI", group, element, vr, 0, len(val)) + val
    return struct.pack("<HH2sH", group, element, vr, len(val)) + val


def _build_dicom_slice_bytes(
    rows: int,
    cols: int,
    slice_idx: int,
    hu_values: list[int],
    slope: float = 1.0,
    intercept: float = -1024.0,
) -> bytes:
    ts_uid = b"1.2.840.10008.1.2.1"
    sop_class = b"1.2.840.10008.5.1.4.1.1.2"
    sop_inst = f"1.2.826.0.1.3680043.8.498.99999.{slice_idx + 1}".encode("ascii")

    meta_body = b"".join([
        _encode_elem(0x0002, 0x0001, b"OB", b"\x00\x01"),
        _encode_elem(0x0002, 0x0002, b"UI", sop_class),
        _encode_elem(0x0002, 0x0003, b"UI", sop_inst),
        _encode_elem(0x0002, 0x0010, b"UI", ts_uid),
        _encode_elem(0x0002, 0x0012, b"UI", b"1.2.826.0.1.3680043.8.498.1"),
    ])
    meta_group_len = _encode_elem(0x0002, 0x0000, b"UL", struct.pack("<I", len(meta_body)))

    raw_u16 = [max(0, min(65535, int(round((hu - intercept) / slope)))) for hu in hu_values]
    pixel_bytes = struct.pack(f"<{len(raw_u16)}H", *raw_u16)
    z_pos = f"{slice_idx * 1.5:.2f}".encode("ascii")

    dataset = b"".join([
        _encode_elem(0x0008, 0x0016, b"UI", sop_class),
        _encode_elem(0x0008, 0x0018, b"UI", sop_inst),
        _encode_elem(0x0008, 0x0060, b"CS", b"CT"),
        _encode_elem(0x0010, 0x0010, b"PN", b"SYNTHETIC^PHANTOM^NONDIAGNOSTIC"),
        _encode_elem(0x0018, 0x0050, b"DS", b"1.5"),
        _encode_elem(0x0020, 0x0013, b"IS", str(slice_idx + 1).encode("ascii")),
        _encode_elem(0x0020, 0x0032, b"DS", b"0.0\\0.0\\" + z_pos),
        _encode_elem(0x0028, 0x0002, b"US", struct.pack("<H", 1)),
        _encode_elem(0x0028, 0x0004, b"CS", b"MONOCHROME2"),
        _encode_elem(0x0028, 0x0010, b"US", struct.pack("<H", rows)),
        _encode_elem(0x0028, 0x0011, b"US", struct.pack("<H", cols)),
        _encode_elem(0x0028, 0x0030, b"DS", b"1.0\\1.0"),
        _encode_elem(0x0028, 0x0100, b"US", struct.pack("<H", 16)),
        _encode_elem(0x0028, 0x0101, b"US", struct.pack("<H", 16)),
        _encode_elem(0x0028, 0x0102, b"US", struct.pack("<H", 15)),
        _encode_elem(0x0028, 0x0103, b"US", struct.pack("<H", 0)),
        _encode_elem(0x0028, 0x1050, b"DS", b"400"),
        _encode_elem(0x0028, 0x1051, b"DS", b"1800"),
        _encode_elem(0x0028, 0x1052, b"DS", str(int(intercept)).encode("ascii")),
        _encode_elem(0x0028, 0x1053, b"DS", b"1"),
        _encode_elem(0x7FE0, 0x0010, b"OW", pixel_bytes),
    ])
    return (b"\x00" * 128) + b"DICM" + meta_group_len + meta_body + dataset


def _synthetic_thorax_hu(x: float, y: float, z: float) -> int:
    torso = (x / 0.82) ** 2 + (y / 0.64) ** 2
    if torso > 1.0:
        return -1000
    hu = 45 if torso < 0.86 else -90

    l_lung = ((x + 0.30) / 0.28) ** 2 + ((y + 0.04) / 0.38) ** 2 + (z / 0.82) ** 2
    r_lung = ((x - 0.30) / 0.28) ** 2 + ((y + 0.04) / 0.38) ** 2 + (z / 0.82) ** 2
    if l_lung < 1.0 or r_lung < 1.0:
        hu = -720
        if abs(math.sin(x * 18.0) * math.cos(y * 18.0) * math.sin(z * 14.0)) > 0.72:
            hu = -220

    heart = ((x + 0.08) / 0.20) ** 2 + ((y + 0.16) / 0.19) ** 2 + ((z + 0.10) / 0.28) ** 2
    if heart < 1.0:
        hu = 240 if heart < 0.55 else 60
    aorta = ((x - 0.04) / 0.06) ** 2 + ((y - 0.06) / 0.06) ** 2
    if aorta < 1.0:
        hu = 320

    spine = (x / 0.11) ** 2 + ((y - 0.32) / 0.10) ** 2
    canal = (x / 0.045) ** 2 + ((y - 0.38) / 0.04) ** 2
    if spine < 1.0 and canal >= 1.0:
        hu = 880 if spine > 0.55 else 420

    rib_shell = (x / 0.72) ** 2 + (y / 0.54) ** 2
    if 0.84 <= rib_shell <= 1.0 and abs(math.sin(z * math.pi * 6.5)) > 0.62:
        hu = 960
    if abs(x) < 0.08 and -0.56 < y < -0.45 and abs(z) < 0.68:
        hu = 780
    return hu


def _map_window_rgba_bytes(hu_slice: list[int], wc: float, ww: float) -> bytearray:
    """Reference linear DICOM Window Center / Width -> 8-bit RGBA grayscale mapper."""
    ww = max(1.0, float(ww))
    low = wc - 0.5 - (ww - 1.0) / 2.0
    high = wc - 0.5 + (ww - 1.0) / 2.0
    inv_span = 255.0 / max(1.0, ww - 1.0)
    out = bytearray(len(hu_slice) * 4)
    idx = 0
    for hu in hu_slice:
        if hu <= low:
            g = 0
        elif hu > high:
            g = 255
        else:
            g = int(round(((hu - (wc - 0.5)) * inv_span) + 127.5))
            if g < 0:
                g = 0
            elif g > 255:
                g = 255
        out[idx] = g
        out[idx + 1] = g
        out[idx + 2] = g
        out[idx + 3] = 255
        idx += 4
    return out


# -----------------------------------------------------------------------------
# MCP Tools (8)
# -----------------------------------------------------------------------------
def generate_synthetic_dicom_phantom(
    output_dir: str = "data/synthetic_thorax_ct",
    size_xy: int = 64,
    num_slices: int = 48,
    also_export_packed_raw: bool = True,
) -> dict[str, Any]:
    size_xy = max(32, min(256, int(size_xy)))
    num_slices = max(16, min(128, int(num_slices)))
    out_path = (WORKSPACE_ROOT / output_dir).resolve()
    out_path.mkdir(parents=True, exist_ok=True)

    t0 = time.perf_counter()
    packed_u8 = bytearray(size_xy * size_xy * num_slices)
    total_bytes = 0

    for z_i in range(num_slices):
        z = (z_i / max(1, num_slices - 1)) * 2.0 - 1.0
        slice_hu: list[int] = []
        base_offset = z_i * size_xy * size_xy
        for y_i in range(size_xy):
            y = (y_i / max(1, size_xy - 1)) * 2.0 - 1.0
            for x_i in range(size_xy):
                x = (x_i / max(1, size_xy - 1)) * 2.0 - 1.0
                hu = _synthetic_thorax_hu(x, y, z)
                slice_hu.append(hu)
                packed_u8[base_offset + y_i * size_xy + x_i] = max(
                    0, min(255, int(round((hu + 1024.0) / 4095.0 * 255.0)))
                )

        dcm_bytes = _build_dicom_slice_bytes(size_xy, size_xy, z_i, slice_hu)
        (out_path / f"slice_{z_i:04d}.dcm").write_bytes(dcm_bytes)
        total_bytes += len(dcm_bytes)

    manifest: dict[str, Any] = {
        "disclaimer": "SYNTHETIC NON-DIAGNOSTIC CT PHANTOM FOR PROTOTYPE DEMO ONLY",
        "transfer_syntax_uid": "1.2.840.10008.1.2.1",
        "dims": [size_xy, size_xy, num_slices],
        "hu_range": [-1024, 3071],
        "total_dicom_bytes": total_bytes,
    }
    if also_export_packed_raw:
        raw_path = out_path / f"thorax_{size_xy}x{size_xy}x{num_slices}_u8.raw"
        raw_path.write_bytes(packed_u8)
        manifest["packed_u8_raw"] = str(raw_path.relative_to(WORKSPACE_ROOT))

    (out_path / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    manifest["generation_ms"] = round((time.perf_counter() - t0) * 1000.0, 2)
    manifest["output_dir"] = str(out_path.relative_to(WORKSPACE_ROOT))
    return manifest


def inspect_dicom_headers(file_path: str) -> dict[str, Any]:
    p = (WORKSPACE_ROOT / file_path).resolve()
    if not p.exists():
        return {"ok": False, "error": f"File not found: {file_path}"}
    data = p.read_bytes()
    if len(data) < 136 or data[128:132] != b"DICM":
        return {"ok": False, "error": "Invalid DICOM Part 10 header (missing 128B preamble + DICM)."}

    pos = 132
    tags: dict[str, Any] = {}
    pixel_data_bytes = 0
    wanted = {
        (0x0002, 0x0010): "TransferSyntaxUID",
        (0x0008, 0x0060): "Modality",
        (0x0018, 0x0050): "SliceThickness",
        (0x0020, 0x0032): "ImagePositionPatient",
        (0x0028, 0x0004): "PhotometricInterpretation",
        (0x0028, 0x0010): "Rows",
        (0x0028, 0x0011): "Columns",
        (0x0028, 0x0030): "PixelSpacing",
        (0x0028, 0x0100): "BitsAllocated",
        (0x0028, 0x0103): "PixelRepresentation",
        (0x0028, 0x1050): "WindowCenter",
        (0x0028, 0x1051): "WindowWidth",
        (0x0028, 0x1052): "RescaleIntercept",
        (0x0028, 0x1053): "RescaleSlope",
    }

    while pos + 8 <= len(data):
        group, elem = struct.unpack_from("<HH", data, pos)
        vr = data[pos + 4 : pos + 6]
        if vr in LONG_VRS:
            if pos + 12 > len(data):
                break
            length = struct.unpack_from("<I", data, pos + 8)[0]
            val_start = pos + 12
        else:
            length = struct.unpack_from("<H", data, pos + 6)[0]
            val_start = pos + 8

        if length == 0xFFFFFFFF:
            tags["encapsulated_or_undefined_length"] = True
            break
        val_end = val_start + length
        if val_end > len(data):
            break

        val = data[val_start:val_end]
        if (group, elem) == (0x7FE0, 0x0010):
            pixel_data_bytes = length
        elif (group, elem) in wanted:
            name = wanted[(group, elem)]
            if vr == b"US" and len(val) >= 2:
                tags[name] = struct.unpack_from("<H", val, 0)[0]
            else:
                tags[name] = val.decode("ascii", errors="replace").strip(" \x00")
        pos = val_end

    ts = tags.get("TransferSyntaxUID", "")
    return {
        "ok": True,
        "file": file_path,
        "file_bytes": len(data),
        "is_explicit_vr_little_endian": ts == "1.2.840.10008.1.2.1",
        "pixel_data_bytes": pixel_data_bytes,
        "tags": tags,
    }


def decompress_dicom_series(input_dir: str, output_dir: str) -> dict[str, Any]:
    try:
        import pydicom  # type: ignore
    except ImportError:
        return {
            "ok": False,
            "error": "pydicom not installed. Run `pip install pydicom pylibjpeg pylibjpeg-openjpeg` or use generate_synthetic_dicom_phantom.",
        }

    in_path = (WORKSPACE_ROOT / input_dir).resolve()
    out_path = (WORKSPACE_ROOT / output_dir).resolve()
    out_path.mkdir(parents=True, exist_ok=True)

    converted = 0
    errors: list[str] = []
    for dcm in sorted(in_path.glob("*.dcm")):
        try:
            ds = pydicom.dcmread(str(dcm))
            if ds.file_meta.TransferSyntaxUID.is_compressed:
                ds.decompress()
            ds.save_as(str(out_path / dcm.name))
            converted += 1
        except Exception as exc:
            errors.append(f"{dcm.name}: {exc}")
    return {"ok": converted > 0 and not errors, "converted": converted, "errors": errors[:10]}


def benchmark_windowing_rgba(
    rows: int = 512,
    cols: int = 512,
    window_center: float = 400.0,
    window_width: float = 1800.0,
    log_to_ledger: bool = True,
) -> dict[str, Any]:
    """Benchmark reference Python linear WL/WW -> 8-bit RGBA mapping on a CT slice."""
    rows = max(32, min(1024, int(rows)))
    cols = max(32, min(1024, int(cols)))
    n = rows * cols
    # Fast deterministic HU ramp covering [-1024, +1500]
    hu_slice = [-1024 + ((i * 17) % 2524) for i in range(n)]

    t0 = time.perf_counter()
    rgba = _map_window_rgba_bytes(hu_slice, window_center, window_width)
    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 3)

    entry = {
        "timestamp_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "kind": "python_windowing_rgba_baseline",
        "dims": [rows, cols],
        "rgba_bytes": len(rgba),
        "window_center": window_center,
        "window_width": window_width,
        "elapsed_ms": elapsed_ms,
        "notes": "Baseline pure-Python WL/WW -> RGBA timing to contrast against Blood Wasm/native microseconds.",
    }
    if log_to_ledger:
        ledger_path = WORKSPACE_ROOT / "loop" / "metrics_ledger.json"
        ledger_path.parent.mkdir(parents=True, exist_ok=True)
        ledger = json.loads(ledger_path.read_text(encoding="utf-8")) if ledger_path.exists() else {"runs": []}
        ledger.setdefault("runs", []).append(entry)
        ledger_path.write_text(json.dumps(ledger, indent=2) + "\n", encoding="utf-8")
    return entry


def check_blood_toolchain() -> dict[str, Any]:
    tools = ["blood", "wasm-ld", "wasm-opt", "clang", "node", "ffmpeg", "python3"]
    status: dict[str, Any] = {}
    for tool in tools:
        path = shutil.which(tool)
        if not path:
            status[tool] = {"installed": False}
            continue
        ver = ""
        try:
            out = subprocess.run([path, "--version"], capture_output=True, text=True, timeout=5)
            ver = (out.stdout or out.stderr).strip().splitlines()[0] if (out.stdout or out.stderr) else "ok"
        except Exception as exc:
            ver = f"error: {exc}"
        status[tool] = {"installed": True, "path": path, "version": ver}
    return {
        "workspace_root": str(WORKSPACE_ROOT),
        "tools": status,
        "ready_for_blood_wasm": bool(status["blood"]["installed"] and status["wasm-ld"]["installed"]),
    }


def measure_wasm_and_benchmark(
    wasm_path: str,
    parse_ms: float | None = None,
    rgba_map_us: float | None = None,
    fps: float | None = None,
    notes: str = "",
) -> dict[str, Any]:
    p = (WORKSPACE_ROOT / wasm_path).resolve()
    raw_bytes = 0
    gzip_bytes = 0
    exists = p.exists()
    if exists:
        raw_data = p.read_bytes()
        raw_bytes = len(raw_data)
        gzip_bytes = len(gzip.compress(raw_data, compresslevel=9))

    ledger_path = WORKSPACE_ROOT / "loop" / "metrics_ledger.json"
    ledger_path.parent.mkdir(parents=True, exist_ok=True)
    ledger = json.loads(ledger_path.read_text(encoding="utf-8")) if ledger_path.exists() else {"runs": []}

    entry = {
        "timestamp_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "kind": "blood_wasm_build",
        "wasm_path": wasm_path,
        "wasm_exists": exists,
        "raw_bytes": raw_bytes,
        "gzip_bytes": gzip_bytes,
        "gzip_kb": round(gzip_bytes / 1024.0, 2),
        "parse_ms": parse_ms,
        "rgba_map_us": rgba_map_us,
        "fps": fps,
        "notes": notes,
    }
    ledger.setdefault("runs", []).append(entry)
    ledger_path.write_text(json.dumps(ledger, indent=2) + "\n", encoding="utf-8")
    return entry


def validate_wgsl_and_web_bundle(web_dir: str = "web") -> dict[str, Any]:
    d = (WORKSPACE_ROOT / web_dir).resolve()
    if not d.exists():
        return {"ok": False, "error": f"Directory not found: {web_dir}"}
    issues: list[str] = []

    wgsl_path = d / "raymarch.wgsl"
    if not wgsl_path.exists():
        issues.append("Missing raymarch.wgsl")
    else:
        txt = wgsl_path.read_text(encoding="utf-8", errors="replace")
        if "texture_3d" not in txt:
            issues.append("raymarch.wgsl missing texture_3d declaration")
        if "textureSampleLevel" not in txt:
            issues.append("raymarch.wgsl must use textureSampleLevel inside raymarching loop")

    js_path = d / "main.js"
    if not js_path.exists():
        issues.append("Missing main.js")
    else:
        js = js_path.read_text(encoding="utf-8", errors="replace")
        if "putImageData" not in js:
            issues.append("main.js missing 2D axial Canvas putImageData drawer")

    headers_path = d / "_headers"
    if not headers_path.exists():
        issues.append("Missing Cloudflare Pages _headers file")
    else:
        h = headers_path.read_text(encoding="utf-8", errors="replace")
        if "Cross-Origin-Opener-Policy: same-origin" not in h:
            issues.append("_headers missing COOP same-origin")
        if "Cross-Origin-Embedder-Policy: require-corp" not in h:
            issues.append("_headers missing COEP require-corp")

    index_path = d / "index.html"
    if not index_path.exists():
        issues.append("Missing index.html")
    else:
        html = index_path.read_text(encoding="utf-8", errors="replace").lower()
        if "non-diagnostic" not in html and "not for clinical" not in html:
            issues.append("index.html missing visible non-diagnostic disclaimer")

    return {"ok": len(issues) == 0, "web_dir": web_dir, "issues": issues}


def export_linkedin_video_command(
    input_mkv: str = "demo_capture.mkv",
    aspect: str = "16:9",
    output_mp4: str = "linkedin_blood_dicom_demo.mp4",
) -> dict[str, str]:
    if aspect == "4:5":
        vf = "crop=ih*4/5:ih,scale=1080:1350,fps=30"
        br = "6500k"
    else:
        vf = "scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,fps=30"
        br = "7500k"
    cmd = (
        f'ffmpeg -i "{input_mkv}" -vf "{vf}" '
        f"-c:v libx264 -profile:v high -level 4.1 -pix_fmt yuv420p "
        f"-b:v {br} -c:a aac -b:a 160k -ar 48000 -movflags +faststart "
        f'"{output_mp4}"'
    )
    return {"aspect": aspect, "command": cmd}


TOOLS_REGISTRY = [
    (
        "generate_synthetic_dicom_phantom",
        "Generate an uncompressed Explicit VR Little Endian CT DICOM Part 10 phantom series + packed raw volume.",
        generate_synthetic_dicom_phantom,
        {
            "type": "object",
            "properties": {
                "output_dir": {"type": "string", "default": "data/synthetic_thorax_ct"},
                "size_xy": {"type": "integer", "default": 64},
                "num_slices": {"type": "integer", "default": 48},
                "also_export_packed_raw": {"type": "boolean", "default": True},
            },
        },
    ),
    (
        "inspect_dicom_headers",
        "Inspect DICOM Part 10 header, Transfer Syntax UID, Hounsfield rescale tags, and pixel byte count.",
        inspect_dicom_headers,
        {
            "type": "object",
            "properties": {"file_path": {"type": "string"}},
            "required": ["file_path"],
        },
    ),
    (
        "decompress_dicom_series",
        "Decompress compressed DICOM files (e.g. JPEG2000) to Explicit VR Little Endian via pydicom.",
        decompress_dicom_series,
        {
            "type": "object",
            "properties": {
                "input_dir": {"type": "string"},
                "output_dir": {"type": "string"},
            },
            "required": ["input_dir", "output_dir"],
        },
    ),
    (
        "benchmark_windowing_rgba",
        "Benchmark reference Python linear WL/WW -> 8-bit RGBA mapping on a CT slice and log to metrics_ledger.json.",
        benchmark_windowing_rgba,
        {
            "type": "object",
            "properties": {
                "rows": {"type": "integer", "default": 512},
                "cols": {"type": "integer", "default": 512},
                "window_center": {"type": "number", "default": 400.0},
                "window_width": {"type": "number", "default": 1800.0},
                "log_to_ledger": {"type": "boolean", "default": True},
            },
        },
    ),
    (
        "check_blood_toolchain",
        "Check availability and versions of blood, wasm-ld, wasm-opt, clang, node, ffmpeg, and python3.",
        check_blood_toolchain,
        {"type": "object", "additionalProperties": False},
    ),
    (
        "measure_wasm_and_benchmark",
        "Measure raw and gzip-9 .wasm artifact size and log benchmark run into loop/metrics_ledger.json.",
        measure_wasm_and_benchmark,
        {
            "type": "object",
            "properties": {
                "wasm_path": {"type": "string"},
                "parse_ms": {"type": "number"},
                "rgba_map_us": {"type": "number"},
                "fps": {"type": "number"},
                "notes": {"type": "string"},
            },
            "required": ["wasm_path"],
        },
    ),
    (
        "validate_wgsl_and_web_bundle",
        "Validate WebGPU WGSL 3D uniformity, 2D Canvas putImageData drawer, COOP/COEP _headers, and disclaimer.",
        validate_wgsl_and_web_bundle,
        {
            "type": "object",
            "properties": {"web_dir": {"type": "string", "default": "web"}},
        },
    ),
    (
        "export_linkedin_video_command",
        "Generate an FFmpeg command for LinkedIn-ready 16:9 or 4:5 H.264 High yuv420p +faststart MP4.",
        export_linkedin_video_command,
        {
            "type": "object",
            "properties": {
                "input_mkv": {"type": "string", "default": "demo_capture.mkv"},
                "aspect": {"type": "string", "enum": ["16:9", "4:5"], "default": "16:9"},
                "output_mp4": {"type": "string", "default": "linkedin_blood_dicom_demo.mp4"},
            },
        },
    ),
]


def _run_stdlib_stdio_mcp() -> None:
    tool_map = {name: fn for name, _, fn, _ in TOOLS_REGISTRY}
    tool_specs = [
        {"name": name, "description": desc, "inputSchema": schema}
        for name, desc, _, schema in TOOLS_REGISTRY
    ]

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError:
            continue

        req_id = req.get("id")
        method = req.get("method", "")
        params = req.get("params") or {}

        if method == "initialize":
            resp = {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "protocolVersion": "2024-11-05",
                    "serverInfo": {"name": "blood-dicom-mcp", "version": "2.0.0"},
                    "capabilities": {"tools": {}},
                },
            }
        elif method == "notifications/initialized":
            continue
        elif method == "tools/list":
            resp = {"jsonrpc": "2.0", "id": req_id, "result": {"tools": tool_specs}}
        elif method == "tools/call":
            tname = params.get("name", "")
            targs = params.get("arguments") or {}
            fn = tool_map.get(tname)
            if fn is None:
                resp = {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {"code": -32601, "message": f"Unknown tool: {tname}"},
                }
            else:
                try:
                    out = fn(**targs)
                    resp = {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "content": [{"type": "text", "text": json.dumps(out, indent=2)}],
                            "isError": False,
                        },
                    }
                except Exception as exc:
                    resp = {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "content": [{"type": "text", "text": f"Tool execution error: {exc}"}],
                            "isError": True,
                        },
                    }
        else:
            if req_id is None:
                continue
            resp = {
                "jsonrpc": "2.0",
                "id": req_id,
                "error": {"code": -32601, "message": f"Method not supported: {method}"},
            }

        sys.stdout.write(json.dumps(resp) + "\n")
        sys.stdout.flush()


def main() -> None:
    try:
        from fastmcp import FastMCP  # type: ignore

        mcp = FastMCP("blood-dicom-mcp")
        for _, _, fn, _ in TOOLS_REGISTRY:
            mcp.tool()(fn)
        mcp.run(transport="stdio")
    except ImportError:
        _run_stdlib_stdio_mcp()


if __name__ == "__main__":
    main()
