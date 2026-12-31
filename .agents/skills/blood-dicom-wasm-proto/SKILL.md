---
name: blood-dicom-wasm-proto
description: Build, compile, verify, and benchmark a zero-server 3D WebGPU + 2D Canvas + optional Native pkg/ui CT DICOM prototype using anomalyco/blood (pure-Blood parser.blood + windowing.blood, MemFs tests, wasm-ld zero-copy Wasm, and optional local FFI codec wrapper). Use whenever implementing the Blood DICOM core, compiling to Wasm, wiring WebGPU 3D + 2D RGBA Canvas views, scaffolding native pkg/ui, or benchmarking.
---

# Blood DICOM Prototype Engineering Skill (v2)

## Workflow Steps

1. **Inspect Toolchain & Live Blood Skill**
   - Call MCP `check_blood_toolchain`.
   - If `blood` is installed, run `blood --version` and read `skills/blood/SKILL.md` from the Blood repository so all `.blood` syntax, imports, and `--target` flags match the installed pre-alpha release.
   - If `blood` is not installed yet, still build and verify the complete synthetic DICOM dataset + 3D WebGPU & 2D Axial Canvas web viewer immediately, and emit clean `src/parser.blood` + `src/windowing.blood` files ready to compile.

2. **Generate Uncompressed DICOM CT Phantom & Baseline Benchmark (MCP)**
   - Call MCP `generate_synthetic_dicom_phantom` (`output_dir="data/synthetic_thorax_ct"`, `size_xy=64`, `num_slices=48`, `also_export_packed_raw=true`).
   - Verify slice 0 with MCP `inspect_dicom_headers`.
   - Call MCP `benchmark_windowing_rgba` (`rows=512`, `cols=512`) to capture a reproducible baseline latency for linear WL/WW 16-bit -> 8-bit RGBA mapping to compare against Blood.

3. **Implement Pure-Blood Core (`src/parser.blood` + `src/windowing.blood`)**
   - Read [references/dicom_part10_tags.md](references/dicom_part10_tags.md).
   - Implement `src/parser.blood` (128B preamble, `"DICM"`, Explicit VR LE tag walker, refinement types, `needs { std.sys.Fs }` with `provide { std.sys.MemFs }` tests, and property-based shrinking fuzz test).
   - Implement `src/windowing.blood` (linear Window Center/Width -> 8-bit RGBA `[u8]` for 2D `<canvas>`/`pkg/ui` AND normalized `u8` HU packing for 3D WebGPU `r8unorm` texture).
   - Run `blood check` and `blood test`.

4. **Compile to WebAssembly (`wasm-ld`) & Record Metrics**
   - Read [references/blood_wasm_interop.md](references/blood_wasm_interop.md).
   - Compile to `.wasm` via `wasm-ld` (see `docs/targets.md` in `anomalyco/blood`), optionally optimize with `wasm-opt -Oz`, and record real sizes + timings with MCP `measure_wasm_and_benchmark`.

5. **Promote & Wire Dual 3D WebGPU + 2D Axial Canvas Frontend (`web/`)**
   - Read [references/webgpu_raymarching_wgsl.md](references/webgpu_raymarching_wgsl.md).
   - Promote `starter/web/` into `web/`, wiring zero-copy Wasm memory views for both `GPUQueue.writeTexture()` (3D volume) and `ctx2d.putImageData()` (2D axial slice with live WL/WW/Slice sliders).
   - Validate via MCP `validate_wgsl_and_web_bundle(web_dir="web")`.

6. **Optional Path B Native Desktop (`pkg/ui`) & Local FFI Codec**
   - Read [references/blood_native_ui_and_ffi.md](references/blood_native_ui_and_ffi.md) if building a native macOS/Linux GPU split-screen demo (`starter/native/ui_viewer.blood.template`) or wrapping `OpenJPEG`/`libjpeg-turbo` inside a local `ffi` package (`starter/ffi_codec/`).

7. **Run Standalone Gate Verifier**
   - Run `python3 .agents/skills/blood-dicom-wasm-proto/scripts/verify_bundle.py --help` first, then run with `--strict`.
