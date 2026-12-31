#!/usr/bin/env python3
"""Antigravity Stop-hook verification loop gate (bounded to MAX_CONTINUATIONS = 5)."""

import json
import subprocess
import sys
from pathlib import Path

MAX_CONTINUATIONS = 5


def load_state(state_path: Path) -> dict:
    if state_path.exists():
        try:
            return json.loads(state_path.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {"continuations": 0, "gates": {}, "history": []}


def save_state(state_path: Path, state: dict) -> None:
    state_path.parent.mkdir(parents=True, exist_ok=True)
    state_path.write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")


def main() -> None:
    try:
        raw = sys.stdin.read()
        event = json.loads(raw) if raw.strip() else {}
        cwd = Path(event.get("cwd") or ".").resolve()
        continuation_active = bool(event.get("continuationActive", False))

        state_path = cwd / "loop" / "state.json"
        state = load_state(state_path)
        continuations = int(state.get("continuations", 0))

        if not state.get("active_loop", False):
            sys.stdout.write("{}\n")
            sys.stdout.flush()
            return

        if continuation_active and continuations >= MAX_CONTINUATIONS:
            state["active_loop"] = False
            state["halt_reason"] = f"Reached max continuations ({MAX_CONTINUATIONS})."
            save_state(state_path, state)
            sys.stdout.write("{}\n")
            sys.stdout.flush()
            return

        verifier = cwd / ".agents" / "skills" / "blood-dicom-wasm-proto" / "scripts" / "verify_bundle.py"
        if not verifier.exists():
            sys.stdout.write("{}\n")
            sys.stdout.flush()
            return

        proc = subprocess.run(
            [sys.executable, str(verifier), "--json", "--root", str(cwd)],
            capture_output=True,
            text=True,
            timeout=20,
        )
        try:
            report = json.loads(proc.stdout)
        except Exception:
            sys.stdout.write("{}\n")
            sys.stdout.flush()
            return

        failed = [k for k, v in report.get("gates", {}).items() if not v.get("ok", False)]
        state["gates"] = report.get("gates", {})

        if not failed:
            state["active_loop"] = False
            state["continuations"] = 0
            save_state(state_path, state)
            sys.stdout.write("{}\n")
            sys.stdout.flush()
            return

        state["continuations"] = continuations + 1
        save_state(state_path, state)
        reason = (
            f"[StopLoop {state['continuations']}/{MAX_CONTINUATIONS}] "
            f"Verification gates still failing: {', '.join(failed)}. "
            "Fix these gates, re-run `python3 loop/neon_orchestrator_loop.py --verify`, and confirm all checks pass."
        )
        sys.stdout.write(json.dumps({"decision": "continue", "reason": reason}) + "\n")
        sys.stdout.flush()
    except Exception:
        sys.stdout.write("{}\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
