# Antigravity Slash Commands & Follow-Up Prompts Cheatsheet (v2)

## Direct Skill Invocations
- `/blood-dicom-wasm-proto` — Work on `src/parser.blood`, `src/windowing.blood`, `std.sys.MemFs` tests, `wasm-ld` build, or WebGPU/2D Canvas interop.
- `/linkedin-demo-packager` — Polish the HUD, regenerate FFmpeg commands, or refine `docs/LINKEDIN_POST_FINAL.md`.

## Dynamic Workflow (`/run-workflow`) Prompt
```text
/run-workflow Follow loop/run_workflow_blueprint.py: run Phase 1 sequentially, fan out @blood-core, @web-dual-viewer, and @optional-native-and-linkedin in parallel for Phase 2, then run Phase 3 independent audit and `python3 loop/neon_orchestrator_loop.py --verify --strict`.
```

## Path B — Build Native Desktop GPU App (`pkg/ui` + `ui.kit` Sliders)
```text
Read .agents/skills/blood-dicom-wasm-proto/references/blood_native_ui_and_ffi.md and starter/native/ui_viewer.blood.template. Build a native macOS/Linux GPU viewer in native/main.blood sharing src/parser.blood and src/windowing.blood, with ui.kit sliders for Slice Z, Window Center, and Window Width so I can record a split-screen native-vs-browser LinkedIn video.
```

## Optional Shortcut — Capability-Gated Local FFI Codec (`OpenJPEG` / `libjpeg-turbo`)
```text
Read starter/ffi_codec/package.blood.template and starter/ffi_codec/codec_ffi.blood.template. Create a local Blood FFI package with allow_ffi: true isolating std.Unsafe to decode JPEG 2000 / JPEG Baseline DICOMs via OpenJPEG or libjpeg-turbo and hand raw pixels back to src/windowing.blood (keep src/parser.blood and src/windowing.blood 100% std.Unsafe-free).
```
