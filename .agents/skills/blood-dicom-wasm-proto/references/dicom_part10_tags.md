# DICOM Part 10 (Explicit VR Little Endian) & Linear Windowing Reference

## Binary Framing (PS3.10 Section 7.1)
- Bytes `0..127`: 128-byte Preamble (ignored).
- Bytes `128..131`: ASCII `"DICM"` (`0x44 0x49 0x43 0x4D`).
- Byte `132+`: Group `0x0002` File Meta Information (always Explicit VR Little Endian `1.2.840.10008.1.2.1`).
- Element framing: `group: u16`, `element: u16`, `vr: [u8; 2]`.
  - Long VRs (`OB`, `OD`, `OF`, `OL`, `OV`, `OW`, `SQ`, `SV`, `UC`, `UN`, `UR`, `UT`, `UV`): 2 reserved zero bytes + `length: u32`.
  - Short VRs (all others): `length: u16`.
  - Undefined length (`0xFFFFFFFF`): encapsulated/compressed or delimited sequence — reject cleanly in the uncompressed pure-Blood parser.

## Core Tags
| Tag | Keyword | VR | Purpose |
|---|---|---|---|
| `(0002,0010)` | `TransferSyntaxUID` | `UI` | Verify `"1.2.840.10008.1.2.1"` |
| `(0018,0050)` | `SliceThickness` | `DS` | Z-axis spacing (mm) |
| `(0020,0032)` | `ImagePositionPatient` | `DS` | `(x, y, z)` origin for slice sorting |
| `(0028,0002)` | `SamplesPerPixel` | `US` | `1` for grayscale CT |
| `(0028,0004)` | `PhotometricInterpretation` | `CS` | `"MONOCHROME2"` (low=dark, high=bright) |
| `(0028,0010)` | `Rows` | `US` | Slice height |
| `(0028,0011)` | `Columns` | `US` | Slice width |
| `(0028,0030)` | `PixelSpacing` | `DS` | `"row_mm\col_mm"` |
| `(0028,0100)` | `BitsAllocated` | `US` | `16` or `8` |
| `(0028,0103)` | `PixelRepresentation` | `US` | `0` = unsigned `u16`, `1` = signed `i16` |
| `(0028,1050)` | `WindowCenter` | `DS` | Default Window Level (`WC`) in HU |
| `(0028,1051)` | `WindowWidth` | `DS` | Default Window Width (`WW > 0`) in HU |
| `(0028,1052)` | `RescaleIntercept` | `DS` | `b` in `HU = raw * m + b` (typically `-1024`) |
| `(0028,1053)` | `RescaleSlope` | `DS` | `m` in `HU = raw * m + b` (typically `1.0`) |
| `(7FE0,0010)` | `PixelData` | `OW`/`OB` | Uncompressed pixel payload |

## Dual Pixel Mapping Formulas (`windowing.blood`)
1. **Linear Window/Level → 8-bit Grayscale RGBA `[u8]` (for 2D `<canvas>` & native `pkg/ui`):**
   - `hu = raw * rescale_slope + rescale_intercept`
   - `low  = wc - 0.5 - (ww - 1.0) / 2.0`
   - `high = wc - 0.5 + (ww - 1.0) / 2.0`
   - If `hu <= low`: `g = 0`; else if `hu > high`: `g = 255`; else `g = round(((hu - (wc - 0.5)) / (ww - 1.0) + 0.5) * 255.0)`
   - Write `[g, g, g, 255]` into output RGBA slice buffer (`rows * cols * 4` bytes).
2. **Full-Range HU → Normalized `u8` (`r8unorm` for 3D WebGPU volume texture):**
   - `norm_u8 = clamp(round((hu + 1024.0) / 4095.0 * 255.0), 0, 255)`
   - Inside WGSL: `let hu = sample * 4095.0 - 1024.0;`
