#!/usr/bin/env python3
"""Standalone verification CLI for the Blood-Wasm + WebGPU 3D & 2D DICOM prototype (v2)."""

import argparse
import json
import sys
from pathlib import Path


def check_dicom_dir(root: Path) -> dict:
    candidates = list(root.glob("data/**/*.dcm")) + list(root.glob("web/data/**/*.dcm"))
    if not candidates:
        return {"ok": False, "detail": "No .dcm files found under data/ or web/data/. Call MCP generate_synthetic_dicom_phantom."}
    valid = 0
    for f in candidates[:10]:
        b = f.read_bytes()
        if len(b) > 136 and b[128:132] == b"DICM":
            valid += 1
    if valid == 0:
        return {"ok": False, "detail": f"Found {len(candidates)} .dcm files, none had valid 128B preamble + DICM magic."}
    return {"ok": True, "detail": f"Validated {valid}/{min(len(candidates), 10)} sampled Part 10 files (total {len(candidates)})."}


def check_web_bundle(root: Path) -> dict:
    web_dir = root / "web" if (root / "web" / "index.html").exists() else root / "starter" / "web"
    required = ["index.html", "main.js", "raymarch.wgsl", "_headers"]
    missing = [f for f in required if not (web_dir / f).exists()]
    if missing:
        return {"ok": False, "detail": f"Missing web files in {web_dir}: {missing}"}

    wgsl = (web_dir / "raymarch.wgsl").read_text(encoding="utf-8", errors="replace")
    if "texture_3d" not in wgsl or "textureSampleLevel" not in wgsl:
        return {"ok": False, "detail": "raymarch.wgsl must use texture_3d and textureSampleLevel."}

    js = (web_dir / "main.js").read_text(encoding="utf-8", errors="replace")
    if "putImageData" not in js:
        return {"ok": False, "detail": "main.js missing 2D axial slice RGBA putImageData drawer."}

    headers = (web_dir / "_headers").read_text(encoding="utf-8", errors="replace")
    if "Cross-Origin-Opener-Policy: same-origin" not in headers or "Cross-Origin-Embedder-Policy: require-corp" not in headers:
        return {"ok": False, "detail": "_headers missing COOP/COEP directives."}

    html = (web_dir / "index.html").read_text(encoding="utf-8", errors="replace").lower()
    if "non-diagnostic" not in html and "not for clinical" not in html:
        return {"ok": False, "detail": "index.html missing visible non-diagnostic disclaimer."}

    return {"ok": True, "detail": f"WebGPU 3D + 2D Axial Canvas bundle verified in {web_dir.relative_to(root)}."}


def check_blood_source(root: Path) -> dict:
    bad_ext = list(root.glob("src/**/*.bl")) + list(root.glob("blood/**/*.bl"))
    if bad_ext:
        return {"ok": False, "detail": f"Found .bl files ({[str(p.relative_to(root)) for p in bad_ext]}). Rename to .blood."}
    blood_files = list(root.glob("src/**/*.blood")) + list(root.glob("blood/**/*.blood"))
    if blood_files:
        names = [p.name for p in blood_files]
        return {"ok": True, "detail": f"Found {len(blood_files)} .blood source file(s): {names[:6]}"}
    return {"ok": False, "detail": "Implement src/parser.blood and src/windowing.blood from starter/blood/*.template."}


def check_metrics_ledger(root: Path) -> dict:
    ledger = root / "loop" / "metrics_ledger.json"
    if not ledger.exists():
        return {"ok": False, "detail": "loop/metrics_ledger.json missing. Run MCP measure_wasm_and_benchmark or benchmark_windowing_rgba."}
    try:
        data = json.loads(ledger.read_text(encoding="utf-8"))
        runs = data.get("runs", [])
        if not runs:
            return {"ok": False, "detail": "loop/metrics_ledger.json has 0 recorded runs."}
        return {"ok": True, "detail": f"Ledger contains {len(runs)} recorded run(s)."}
    except Exception as exc:
        return {"ok": False, "detail": f"Invalid metrics_ledger.json: {exc}"}


def check_linkedin_assets(root: Path) -> dict:
    draft = root / "docs" / "LINKEDIN_POST_FINAL.md"
    playbook = root / "docs" / "LINKEDIN_PLAYBOOK.md"
    if draft.exists():
        txt = draft.read_text(encoding="utf-8", errors="replace").lower()
        if "non-diagnostic" in txt or "prototype" in txt:
            return {"ok": True, "detail": "Final LinkedIn post draft verified with prototype disclaimer."}
        return {"ok": False, "detail": "docs/LINKEDIN_POST_FINAL.md missing prototype/non-diagnostic disclaimer."}
    if playbook.exists():
        return {"ok": True, "detail": "docs/LINKEDIN_PLAYBOOK.md present (generate docs/LINKEDIN_POST_FINAL.md after benchmarks)."}
    return {"ok": False, "detail": "Missing LinkedIn playbook/draft."}


def main() -> None:
    parser = argparse.ArgumentParser(description="Verify Blood-Wasm + WebGPU 3D & 2D DICOM prototype gates (v2).")
    parser.add_argument("--root", default=".", help="Workspace root directory (default: .)")
    parser.add_argument("--json", action="store_true", help="Emit machine-readable JSON")
    parser.add_argument("--strict", action="store_true", help="Exit 1 if any gate fails")
    args = parser.parse_args()

    root = Path(args.root).resolve()
    gates = {
        "dicom_dataset": check_dicom_dir(root),
        "webgpu_and_2d_bundle": check_web_bundle(root),
        "blood_source": check_blood_source(root),
        "metrics_ledger": check_metrics_ledger(root),
        "linkedin_assets": check_linkedin_assets(root),
    }
    all_ok = all(g["ok"] for g in gates.values())
    result = {"ok": all_ok, "root": str(root), "gates": gates}

    if args.json:
        print(json.dumps(result, indent=2))
    else:
        print(f"=== Verification Report v2 ({root}) ===")
        for name, info in gates.items():
            icon = "PASS" if info["ok"] else "FAIL"
            print(f"[{icon}] {name}: {info['detail']}")
        print(f"Overall: {'ALL GATES PASSED' if all_ok else 'INCOMPLETE'}")

    if args.strict and not all_ok:
        sys.exit(1)


if __name__ == "__main__":
    main()
