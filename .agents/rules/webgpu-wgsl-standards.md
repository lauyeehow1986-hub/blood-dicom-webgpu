---
trigger: glob
globs: "*.wgsl, **/*.wgsl, starter/web/*, web/*"
description: "WebGPU 3D texture raymarching, WGSL uniformity, zero-copy Wasm buffer upload, and 2D Canvas RGBA slice drawer standards."
---

# WebGPU 3D + HTML5 2D Canvas Viewer Rules (v2)

1. **WGSL uniformity inside raymarching loops:** Never call `textureSample()` inside a variable-iteration raymarch loop. Always use `textureSampleLevel(volumeTex, volumeSamp, uvw, 0.0)`.
2. **Zero-copy Wasm memory hand-off (3D & 2D):**
   - For **WebGPU 3D textures**, construct `new Uint8Array(memory.buffer, volPtr, byteLen)` and pass straight to `device.queue.writeTexture()`.
   - For the **2D Axial `<canvas>` slice drawer**, construct `new Uint8ClampedArray(memory.buffer, rgbaPtr, w * h * 4)` (or a slice view if backed by `SharedArrayBuffer` / non-shared buffer per browser rules) into `new ImageData(...)` and call `ctx2d.putImageData(imageData, 0, 0)`. Always refresh views after any Wasm call that can grow memory.
3. **Clinical Hounsfield Unit presets + live WL/WW sliders:** Support one-click 3D presets (**Bone**, **Soft Tissue**, **Lung**, **Angio**) plus interactive 2D axial **Slice Z**, **Window Center (WL)**, and **Window Width (WW)** sliders.
4. **Front-to-back pre-multiplied alpha + early ray termination:** Exit loop when `accumA > 0.98` for locked 60 FPS on laptop GPUs.
5. **HUD & Disclaimer:** Display `FPS`, `Parse ms`, `2D WL/WW µs`, `Wasm gzip KB`, `Volume dims`, and a visible non-diagnostic prototype badge.
