# Single-Pass WebGPU 3D CT Volume Raymarching Reference

- **3D Volume Texture:** `dimension: '3d'`, `format: 'r8unorm'`, trilinear clamping sampler.
- **Full-Screen Triangle:** Generates view rays in volume space `[-0.5, +0.5]^3` and computes exact Slab Ray-AABB intersection (`intersectBox`).
- **WGSL Uniformity Rule:** Always call `textureSampleLevel(volumeTex, volumeSamp, uvw, 0.0)` inside non-uniform raymarching loops.
- **Central-Difference Gradient Lighting + Pre-Multiplied Alpha:** Shade surfaces with a directional headlight + specular highlight and exit early once `accumA > 0.98`.
