---
trigger: glob
globs: "*.blood, **/*.blood, package.blood, workspace.blood"
description: "Blood language pre-alpha syntax verification (skills/blood/SKILL.md), parser/windowing split, MemFs tests, and local FFI boundaries."
---

# Blood Language & DICOM Core Rules (v2)

1. **Always check live Blood syntax first:** Read `skills/blood/SKILL.md` from your cloned/installed `anomalyco/blood` repository and run `blood --version` before editing `.blood` code. Always use `.blood` file extensions (never `.bl`).
2. **Keep core parser & windowing 100% pure safe Blood:**
   - `src/parser.blood` — Freestanding Explicit VR Little Endian (`1.2.840.10008.1.2.1`) Part 10 binary parser validating the 128-byte preamble, `"DICM"` magic bytes, Group `0002`, CT geometry/rescale/window tags, and `PixelData` `(7FE0,0010)`.
   - `src/windowing.blood` — Converts 12/16-bit CT voxels (`i16`/`u16` + `RescaleSlope`/`RescaleIntercept`) into BOTH:
     a) **8-bit RGBA grayscale `[u8]`** via linear Window Center `(0028,1050)` / Window Width `(0028,1051)` clamping for 2D `<canvas>` (`ImageData` / `putImageData`) and native `pkg/ui`, AND
     b) **Normalized `u8` (`[-1024, +3071] -> [0..255]`)** for WebGPU 3D `r8unorm` volume textures.
3. **Showcase Blood's verification & capability model:**
   - Use **refinement types** (`where`) for DICOM invariants (`Rows`/`Columns` in `16..2048`, `BitsAllocated` in `{8, 16}`, `WindowWidth > 0.0`).
   - Use **typed effects** (`needs { std.sys.Fs }` / `fails { ... }`) with deterministic unit tests using `provide { std.sys.MemFs }`.
   - Include a **property-based shrinking test** fuzzing malformed headers to guarantee zero panics.
4. **Strict FFI boundary for compressed DICOMs:** Never import `std.Unsafe` in `src/parser.blood` or `src/windowing.blood`. If wrapping `OpenJPEG` or `libjpeg-turbo` for JPEG 2000 / JPEG-LS on native targets, isolate it inside a dedicated local package declaring `ffi` / `allow_ffi: true` (see `starter/ffi_codec/`).
