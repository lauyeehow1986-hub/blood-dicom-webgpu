#!/usr/bin/env python3
"""Antigravity PreToolUse fail-closed safety gate.

Always exits 0 and emits valid JSON (`{"decision": "allow"}` or
`{"decision": "deny", "reason": "..."}`) so errors fail closed instead of open.
"""

import json
import re
import sys

BLOCKED_COMMAND_PATTERNS = [
    (r"(^|\s)rm\s+-rf\s+(/|~|\.|\.\.)", "Refusing destructive recursive delete command."),
    (r"(^|\s)sudo\s+", "Refusing privileged sudo execution inside prototype workspace."),
    (r"(^|\s)(mkfs|dd\s+if=|shutdown|reboot)\b", "Refusing destructive system command."),
    (r"curl\s+[^|]*\|\s*(sh|bash)", "Inspect install scripts before piping to sh/bash, or set BLOOD_ALLOW_INSTALL=1 explicitly."),
]

PHI_FILENAME_PATTERN = re.compile(
    r"(patient[_-]?phi|hipaa[_-]?raw|real[_-]?patient|mrn[_-]?export)",
    re.IGNORECASE,
)


def emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload) + "\n")
    sys.stdout.flush()


def main() -> None:
    try:
        raw = sys.stdin.read()
        event = json.loads(raw) if raw.strip() else {}
        tool_name = str(event.get("toolName") or event.get("tool_name") or "")
        tool_input = event.get("toolInput") or event.get("tool_input") or {}
        if not isinstance(tool_input, dict):
            tool_input = {"raw": str(tool_input)}

        if tool_name == "run_command":
            cmd = str(tool_input.get("command") or tool_input.get("cmd") or "")
            if "blood-lang.org/install.sh" in cmd and "BLOOD_ALLOW_INSTALL=1" in cmd:
                emit({"decision": "allow"})
                return
            for pattern, reason in BLOCKED_COMMAND_PATTERNS:
                if re.search(pattern, cmd):
                    emit({"decision": "deny", "reason": f"[SafetyGate] {reason}"})
                    return

        if tool_name in ("write_file", "edit_file"):
            target_path = str(
                tool_input.get("path")
                or tool_input.get("file_path")
                or tool_input.get("target")
                or ""
            )
            if PHI_FILENAME_PATTERN.search(target_path):
                emit({
                    "decision": "deny",
                    "reason": "[SafetyGate] Prototype workspace forbids real patient PHI files. Use synthetic or public CC-BY datasets only.",
                })
                return
            if target_path.startswith(("/etc/", "/usr/", "~/.ssh", "/home/")) or "..\.." in target_path or "../.." in target_path:
                emit({
                    "decision": "deny",
                    "reason": f"[SafetyGate] Refusing write outside workspace root: {target_path}",
                })
                return

        emit({"decision": "allow"})
    except Exception as exc:
        emit({
            "decision": "deny",
            "reason": f"[SafetyGate] Internal hook error (failing closed): {exc}",
        })


if __name__ == "__main__":
    main()
