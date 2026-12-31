# Path B: Native Desktop `pkg/ui` & Local `ffi` Compressed Codec Reference

## Path B — Native GPU Viewer (`pkg/ui` + `ui.kit`)
- Blood includes a first-party GPU UI library (`pkg/ui`) backed by Metal on macOS (Xcode Command Line Tools 16.3+) and `wgpu-native v29` + Vulkan on Linux (Clang 19+, Wayland/XCB, FreeType, HarfBuzz, Fontconfig).
- Browser apps targeting `pkg/ui` use `ui.web` (distinct from Anomaly's separate `anomalyco/blood-web` SSR/islands web framework).
- Reuse the exact same `src/parser.blood` + `src/windowing.blood` functions and expose interactive `ui.kit` sliders for **Slice Z**, **Window Center**, and **Window Width** (`starter/native/ui_viewer.blood.template`).

## Optional Shortcut — Capability-Gated Local FFI for Compressed DICOMs
- Blood enforces strict memory safety: `std.Unsafe` is restricted to `std`, the compiler, and **local packages that declare `ffi`**. Downloaded third-party packages cannot invoke `std.Unsafe` even with `allow_ffi`.
- For compressed JPEG 2000 (`1.2.840.10008.1.2.4.90/91`) or JPEG Baseline/Lossless DICOMs on native targets:
  1. Create a local package (e.g., `local_ffi/dicom_codec/`) with explicit `ffi` permission (`starter/ffi_codec/`).
  2. Call C APIs such as **OpenJPEG** (`opj_create_decompress` / `opj_decode`) or **libjpeg-turbo** (`tjInitDecompress` / `tjDecompress2`) and hand back a clean, bounds-checked safe Blood pixel slice `[u8]` / `[u16]` to `windowing.blood`.
  3. Keep `src/parser.blood` and `src/windowing.blood` 100% `std.Unsafe`-free.
