# Copy-Paste Master Prompt — Antigravity IDE (Orchestrator: Neon, High Effort) — v2

Copy everything between the horizontal rules below and paste directly into Google Antigravity IDE with **Orchestrator (Neon) — High Effort** selected.

---

Act as a principal systems, WebAssembly, and WebGPU graphics engineer running in **Antigravity Neon Orchestrator (High Effort)**.

We are building a **LinkedIn-ready, zero-server 3D + 2D CT DICOM prototype** powered by a freestanding pure-Blood binary core (`anomalyco/blood`, `.blood` source files) compiled to WebAssembly (`wasm-ld`), paired with a **single-pass WebGPU WGSL 3D CT raymarcher** AND a synchronized **2D Axial HTML5 `<canvas>` Window/Level drawer**, with an optional **Path B native desktop `pkg/ui` + `ui.kit`** slider target.

### Pre-Loaded Workspace Assets
1. Read `AGENTS.md` and activate `/blood-dicom-wasm-proto` and `/linkedin-demo-packager`.
2. Use MCP server `blood-dicom-mcp` (`.agents/mcp_config.json`) for synthetic DICOM phantom generation, DICOM inspection, Python WL/WW RGBA baseline benchmarking, toolchain verification, Wasm gzip benchmarking, WGSL/2D validation, and FFmpeg video export commands.
3. Respect `.agents/hooks.json` (`PreToolUse` safety/no-PHI gate, `PostToolUse` `.blood`/JSON/WGSL/`_headers`/HTML validator, and bounded `Stop` convergence loop).

### Execution Plan

**Phase 1 — Arm Convergence Loop, Sync Blood Syntax & Generate Baseline**
1. Run `python3 loop/neon_orchestrator_loop.py --init`.
2. Call MCP `check_blood_toolchain`.
   - If `blood` is installed, run `blood --version` and read `skills/blood/SKILL.md` from the Blood repository (`https://github.com/anomalyco/blood`) before writing `.blood` code.
   - If `blood` is NOT installed yet, note the exact install step, still build the full working synthetic DICOM + WebGPU 3D + 2D Axial Canvas viewer immediately, and author clean `src/parser.blood` + `src/windowing.blood` files ready to compile.
3. Call MCP `generate_synthetic_dicom_phantom` (`output_dir="data/synthetic_thorax_ct"`, `size_xy=64`, `num_slices=48`, `also_export_packed_raw=true`), verify slice 0 with `inspect_dicom_headers`, and run `benchmark_windowing_rgba` (`rows=512`, `cols=512`) for our baseline comparison.

**Phase 2 — Build Core Components (Parallelize with `/run-workflow` or subagents)**
1. **Pure-Blood Freestanding Core (`src/parser.blood` + `src/windowing.blood`):**
   - Implement `src/parser.blood` from `starter/blood/parser.blood.template`: 128-byte preamble, `"DICM"` magic, Explicit VR Little Endian (`1.2.840.10008.1.2.1`) tag walker extracting `Rows (0028,0010)`, `Columns (0028,0011)`, `BitsAllocated (0028,0100)`, `WindowCenter (0028,1050)`, `WindowWidth (0028,1051)`, `RescaleIntercept (0028,1052)`, `RescaleSlope (0028,1053)`, and `PixelData (7FE0,0010)`.
   - Implement `src/windowing.blood` from `starter/blood/windowing.blood.template`:
     a) Linear WL/WW Hounsfield Unit -> **8-bit grayscale RGBA `[u8]`** (for 2D `<canvas>` `putImageData` and native `pkg/ui`), AND
     b) Full-range HU -> normalized `u8` (`r8unorm`) for the 3D WebGPU volume texture.
   - Add Blood **refinement types** (`where`), deterministic unit tests using `provide { std.sys.MemFs }`, and a **property-based shrinking fuzz test** on malformed DICOM bytes. Keep `src/parser.blood` and `src/windowing.blood` 100% free of `std.Unsafe`.
   - Compile to `.wasm` via `wasm-ld` (see `docs/targets.md` in `anomalyco/blood`), optionally run `wasm-opt -Oz`, and log real sizes + timings with MCP `measure_wasm_and_benchmark`.
2. **Dual 3D WebGPU + 2D Axial Canvas Frontend (`web/`):**
   - Promote and upgrade `starter/web/` into `web/`.
   - Wire `WebAssembly.instantiateStreaming()` with zero-copy views (`Uint8Array` into `GPUQueue.writeTexture()` for 3D WebGPU + `Uint8ClampedArray` / `ImageData` into `ctx2d.putImageData()` for the synchronized 2D Axial Slice + WL/WW sliders), keeping the instant local fallback working even before `.wasm` is built.
   - Validate via MCP `validate_wgsl_and_web_bundle(web_dir="web")`.
3. **LinkedIn Launch Pack (`docs/LINKEDIN_POST_FINAL.md`):**
   - Populate `docs/LINKEDIN_POST_FINAL.md` with ONLY real numbers from `loop/metrics_ledger.json`, include explicit non-diagnostic/pre-alpha disclaimers, and generate `16:9` + `4:5` FFmpeg commands via MCP `export_linkedin_video_command`.

**Phase 3 — Gate Convergence & Final Handoff**
1. Run `python3 loop/neon_orchestrator_loop.py --verify --strict` until all 5 gates pass.
2. Output a concise launch report with local preview command (`python3 -m http.server 8080 --directory web`), measured benchmarks, and Cloudflare Pages deployment steps.

---
