# Blood-to-WebAssembly Zero-Copy Interop (WebGPU 3D + HTML5 2D Canvas)

## Compilation Notes (`wasm-ld`)
- Check `docs/targets.md` in `anomalyco/blood` and `blood build --help` for the exact `--target` flag of your installed pre-alpha compiler.
- `wasm-ld` strips unused symbols via default `--gc-sections`; for library-style modules without `_start`, use `--no-entry` and export your ABI symbols (`alloc`, `free`, `parse_dicom_slice`, `map_window_rgba`, `pack_volume_u8`).

## Zero-Copy WebGPU 3D Texture Upload + 2D Canvas `putImageData`
```js
const { instance } = await WebAssembly.instantiateStreaming(
  fetch('./blood_dicom.wasm'),
  importObject
);
const { memory, alloc, free, parse_and_pack_u8, map_window_rgba } = instance.exports;

// Path A1: Zero-copy upload straight into WebGPU 3D GPUTexture
const u8Ptr = parse_and_pack_u8(inPtr, inLen);
const volView = new Uint8Array(memory.buffer, u8Ptr, width * height);
device.queue.writeTexture(
  { texture: volumeTexture, origin: { x: 0, y: 0, z: sliceIdx } },
  volView,
  { bytesPerRow: width, rowsPerImage: height },
  { width, height, depthOrArrayLayers: 1 }
);

// Path A2: 2D Axial Slice RGBA windowing onto HTML5 <canvas>
const rgbaPtr = map_window_rgba(huPtr, width * height, windowCenter, windowWidth);
// Note: If Wasm memory is non-shared ArrayBuffer, ImageData can wrap Uint8ClampedArray directly;
// if SharedArrayBuffer (Wasm Threads) is enabled, copy into a non-shared Uint8ClampedArray first.
const rgbaView = new Uint8ClampedArray(memory.buffer, rgbaPtr, width * height * 4);
const imgData = new ImageData(rgbaView, width, height);
ctx2d.putImageData(imgData, 0, 0);
```
