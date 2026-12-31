# Architecture (v2) — Unified Pure-Blood Core + 3D WebGPU + 2D Canvas + Native `pkg/ui`

```text
                [.dcm CT Slices (Explicit VR LE 1.2.840.10008.1.2.1)]
                                         │
              (Optional compressed .dcm) ├──► Offline MCP pydicom decompress
                                         │    OR Native local ffi/ (std.Unsafe -> OpenJPEG/libjpeg)
                                         ▼
  ┌─────────────────────────────────────────────────────────────────────────┐
  │  Freestanding Pure-Blood Binary Core (Zero GC, Zero std.Unsafe)         │
  │  • src/parser.blood    : 128B preamble, "DICM", tags, HU slope/intercept│
  │                          refinement types (`where`), std.sys.MemFs tests│
  │  • src/windowing.blood : (a) Linear WL/WW -> 8-bit RGBA [u8]            │
  │                          (b) Full HU [-1024..3071] -> u8 3D volume      │
  └───────────────────────────┬─────────────────────────────┬───────────────┘
                              │                             │
             Path A: wasm-ld (.wasm)            Path B: Native binary (macOS/Linux)
                              │                             │
        ┌─────────────────────┴──────────────────┐          ▼
        │ O(1) Zero-Copy Views over Wasm Memory  │   Blood pkg/ui (wgpu-native v29)
        ▼                                        ▼   + ui.kit WL/WW/Slice Sliders
  WebGPU 3D Raymarcher                 2D Axial HTML5 <canvas>
  • 3D GPUTexture (r8unorm)            • ImageData + putImageData()
  • raymarch.wgsl (textureSampleLevel) • Live Slice Z, WL & WW sliders
  • Bone / Soft Tissue / Lung / Angio  • Microsecond RGBA map telemetry
```

## Notes on Blood Naming (Avoiding Common Pitfalls)
- Source files use **`.blood`** (`parser.blood`, `windowing.blood`), not `.bl`.
- **`ui.web`** is the browser target for Blood's GPU `pkg/ui` library, while **`anomalyco/blood-web`** is Anomaly's separate SSR/SSG/islands web framework. For raw WebGPU + `<canvas>` demos, compiling a freestanding Blood `.wasm` module with `wasm-ld` and calling it directly from vanilla JS gives minimal binary size and zero framework overhead.
