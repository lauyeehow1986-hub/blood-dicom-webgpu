#!/usr/bin/env python3
"""Fetch public, de-identified / phantom open-source uncompressed CT DICOM files
for stress-testing Blood-Wasm (`web/blood_dicom.wasm`) and `web/main.js`.

Zero patient PHI: uses only built-in `pydicom` test fixtures and public GitHub
test/QA repositories (`neurolabusc/dcm_qa_ct`, `ivmartel/dwv`, `pydicom/pydicom-data`).
"""

from __future__ import annotations

import hashlib
import json
import pathlib
import shutil
import urllib.error
import urllib.request
from typing import Any

import numpy as np
import pydicom
import pydicom.data
from pydicom.uid import ExplicitVRLittleEndian

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "data" / "opensource_stress"
EVRLE_DIR = OUT_DIR / "converted_evrle"
HEADERS = {"User-Agent": "blood-dicom-stress-test/1.0 (non-diagnostic research)"}


def _fetch_json(url: str) -> Any:
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _download(url: str, dst: pathlib.Path) -> bool:
    try:
        req = urllib.request.Request(url, headers=HEADERS)
        with urllib.request.urlopen(req, timeout=25) as resp:
            data = resp.read()
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(data)
        return True
    except Exception as exc:
        print(f"  WARN download failed {url}: {exc}")
        return False


def _has_undefined_sq(ds: pydicom.Dataset) -> bool:
    # Check raw bytes for FFFE,E0DD sequence delimitation item or SQ with 0xFFFFFFFF
    try:
        raw = ds.filename and pathlib.Path(ds.filename).read_bytes() or b""
        return b"\xfe\xff\xdd\xe0" in raw
    except Exception:
        return False


def _has_sci_ds(raw_bytes: bytes) -> bool:
    # Quick heuristic: look for e/E exponent in DS tags (0028,1050..1053)
    import re
    for tag in (b"\x28\x00\x50\x10DS", b"\x28\x00\x51\x10DS", b"\x28\x00\x52\x10DS", b"\x28\x00\x53\x10DS"):
        idx = raw_bytes.find(tag)
        if idx != -1 and idx + 8 <= len(raw_bytes):
            ln = int.from_bytes(raw_bytes[idx + 6 : idx + 8], "little")
            val = raw_bytes[idx + 8 : idx + 8 + ln]
            if re.search(rb"[0-9][eE][+-]?[0-9]", val):
                return True
    return False


def _first_num(val: Any, default: float) -> float:
    if val is None:
        return default
    if isinstance(val, (list, tuple)) or hasattr(val, "__iter__") and not isinstance(val, (str, bytes)):
        try:
            return float(list(val)[0])
        except Exception:
            return default
    try:
        return float(val)
    except Exception:
        return default


def _inspect_and_truth(path: pathlib.Path, source_repo: str, source_url: str, license_note: str) -> dict[str, Any]:
    raw = path.read_bytes()
    has_dicm = len(raw) > 132 and raw[128:132] == b"DICM"
    ds = pydicom.dcmread(str(path), force=True)
    ts = str(getattr(ds.file_meta, "TransferSyntaxUID", "MISSING"))
    rows = int(getattr(ds, "Rows", 0) or 0)
    cols = int(getattr(ds, "Columns", 0) or 0)
    bits_alloc = int(getattr(ds, "BitsAllocated", 0) or 0)
    bits_stored = int(getattr(ds, "BitsStored", 0) or 0)
    high_bit = int(getattr(ds, "HighBit", 0) or 0)
    pixel_rep = int(getattr(ds, "PixelRepresentation", 0) or 0)
    photo = str(getattr(ds, "PhotometricInterpretation", ""))
    modality = str(getattr(ds, "Modality", ""))
    slope = _first_num(getattr(ds, "RescaleSlope", None), 1.0)
    intercept = _first_num(getattr(ds, "RescaleIntercept", None), 0.0)
    wc = _first_num(getattr(ds, "WindowCenter", None), 400.0)
    ww = max(1.0, _first_num(getattr(ds, "WindowWidth", None), 1800.0))
    px_spacing = [float(x) for x in getattr(ds, "PixelSpacing", [])] if hasattr(ds, "PixelSpacing") else []
    slice_thick = _first_num(getattr(ds, "SliceThickness", None), 0.0)
    has_undef_sq = b"\xfe\xff\xdd\xe0" in raw
    has_sci = _has_sci_ds(raw)

    # Check if raw contains multi-valued DS for WindowCenter/Width
    wc_multi = hasattr(getattr(ds, "WindowCenter", None), "__iter__") and not isinstance(getattr(ds, "WindowCenter", None), (str, bytes))
    ww_multi = hasattr(getattr(ds, "WindowWidth", None), "__iter__") and not isinstance(getattr(ds, "WindowWidth", None), (str, bytes))

    # Count SQ tags present in top-level dataset
    sq_tags = [str(elem.tag) for elem in ds if elem.VR == "SQ"]

    truth: dict[str, Any] = {}
    if hasattr(ds, "PixelData") and rows > 0 and cols > 0 and bits_alloc in (8, 16):
        try:
            arr = ds.pixel_array.astype(np.float32)
            if arr.ndim == 3:
                arr = arr[0]
            hu = arr * slope + intercept
            r8 = np.clip(np.floor((hu + 1024.0) * (255.0 / 4095.0) + 0.5), 0, 255).astype(np.uint8)
            ww_eff = max(1.0, ww - 1.0)
            wc_shift = wc - 0.5
            low = wc_shift - ww_eff * 0.5
            high = wc_shift + ww_eff * 0.5
            inv_span = 255.0 / ww_eff
            g = np.where(
                hu <= low,
                0,
                np.where(hu > high, 255, np.clip(np.floor((hu - wc_shift) * inv_span + 127.5 + 0.5), 0, 255)),
            ).astype(np.uint8)
            truth = {
                "hu_min": float(hu.min()),
                "hu_max": float(hu.max()),
                "hu_mean": round(float(hu.mean()), 2),
                "r8_sha256": hashlib.sha256(r8.tobytes()).hexdigest(),
                "r8_sample64": r8.ravel()[:64].tolist(),
                "r8_stats": {"min": int(r8.min()), "max": int(r8.max()), "mean": round(float(r8.mean()), 3)},
                "rgba_g_sha256": hashlib.sha256(g.tobytes()).hexdigest(),
                "rgba_g_sample64": g.ravel()[:64].tolist(),
                "rgba_g_stats": {"min": int(g.min()), "max": int(g.max()), "mean": round(float(g.mean()), 3)},
                "pixel_count": int(r8.size),
                "raw_pixel_min": int(arr.min()),
                "raw_pixel_max": int(arr.max()),
            }
            # Also save full reference r8 bytes for exact byte-by-byte diff in Node
            ref_path = OUT_DIR / "truth_refs" / f"{path.stem}_{path.parent.name}.r8"
            ref_path.parent.mkdir(parents=True, exist_ok=True)
            ref_path.write_bytes(r8.tobytes())
            truth["r8_ref_file"] = str(ref_path.relative_to(ROOT)).replace("\\", "/")

            ref_g_path = OUT_DIR / "truth_refs" / f"{path.stem}_{path.parent.name}.g8"
            ref_g_path.write_bytes(g.tobytes())
            truth["rgba_g_ref_file"] = str(ref_g_path.relative_to(ROOT)).replace("\\", "/")
        except Exception as exc:
            truth = {"pixel_error": str(exc)}

    rel = str(path.relative_to(ROOT)).replace("\\", "/")
    return {
        "file": rel,
        "name": path.name,
        "source_repo": source_repo,
        "source_url": source_url,
        "license": license_note,
        "file_bytes": len(raw),
        "has_dicm_magic": has_dicm,
        "transfer_syntax_uid": ts,
        "modality": modality,
        "rows": rows,
        "cols": cols,
        "bits_allocated": bits_alloc,
        "bits_stored": bits_stored,
        "high_bit": high_bit,
        "pixel_representation": pixel_rep,
        "photometric_interpretation": photo,
        "rescale_slope": slope,
        "rescale_intercept": intercept,
        "window_center": wc,
        "window_width": ww,
        "wc_multi_valued": wc_multi,
        "ww_multi_valued": ww_multi,
        "pixel_spacing": px_spacing,
        "slice_thickness": slice_thick,
        "sq_tags": sq_tags,
        "has_undefined_sq_delim": has_undef_sq,
        "has_scientific_ds": has_sci,
        "truth": truth,
    }


def _convert_to_evrle(src: pathlib.Path, dst: pathlib.Path) -> bool:
    try:
        ds = pydicom.dcmread(str(src), force=True)
        if not hasattr(ds, "PixelData"):
            return False
        if not hasattr(ds, "file_meta") or not getattr(ds.file_meta, "TransferSyntaxUID", None):
            return False
        ts = ds.file_meta.TransferSyntaxUID
        if ts.is_compressed:
            ds.decompress()
        ds.file_meta.TransferSyntaxUID = ExplicitVRLittleEndian
        dst.parent.mkdir(parents=True, exist_ok=True)
        ds.save_as(str(dst), write_like_original=False)
        return True
    except Exception as exc:
        print(f"  WARN EVRLE convert failed {src.name}: {exc}")
        return False


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    EVRLE_DIR.mkdir(parents=True, exist_ok=True)

    downloaded: list[tuple[pathlib.Path, str, str, str]] = []

    # 1. pydicom built-in CT_small.dcm
    ct_small = pathlib.Path(pydicom.data.get_testdata_file("CT_small.dcm"))
    dst_small = OUT_DIR / "pydicom_CT_small.dcm"
    shutil.copy2(ct_small, dst_small)
    downloaded.append((
        dst_small,
        "pydicom/pydicom-data",
        "https://github.com/pydicom/pydicom-data/blob/main/data_store/data/CT_small.dcm",
        "MIT (de-identified sample)",
    ))
    print(f"Copied built-in {dst_small.name} ({dst_small.stat().st_size} B)")

    # 2. ivmartel/dwv tests/data — discover uncompressed CT/MRI test DICOMs
    dwv_api = "https://api.github.com/repos/ivmartel/dwv/contents/tests/data"
    try:
        items = _fetch_json(dwv_api)
        targets = [
            it for it in items
            if it.get("type") == "file"
            and it.get("name", "").lower().endswith(".dcm")
            and any(k in it.get("name", "").lower() for k in ("toutatix", "goudurix", "osirix", "bbmri", "cta", "ct", "anon"))
            and it.get("size", 0) < 2_500_000
        ]
        # Cap to keep corpus fast & tidy
        for it in targets[:10]:
            name = f"dwv_{it['name']}"
            dst = OUT_DIR / name
            if _download(it["download_url"], dst):
                downloaded.append((dst, "ivmartel/dwv", it["html_url"], "GPL-3.0 test fixture (de-identified)"))
                print(f"Downloaded {name} ({dst.stat().st_size} B)")
    except Exception as exc:
        print(f"WARN dwv listing failed: {exc}")

    # 3. neurolabusc/dcm_qa_ct — real vendor CT scanner series (Siemens/GE/Philips/Toshiba)
    for branch in ("master", "main"):
        try:
            tree = _fetch_json(f"https://api.github.com/repos/neurolabusc/dcm_qa_ct/git/trees/{branch}?recursive=1")
            dcm_entries = [
                e for e in tree.get("tree", [])
                if e.get("type") == "blob"
                and e.get("size", 0) > 1024
                and e.get("size", 0) < 2_000_000
                and (e.get("path", "").lower().endswith(".dcm") or "In/" in e.get("path", ""))
            ]
            # Pick up to 2 representative slices per top-level folder (max 8 folders / 12 files)
            by_dir: dict[str, list[dict[str, Any]]] = {}
            for e in dcm_entries:
                p = e["path"]
                if p.endswith((".md", ".txt", ".json", ".nii", ".gz", ".bvec", ".bval", ".png", ".sh")):
                    continue
                d = str(pathlib.PurePosixPath(p).parent)
                by_dir.setdefault(d, []).append(e)
            picked = 0
            for d in sorted(by_dir.keys()):
                if picked >= 10:
                    break
                for e in by_dir[d][:1]:
                    raw_url = f"https://raw.githubusercontent.com/neurolabusc/dcm_qa_ct/{branch}/{e['path']}"
                    safe_name = "dcm_qa_ct_" + e["path"].replace("/", "_")
                    if not safe_name.lower().endswith(".dcm"):
                        safe_name += ".dcm"
                    dst = OUT_DIR / safe_name
                    if _download(raw_url, dst):
                        # Validate it actually looks like DICOM
                        try:
                            ds_chk = pydicom.dcmread(str(dst), stop_before_pixels=True, force=True)
                            if hasattr(ds_chk, "Rows"):
                                downloaded.append((
                                    dst,
                                    "neurolabusc/dcm_qa_ct",
                                    f"https://github.com/neurolabusc/dcm_qa_ct/blob/{branch}/{e['path']}",
                                    "BSD-2-Clause QA phantom/de-identified CT",
                                ))
                                print(f"Downloaded {safe_name} ({dst.stat().st_size} B)")
                                picked += 1
                            else:
                                dst.unlink(missing_ok=True)
                        except Exception:
                            dst.unlink(missing_ok=True)
            if dcm_entries:
                break
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                continue
            print(f"WARN dcm_qa_ct ({branch}) failed: {exc}")
        except Exception as exc:
            print(f"WARN dcm_qa_ct ({branch}) failed: {exc}")

    # 4. Also inspect extra pydicom-data uncompressed CT/edge files from GitHub
    pd_targets = [
        ("examples_CT_small_orig.dcm", "https://raw.githubusercontent.com/pydicom/pydicom-data/main/data_store/data/CT_small.dcm"),
        ("pydicom_emri_small.dcm", "https://raw.githubusercontent.com/pydicom/pydicom-data/main/data_store/data/emri_small.dcm"),
        ("pydicom_MR_small.dcm", "https://raw.githubusercontent.com/pydicom/pydicom-data/main/data_store/data/MR_small.dcm"),
        ("pydicom_MR_small_implicit.dcm", "https://raw.githubusercontent.com/pydicom/pydicom-data/main/data_store/data/MR_small_implicit.dcm"),
        ("pydicom_MR_small_bigendian.dcm", "https://raw.githubusercontent.com/pydicom/pydicom-data/main/data_store/data/MR_small_bigendian.dcm"),
        ("pydicom_OBXXXX1A.dcm", "https://raw.githubusercontent.com/pydicom/pydicom-data/main/data_store/data/OBXXXX1A.dcm"),
        ("pydicom_CT_bigendian.dcm", "https://raw.githubusercontent.com/pydicom/pydicom-data/main/data_store/data/MR_small_expb.dcm"),
    ]
    for name, url in pd_targets:
        if name == "examples_CT_small_orig.dcm":
            continue
        dst = OUT_DIR / name
        if _download(url, dst):
            downloaded.append((dst, "pydicom/pydicom-data", url, "MIT (de-identified test fixture)"))
            print(f"Downloaded {name} ({dst.stat().st_size} B)")

    # Build ground-truth manifest + EVRLE conversions for non-EVRLE uncompressed files
    records: list[dict[str, Any]] = []
    for path, repo, url, lic in downloaded:
        rec = _inspect_and_truth(path, repo, url, lic)
        records.append(rec)
        if rec["transfer_syntax_uid"] != "1.2.840.10008.1.2.1" and rec["rows"] > 0:
            conv = EVRLE_DIR / f"evrle_{path.name}"
            if _convert_to_evrle(path, conv):
                crec = _inspect_and_truth(conv, f"{repo} (converted->EVRLE)", url, lic)
                crec["converted_from"] = rec["file"]
                crec["original_ts"] = rec["transfer_syntax_uid"]
                records.append(crec)

    out_json = OUT_DIR / "SOURCES.json"
    out_json.write_text(json.dumps({"disclaimer": "Public de-identified / phantom open-source test files only. Zero PHI.", "files": records}, indent=2) + "\n", encoding="utf-8")
    print(f"\nSaved {len(records)} inspected file records to {out_json}")


if __name__ == "__main__":
    main()
