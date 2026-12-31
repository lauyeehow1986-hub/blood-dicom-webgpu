#!/usr/bin/env python3
"""Metric-ratchet & gate controller for Antigravity Neon Orchestrator High (v2)."""

import argparse
import json
import subprocess
import sys
from pathlib import Path


def init_loop(root: Path) -> None:
    state_path = root / "loop" / "state.json"
    tmpl_path = root / "loop" / "state.template.json"
    data = json.loads(tmpl_path.read_text(encoding="utf-8")) if tmpl_path.exists() else {}
    data["active_loop"] = True
    data["continuations"] = 0
    state_path.parent.mkdir(parents=True, exist_ok=True)
    state_path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    print(f"Initialized active Stop-hook convergence loop in {state_path}")


def ratchet_check(root: Path) -> int:
    ledger_path = root / "loop" / "metrics_ledger.json"
    if not ledger_path.exists():
        print("No metrics_ledger.json yet — skipping ratchet comparison.")
        return 0
    runs = [
        r for r in json.loads(ledger_path.read_text(encoding="utf-8")).get("runs", [])
        if r.get("kind") == "blood_wasm_build"
    ]
    if len(runs) < 2:
        print(f"Recorded {len(runs)} Wasm build run(s); need >=2 for regression ratchet.")
        return 0

    prev, curr = runs[-2], runs[-1]
    regressions = []
    if prev.get("gzip_bytes", 0) > 0 and curr.get("gzip_bytes", 0) > prev["gzip_bytes"] * 1.10:
        regressions.append(f"Wasm gzip grew >10%: {prev['gzip_bytes']}B -> {curr['gzip_bytes']}B")
    if prev.get("parse_ms") is not None and curr.get("parse_ms") is not None and curr["parse_ms"] > prev["parse_ms"] * 1.20:
        regressions.append(f"Parse latency regressed >20%: {prev['parse_ms']}ms -> {curr['parse_ms']}ms")
    if prev.get("rgba_map_us") is not None and curr.get("rgba_map_us") is not None and curr["rgba_map_us"] > prev["rgba_map_us"] * 1.20:
        regressions.append(f"2D RGBA windowing regressed >20%: {prev['rgba_map_us']}us -> {curr['rgba_map_us']}us")

    if regressions:
        print("RATCHET REGRESSION DETECTED:")
        for r in regressions:
            print("  -", r)
        return 2

    print("Ratchet OK: no Wasm size or latency regressions.")
    return 0


def run_verify(root: Path, strict: bool) -> int:
    verifier = root / ".agents" / "skills" / "blood-dicom-wasm-proto" / "scripts" / "verify_bundle.py"
    cmd = [sys.executable, str(verifier), "--root", str(root)]
    if strict:
        cmd.append("--strict")
    return subprocess.run(cmd).returncode


def main() -> None:
    parser = argparse.ArgumentParser(description="Neon Orchestrator convergence loop controller (v2).")
    parser.add_argument("--root", default=".", help="Workspace root")
    parser.add_argument("--init", action="store_true", help="Activate Stop-hook verification loop")
    parser.add_argument("--verify", action="store_true", help="Run verification gates + metric ratchet")
    parser.add_argument("--strict", action="store_true", help="Exit non-zero on gate failure")
    args = parser.parse_args()

    root = Path(args.root).resolve()
    if args.init:
        init_loop(root)
    if args.verify:
        rc1 = run_verify(root, args.strict)
        rc2 = ratchet_check(root)
        sys.exit(rc1 or (rc2 if args.strict else 0))


if __name__ == "__main__":
    main()
