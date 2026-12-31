#!/usr/bin/env python3
"""Antigravity PostToolUse validator for JSON, WGSL, .blood, _headers, and index.html."""

import json
import sys
from pathlib import Path


def validate_file(path_str: str) -> list[str]:
    warnings: list[str] = []
    if not path_str:
        return warnings
    p = Path(path_str)
    if not p.exists() or not p.is_file():
        return warnings

    name = p.name
    suffix = p.suffix.lower()
    try:
        text = p.read_text(encoding="utf-8", errors="replace")
    except Exception as exc:
        return [f"Could not read {path_str}: {exc}"]

    if suffix == ".bl":
        warnings.append(
            f"File {path_str} uses '.bl' extension — anomalyco/blood source files use '.blood'."
        )
    elif suffix == ".blood":
        if "std.Unsafe" in text and "ffi" not in str(p).lower():
            warnings.append(
                f"{path_str} references std.Unsafe outside a local ffi package. "
                "Keep parser.blood and windowing.blood 100% pure safe Blood."
            )
    elif suffix == ".json":
        try:
            json.loads(text)
        except json.JSONDecodeError as exc:
            warnings.append(f"Invalid JSON in {path_str}: {exc}")
    elif suffix == ".wgsl":
        if "@fragment" not in text and "@compute" not in text and "@vertex" not in text:
            warnings.append(f"WGSL file {path_str} has no @vertex/@fragment/@compute entry point.")
        if "texture_3d" in text and "textureSampleLevel" not in text and "textureLoad" not in text:
            warnings.append(
                f"WGSL file {path_str} declares texture_3d without textureSampleLevel/textureLoad "
                "(required inside non-uniform raymarching loops)."
            )
    elif name == "_headers":
        if "Cross-Origin-Opener-Policy: same-origin" not in text:
            warnings.append("_headers missing 'Cross-Origin-Opener-Policy: same-origin'.")
        if "Cross-Origin-Embedder-Policy: require-corp" not in text:
            warnings.append("_headers missing 'Cross-Origin-Embedder-Policy: require-corp'.")
    elif name == "index.html":
        lower = text.lower()
        if "non-diagnostic" not in lower and "not for clinical" not in lower:
            warnings.append(f"{path_str} is missing a visible non-diagnostic prototype disclaimer.")

    return warnings


def main() -> None:
    try:
        raw = sys.stdin.read()
        event = json.loads(raw) if raw.strip() else {}
        tool_input = event.get("toolInput") or event.get("tool_input") or {}
        path_str = ""
        if isinstance(tool_input, dict):
            path_str = str(
                tool_input.get("path")
                or tool_input.get("file_path")
                or tool_input.get("target")
                or ""
            )

        warnings = validate_file(path_str)
        if warnings:
            msg = "[PostEditValidator] " + " | ".join(warnings)
            sys.stdout.write(json.dumps({"systemMessage": msg}) + "\n")
        else:
            sys.stdout.write("{}\n")
        sys.stdout.flush()
    except Exception:
        sys.stdout.write("{}\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
