# Workspace Rules — Blood-Wasm + WebGPU 3D & 2D DICOM Prototype (v2)

These rules are always active for every agent and workflow worker in this repository.

## Core Mission & Scope
- Build a **LinkedIn-ready, zero-server 3D + 2D CT DICOM prototype** powered by a freestanding pure-Blood binary core (`src/parser.blood` + `src/windowing.blood` in [`anomalyco/blood`](https://github.com/anomalyco/blood)) compiled to WebAssembly (`wasm-ld`), paired with:
  - **Path A (Primary Web Demo):** Single-pass **WebGPU WGSL 3D CT raymarcher** + synchronized **2D Axial HTML5 `<canvas>` drawer** (`ImageData` / `putImageData` with live Slice Z, Window Center, and Window Width sliders).
  - **Path B (Optional Native Split-Screen):** Native GPU desktop viewer via Blood's `pkg/ui` (`wgpu-native v29`) + `ui.kit` sliders sharing the exact same pure-Blood core.
- Scope Day-1 parsing strictly to **uncompressed Explicit VR Little Endian (`1.2.840.10008.1.2.1`)** DICOM Part 10 CT slices (synthetic phantom or public CC-BY datasets). For compressed JPEG 2000 / JPEG-LS files, prefer MCP `decompress_dicom_series` offline, or use the optional local `ffi` package pattern (`allow_ffi: true` + `std.Unsafe`) on native builds only.

## Pre-Alpha Truthfulness & Naming Rules
1. **Read `skills/blood/SKILL.md` from the installed Blood repo first:** `anomalyco/blood` is pre-alpha with no backward compatibility before 1.0. Inspect `blood --version` and `skills/blood/SKILL.md` before writing `.blood` code.
2. **Use `.blood` extensions (not `.bl`) and distinguish `ui.web` vs `blood-web`:** Blood source files end in `.blood`; freestanding WebAssembly compiles via `wasm-ld` (`docs/targets.md`); `ui.web` is the browser target for `pkg/ui`, while `blood-web` is a separate web framework.
3. **Never fabricate benchmark numbers:** Every metric in the HUD, README, or `docs/LINKEDIN_POST_FINAL.md` (`parse_ms`, `rgba_map_us`, `wasm_gzip_kb`, `fps`) must come from real runs logged in `loop/metrics_ledger.json`.
4. **Zero-copy Wasm memory hand-off:** JavaScript must construct O(1) TypedArray views directly over `instance.exports.memory.buffer` (`Uint8Array` for `GPUQueue.writeTexture()` and `Uint8ClampedArray` / `ImageData` for 2D `<canvas>` `putImageData`) and re-acquire views after any Wasm call that can grow linear memory.
5. **Mandatory Non-Diagnostic Disclaimer:** Keep a visible non-diagnostic / pre-alpha prototype disclaimer in `web/index.html`, `README.md`, and `docs/LINKEDIN_POST_FINAL.md`. Never process real patient PHI.
6. **Pass verification before finishing:** Run `python3 .agents/skills/blood-dicom-wasm-proto/scripts/verify_bundle.py --strict` before completion.
