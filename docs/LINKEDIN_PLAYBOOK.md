# LinkedIn Demo Playbook (v2) — 3D WebGPU + 2D Axial WL/WW + Pure Blood

## 35-Second Shot List
- **0:00–0:04 (Hook):** Start mid-rotation on the 3D CT thorax in **Bone** mode with the live 2D axial `<canvas>` slice inset in the corner and crisp HUD (`60 FPS | Wasm: XX KB gzip | 2D WL/WW: XXX µs`).
- **0:04–0:11 (3D Transfer Functions):** Toggle **Bone → Lung → Angio → Soft Tissue**.
- **0:11–0:18 (2D Axial WL/WW Scrub):** Scrub the **Slice Z**, **Window Center**, and **Window Width** sliders on the 2D axial canvas to show instantaneous RGBA windowing.
- **0:18–0:27 (Blood Code Proof):** Show `parser.blood` + `windowing.blood` refinement types (`where`) and `std.sys.MemFs` + property-based shrinking tests passing `blood test`.
- **0:27–0:35 (Outro CTA):** Return to rotating 3D scan (or optional split-screen native `pkg/ui` + Chrome WebGPU) with live Cloudflare Pages demo link & MIT repo overlay.

## Copy-Paste LinkedIn Post Template
```text
I spent a weekend stress-testing Anomaly's new pre-alpha systems language (Blood) on a real medical-imaging workload:

Zero-server 3D + 2D CT DICOM rendering in Chrome — powered by a freestanding pure-Blood core (parser.blood + windowing.blood) compiled to WebAssembly + a single-pass WebGPU WGSL raymarcher.

Architecture highlights:
• Pure-Blood core (zero GC, zero std.Unsafe): Explicit VR Little Endian Part 10 parser + linear Hounsfield Unit Window/Level -> 8-bit RGBA mapper
• Dual display from one Wasm core: zero-copy Uint8Array straight into WebGPU 3D textures (GPUQueue.writeTexture) + live 2D axial slice scrubber via HTML5 Canvas ImageData/putImageData
• Built-in verification: Blood refinement types (`where`), in-memory std.sys.MemFs unit tests, and property-based shrinking fuzz tests on malformed headers

Measured numbers on my laptop:
• Wasm core size: [XX.X] KB gzipped
• 2D WL/WW -> RGBA slice remap: [XXX] µs (vs [X.X] ms Python baseline)
• 3D CT volume raymarching: locked [60] FPS in Chrome WebGPU (0 bytes uploaded)

Honest engineering caveat:
Non-diagnostic R&D prototype only, scoped to uncompressed Explicit VR Little Endian DICOM (1.2.840.10008.1.2.1) on synthetic/public CC-BY scans. Blood is early pre-alpha (unaudited crypto/TLS, pre-1.0) — not for clinical use or real patient PHI.

Live WebGPU demo + MIT repo in the comments 👇

#WebGPU #WebAssembly #DICOM #MedicalImaging #SystemsProgramming #BloodLang
```
