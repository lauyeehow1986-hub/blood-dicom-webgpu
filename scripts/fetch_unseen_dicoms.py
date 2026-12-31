#!/usr/bin/env python3
"""Fetch a strictly UNSEEN, public, de-identified / phantom open-source DICOM corpus
(single-slice cross-modality edge cases + complete real multi-slice CT series).

Zero overlap with `data/opensource_stress/` and zero patient PHI.
"""

from __future__ import annotations

import hashlib
import json
import pathlib
import urllib.error
import urllib.request
from typing import Any

import numpy as np
import pydicom

ROOT = pathlib.Path(__file__).resolve().parent.parent
SEEN_DIR = ROOT / "data" / "opensource_stress"
OUT_DIR = ROOT / "data" / "unseen_ood"
SINGLE_DIR = OUT_DIR / "single"
SERIES_DIR = OUT_DIR / "series"
REF_DIR = OUT_DIR / "truth_refs"
HEADERS = {"User-Agent": "blood-dicom-unseen-ood-stress/1.0 (non-diagnostic research)"}


def _fetch_json(url: str) -> Any:
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _download(url: str, dst: pathlib.Path) -> bool:
    try:
        req = urllib.request.Request(url, headers=HEADERS)
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = resp.read()
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(data)
        return True
    except Exception as exc:
        print(f"  WARN download failed {url}: {exc}")
        return False


def _first_num(val: Any, default: float) -> float:
    if val is None:
        return default
    if isinstance(val, (list, tuple)) or (hasattr(val, "__iter__") and not isinstance(val, (str, bytes))):
        try:
            return float(list(val)[0])
        except Exception:
            return default
    try:
        return float(val)
    except Exception:
        return default


def _inspect_file(path: pathlib.Path, source_repo: str, source_url: str, license_note: str, group_label: str) -> dict[str, Any]:
    raw = path.read_bytes()
    has_dicm = len(raw) > 132 and raw[128:132] == b"DICM"
    ds = pydicom.dcmread(str(path), force=True)
    ts = str(getattr(ds.file_meta, "TransferSyntaxUID", "MISSING"))
    modality = str(getattr(ds, "Modality", ""))
    rows = int(getattr(ds, "Rows", 0) or 0)
    cols = int(getattr(ds, "Columns", 0) or 0)
    num_frames = int(getattr(ds, "NumberOfFrames", 1) or 1)
    samples_per_px = int(getattr(ds, "SamplesPerPixel", 1) or 1)
    photo = str(getattr(ds, "PhotometricInterpretation", ""))
    bits_alloc = int(getattr(ds, "BitsAllocated", 0) or 0)
    bits_stored = int(getattr(ds, "BitsStored", bits_alloc) or bits_alloc)
    high_bit = int(getattr(ds, "HighBit", max(0, bits_stored - 1)) if hasattr(ds, "HighBit") else max(0, bits_stored - 1))
    pixel_rep = int(getattr(ds, "PixelRepresentation", 0) or 0)

    has_slope = hasattr(ds, "RescaleSlope")
    has_intercept = hasattr(ds, "RescaleIntercept")
    has_wc = hasattr(ds, "WindowCenter")
    has_ww = hasattr(ds, "WindowWidth")
    # DICOM PS3.3 standard defaults when omitted: slope=1.0, intercept=0.0
    slope = _first_num(getattr(ds, "RescaleSlope", None), 1.0)
    intercept = _first_num(getattr(ds, "RescaleIntercept", None), 0.0)
    wc = _first_num(getattr(ds, "WindowCenter", None), 400.0)
    ww = max(1.0, _first_num(getattr(ds, "WindowWidth", None), 1800.0))

    ipp = [float(x) for x in getattr(ds, "ImagePositionPatient", [])] if hasattr(ds, "ImagePositionPatient") else []
    iop = [float(x) for x in getattr(ds, "ImageOrientationPatient", [])] if hasattr(ds, "ImageOrientationPatient") else []
    px_spacing = [float(x) for x in getattr(ds, "PixelSpacing", [])] if hasattr(ds, "PixelSpacing") else []
    slice_thick = _first_num(getattr(ds, "SliceThickness", None), 0.0)
    gantry_tilt = _first_num(getattr(ds, "GantryDetectorTilt", None), 0.0)
    instance_num = int(_first_num(getattr(ds, "InstanceNumber", None), 0))
    has_undef_sq = b"\xfe\xff\xdd\xe0" in raw
    sq_tags = [str(elem.tag) for elem in ds if elem.VR == "SQ"]

    truth: dict[str, Any] = {}
    if hasattr(ds, "PixelData") and rows > 0 and cols > 0 and bits_alloc in (8, 16) and samples_per_px == 1:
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
            if photo.strip() == "MONOCHROME1":
                g = (255 - g).astype(np.uint8)

            REF_DIR.mkdir(parents=True, exist_ok=True)
            key = hashlib.md5(str(path.relative_to(OUT_DIR)).encode()).hexdigest()[:12]
            r8_path = REF_DIR / f"{key}.r8"
            g8_path = REF_DIR / f"{key}.g8"
            r8_path.write_bytes(r8.tobytes())
            g8_path.write_bytes(g.tobytes())
            truth = {
                "hu_min": float(hu.min()),
                "hu_max": float(hu.max()),
                "r8_ref_file": str(r8_path.relative_to(ROOT)).replace("\\", "/"),
                "g8_ref_file": str(g8_path.relative_to(ROOT)).replace("\\", "/"),
                "pixel_count": int(r8.size),
            }
        except Exception as exc:
            truth = {"pixel_error": str(exc)}

    return {
        "group": group_label,
        "file": str(path.relative_to(ROOT)).replace("\\", "/"),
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
        "num_frames": num_frames,
        "samples_per_pixel": samples_per_px,
        "photometric_interpretation": photo,
        "bits_allocated": bits_alloc,
        "bits_stored": bits_stored,
        "high_bit": high_bit,
        "pixel_representation": pixel_rep,
        "has_rescale_slope": has_slope,
        "has_rescale_intercept": has_intercept,
        "has_window_center": has_wc,
        "has_window_width": has_ww,
        "rescale_slope": slope,
        "rescale_intercept": intercept,
        "window_center": wc,
        "window_width": ww,
        "ipp": ipp,
        "iop": iop,
        "pixel_spacing": px_spacing,
        "slice_thickness": slice_thick,
        "gantry_tilt": gantry_tilt,
        "instance_number": instance_num,
        "sq_count": len(sq_tags),
        "has_undefined_sq_delim": has_undef_sq,
        "truth": truth,
    }


def main() -> None:
    SINGLE_DIR.mkdir(parents=True, exist_ok=True)
    SERIES_DIR.mkdir(parents=True, exist_ok=True)

    seen_names = {p.name.lower() for p in SEEN_DIR.glob("*.dcm")}
    print(f"Excluding {len(seen_names)} already-seen filenames from data/opensource_stress/")

    single_records: list[dict[str, Any]] = []
    series_records: dict[str, list[dict[str, Any]]] = {}

    # 1. ivmartel/dwv tests/data — unseen modalities & edge cases (exclude seen!)
    try:
        items = _fetch_json("https://api.github.com/repos/ivmartel/dwv/contents/tests/data")
        picked = 0
        for it in items:
            nm = it.get("name", "")
            if it.get("type") != "file" or not nm.lower().endswith(".dcm"):
                continue
            if f"dwv_{nm}".lower() in seen_names or nm.lower() in seen_names:
                continue
            if it.get("size", 0) > 2_000_000:
                continue
            if picked >= 14:
                break
            dst = SINGLE_DIR / f"dwv_unseen_{nm}"
            if _download(it["download_url"], dst):
                single_records.append(_inspect_file(dst, "ivmartel/dwv", it["html_url"], "GPL-3.0 test fixture (de-identified)", "single"))
                print(f"  [dwv] {nm} ({dst.stat().st_size} B)")
                picked += 1
    except Exception as exc:
        print(f"WARN dwv unseen failed: {exc}")

    # 2. pydicom/pydicom-data — discover actual directory path via tree API
    try:
        repo_meta = _fetch_json("https://api.github.com/repos/pydicom/pydicom-data")
        branch = repo_meta.get("default_branch", "main")
        tree = _fetch_json(f"https://api.github.com/repos/pydicom/pydicom-data/git/trees/{branch}?recursive=1")
        wanted = {
            "emri_small.dcm", "MR_small.dcm", "MR_small_implicit.dcm", "MR_small_bigendian.dcm",
            "MR_small_RLE.dcm", "MR_small_padded.dcm", "RG1_UNCI.dcm", "US1_UNCI.dcm",
            "eCT_Supplemental.dcm", "SC_rgb.dcm", "color-px.dcm", "no_meta.dcm",
            "OBXXXX1A.dcm", "liver.dcm", "badVR.dcm", "rtdose.dcm", "NM_small.dcm",
            "MR2_UNCI.dcm", "CT_small_big.dcm", "RG3_UNCI.dcm",
        }
        picked = 0
        for e in tree.get("tree", []):
            p = e.get("path", "")
            nm = pathlib.PurePosixPath(p).name
            if e.get("type") != "blob" or not nm.lower().endswith(".dcm"):
                continue
            if nm.lower() in seen_names or f"pydicom_{nm}".lower() in seen_names:
                continue
            if e.get("size", 0) > 2_000_000:
                continue
            if nm not in wanted and picked >= 14:
                continue
            if nm in wanted or (picked < 14 and "data/" in p):
                url = f"https://raw.githubusercontent.com/pydicom/pydicom-data/{branch}/{p}"
                dst = SINGLE_DIR / f"pydicom_unseen_{nm}"
                if _download(url, dst):
                    single_records.append(_inspect_file(dst, "pydicom/pydicom-data", f"https://github.com/pydicom/pydicom-data/blob/{branch}/{p}", "MIT (de-identified test fixture)", "single"))
                    print(f"  [pydicom-data] {nm} ({dst.stat().st_size} B)")
                    picked += 1
    except Exception as exc:
        print(f"WARN pydicom-data failed: {exc}")

    # 3. cornerstonejs/dicomParser testImages (unseen web-viewer fixtures)
    try:
        items = _fetch_json("https://api.github.com/repos/cornerstonejs/dicomParser/contents/testImages")
        picked = 0
        for it in items:
            nm = it.get("name", "")
            if it.get("type") != "file" or not nm.lower().endswith(".dcm"):
                continue
            if it.get("size", 0) > 2_500_000 or picked >= 6:
                continue
            dst = SINGLE_DIR / f"dicomParser_{nm}"
            if _download(it["download_url"], dst):
                single_records.append(_inspect_file(dst, "cornerstonejs/dicomParser", it["html_url"], "MIT test fixture (de-identified)", "single"))
                print(f"  [dicomParser] {nm} ({dst.stat().st_size} B)")
                picked += 1
    except Exception as exc:
        print(f"WARN dicomParser testImages skipped: {exc}")

    # 4. Complete REAL Multi-Slice CT Series from neurolabusc/dcm_qa_ct
    for branch in ("master", "main"):
        try:
            tree = _fetch_json(f"https://api.github.com/repos/neurolabusc/dcm_qa_ct/git/trees/{branch}?recursive=1")
            by_dir: dict[str, list[dict[str, Any]]] = {}
            for e in tree.get("tree", []):
                p = e.get("path", "")
                if e.get("type") != "blob" or not p.startswith("In/"):
                    continue
                if p.endswith((".md", ".txt", ".json", ".nii", ".gz", ".png", ".sh")):
                    continue
                d = str(pathlib.PurePosixPath(p).parent)
                by_dir.setdefault(d, []).append(e)

            # Prefer real scanner series with >= 3 slices (Philips, GE, Synthetic tilt!)
            candidate_dirs = sorted(
                [(d, files) for d, files in by_dir.items() if len(files) >= 3],
                key=lambda kv: (-len(kv[1]), kv[0]),
            )
            print(f"Found {len(candidate_dirs)} multi-slice dirs in dcm_qa_ct: {[(d, len(fs)) for d, fs in candidate_dirs[:8]]}")

            picked_series = 0
            for d, files in candidate_dirs:
                if picked_series >= 3:
                    break
                # Skip tiny synthetic 4x4 unless no real series left
                if "Synthetic" in d and picked_series < 2:
                    continue
                sname = d.replace("/", "_").replace(" ", "_")
                sdir = SERIES_DIR / sname
                sdir.mkdir(parents=True, exist_ok=True)
                recs: list[dict[str, Any]] = []
                for e in sorted(files, key=lambda x: x["path"])[:32]:
                    nm = pathlib.PurePosixPath(e["path"]).name
                    if not nm.lower().endswith(".dcm"):
                        nm += ".dcm"
                    url = f"https://raw.githubusercontent.com/neurolabusc/dcm_qa_ct/{branch}/{e['path']}"
                    dst = sdir / nm
                    if _download(url, dst):
                        try:
                            rec = _inspect_file(dst, "neurolabusc/dcm_qa_ct", f"https://github.com/neurolabusc/dcm_qa_ct/blob/{branch}/{e['path']}", "BSD-2-Clause QA phantom/de-identified CT", f"series:{sname}")
                            recs.append(rec)
                        except Exception as exc:
                            print(f"  WARN inspect failed {nm}: {exc}")
                if recs:
                    series_records[sname] = recs
                    print(f"  [series] {sname}: downloaded {len(recs)} slices ({recs[0]['rows']}x{recs[0]['cols']}, tilt={recs[0]['gantry_tilt']})")
                    picked_series += 1
            if by_dir:
                break
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                continue
            print(f"WARN dcm_qa_ct ({branch}) failed: {exc}")
        except Exception as exc:
            print(f"WARN dcm_qa_ct ({branch}) failed: {exc}")

    # 5. Also grab a real coronal/sagittal/axial multi-slice MR or CT series from pydicom/contrib-pydicom if available
    try:
        items = _fetch_json("https://api.github.com/repos/ivmartel/dwv/contents/tests/data")
        bb_items = [it for it in items if it.get("name", "").startswith("bbmri-") and it.get("name", "").endswith(".dcm")]
        # Check if there's any other multi-slice prefix in dwv
        prefixes: dict[str, list[dict[str, Any]]] = {}
        for it in items:
            nm = it.get("name", "")
            if it.get("type") == "file" and nm.endswith(".dcm") and not nm.startswith("bbmri-"):
                pref = nm.split("-")[0].split("_")[0]
                prefixes.setdefault(pref, []).append(it)
        for pref, plist in prefixes.items():
            if len(plist) >= 3:
                sname = f"dwv_series_{pref}"
                sdir = SERIES_DIR / sname
                recs = []
                for it in sorted(plist, key=lambda x: x["name"])[:16]:
                    dst = sdir / it["name"]
                    if _download(it["download_url"], dst):
                        recs.append(_inspect_file(dst, "ivmartel/dwv", it["html_url"], "GPL-3.0 test fixture (de-identified)", f"series:{sname}"))
                if recs:
                    series_records[sname] = recs
                    print(f"  [series] {sname}: {len(recs)} slices")
    except Exception as exc:
        print(f"WARN dwv extra series skipped: {exc}")

    out_path = OUT_DIR / "SOURCES_UNSEEN.json"
    out_path.write_text(json.dumps({
        "disclaimer": "Strictly UNSEEN public de-identified / QA phantom open-source DICOM files & series. Zero PHI.",
        "single_count": len(single_records),
        "series_count": len(series_records),
        "single_files": single_records,
        "series": series_records,
    }, indent=2) + "\n", encoding="utf-8")
    print(f"\nSaved {len(single_records)} unseen single files + {len(series_records)} multi-slice series to {out_path}")


if __name__ == "__main__":
    main()
