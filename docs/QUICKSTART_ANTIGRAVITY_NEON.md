# 5-Minute Quickstart — Google Antigravity IDE (Neon Orchestrator High, v2)

1. **Extract & open workspace** in Google Antigravity IDE or Antigravity CLI.
2. **Optional Python deps:** `pip install -r mcp/requirements.txt` (not required to start; `mcp/blood_dicom_mcp.py` has a zero-dependency Python 3.10+ stdio fallback).
3. **Optional Blood toolchain:** Install [`anomalyco/blood`](https://github.com/anomalyco/blood) + LLVM `wasm-ld` to compile `src/parser.blood` & `src/windowing.blood` to `.wasm` (or native `pkg/ui`).
4. **Verify Antigravity loaded `.agents/`:** Check `blood-dicom-mcp` under MCP Servers, confirm both skills appear, and verify `.agents/hooks.json` uses `python3` (or `python` on Windows).
5. **Run Neon Orchestrator (High Effort):** Paste `prompts/MASTER_PROMPT_ANTIGRAVITY_NEON_HIGH.md`.
6. **Preview locally right now (even before Blood compile):**
   ```bash
   python3 -m http.server 8080 --directory starter/web
   # Open http://localhost:8080 in Chrome/Edge 113+ (WebGPU)
   ```
