# 3-Way Comparative Benchmark, Live CUA Stress Test, SWOT & Manual Testing Guide

> **Non-Diagnostic Scope Notice:** All benchmarks and live UI stress tests were executed on this machine (**Intel i7-13650HX, 20 cores, 23.7 GB RAM, Windows 11 x64**) using **synthetic or public de-identified / QA open-source DICOM fixtures only (zero patient PHI)**. `anomalyco/blood` (`0.0.28`) is an early pre-alpha prototype; do not use for clinical diagnosis.

---

## 1. Real Measured 3-Way Benchmark

Data sources: [benchmark_dicomtk.json](file:///c:/Users/lauye/Downloads/blood/loop/benchmark_dicomtk.json), [benchmark_dicomtk_detail.json](file:///c:/Users/lauye/Downloads/blood/loop/benchmark_dicomtk_detail.json), [benchmark_blood_series.json](file:///c:/Users/lauye/Downloads/blood/loop/benchmark_blood_series.json), [live_chrome_stress.json](file:///c:/Users/lauye/Downloads/blood/loop/live_chrome_stress.json), and [metrics_ledger.json](file:///c:/Users/lauye/Downloads/blood/loop/metrics_ledger.json).

| Metric | Blood-Wasm `0.0.28` + WebGPU | `dicomtk` `0.6.0` (R / DCMTK C++) | `MicroDicom` `2022.1` x64 | Pure Python Baseline |
|---|---|---|---|---|
| **Install / Wire Footprint** | **`6.50 KB` gzip-9** (`15,001 B` raw `.wasm`) | **`25.36 MB`** R package (`149` exports) | **`16.93 MB`** desktop exe bundle | Runtime + `pydicom`/`numpy` |
| **Deployment Model** | Zero-install static web (`0 B` uploaded) | Local R `4.5.2` + compiled C++ DCMTK | Portable/installed Windows GUI | Local Python CLI |
| **Synthetic `48×64×64` parse+pack** | **`0.36 ms`** (`0.280 ms` in-mem; `1,044 MB/s`) | **`220 ms`** (`read_dicom_volume` warm med) | GUI interactive | — |
| **Unseen Philips `S2020` (`31×512×512` + `DIRFILE`)** | **`41.86 ms`** (`370.3 MB/s`, `DIRFILE` skipped)* | **`560 ms` warm / `720 ms` cold** | Instant GUI tree (`DIRFILE` shown first) | — |
| **Unseen Philips `S3010` (`16.5°` tilt, `31×512×512`)** | **`42.04 ms`** (`368.7 MB/s`; tilt badge in UI) | **`500 ms`** (explicit `16.5°` tilt warning!) | GUI tree | — |
| **Single `512×512` CT (`CT1_UNC`)** | **`0.38 ms`** | **`4.62 ms`** (`read_dicom_pixels`) | GUI instant | — |
| **`512×512` WL/WW → Windowed / RGBA** | **`445.0 µs` (`0.445 ms`)** (`2,247 FPS`) | **`2,374.8 µs` (`2.375 ms`)** (`dicom_window`) | Real-time GPU/GDI | **`233.197 ms`** |
| **Observed Process RAM (Philips `S2020` / J2K)** | **`2.31 MB` Wasm** (`974.7 MB` Chrome total WS) | **`238.55 MB`** R process WS | **`68.12 MB`** (`S2020`) / **`40.13 MB`** (`J2K`) | — |
| **3D GPU Volume Rendering** | **Yes** (`r16float` WGSL + `8×8×8` ESS + 3-Plane MPR) | `rgl` / `render_volume` (batch/desktop) | 2D slice + cine (no 3D VR in 2022.1 free) | No |
| **Uncompressed EVRLE & IVRLE** | **Yes** (`16/16` seen, `93/93` Philips CT, `0` diffs) | **Yes** | **Yes** | Yes |
| **Multi-frame (`NumberOfFrames > 1`)** | **Yes** (`2f`, `10f`, `16f` via `wasm_parse_frame_pack`) | **Yes** (`[64,64,10]`, `[256,256,16]`, `read_dicom_ect`) | **Yes** | Yes |
| **RGB (`SamplesPerPixel = 3`)** | Cleanly rejects (`-10 UnsupportedPhotometric`) | **Yes** (`[100,100,3]`) | **Yes** | Yes |
| **JPEG 2000 Lossless (`693_J2KR.dcm`)** | Cleanly rejects (`-3 UnsupportedTransferSyntax`) | Fails natively (`dicom_decompress` unsupported syntax) | **Yes** (`CQ500-CT-310` rendered at `40.1 MB`!) | Needs plugin |
| **Clinical Toolkit (PACS, FHIR, OMOP, De-id, AI)** | No (viewer core only) | **Yes** (`149` functions: C-ECHO/FIND/STORE, DICOMweb, FHIR, OMOP MI-CDM, MONAI/nnU-Net, RT/SEG/SR/WSI) | Basic C-ECHO/SEND/query | Ecosystem libs |

> **\*New Real Performance Gap Found During This Benchmark:** `Blood-Wasm` packed synthetic full-16-bit CT at **`1,396.1 MB/s`**, yet ran at **`370.3 MB/s`** on real Philips `S2020` CT (`41.86 ms`). Root cause: Philips `S2020` uses **`BitsStored = 12, HighBit = 11`**, which bypassed `pack_hu_to_r8unorm_16_fast` (`bits_stored == 16`) into the scalar masked loop! Adding a SIMD128-friendly `BitsStored = 12` fast path would cut real clinical CT load time **~3–4×**.

---

## 2. Live CUA & Real-Browser Stress-Test Matrix

Executed via **`cua-driver` (`0.73.1`)** on **MicroDicom 2022.1** (`mDicom.exe`) + isolated **Google Chrome** WebGPU recording (`video/cua_captures/blood_live/recording.mp4`, `1920×1080` `30 fps` H.264), plus automated 6-step Chrome CDP verification ([live_chrome_stress.json](file:///c:/Users/lauye/Downloads/blood/loop/live_chrome_stress.json)).

| Workload (Strictly Unseen) | Blood-Wasm Chrome Viewer (`http://127.0.0.1:8080`) | MicroDicom 2022.1 (`mDicom.exe`) |
|---|---|---|
| **Synthetic Thorax CT (`64×64×48`)** | **`25–26 FPS`** (interactive window), `r16f+ESS+2D`, `6.50 KB gzip (live)`, `48` slices via Worker+Wasm | N/A (default baseline) |
| **Philips `S2020` (`31×512×512` + `DIRFILE.dcm`)** | Auto-skipped `DIRFILE.dcm`, rendered **3D skull/couch + 3-plane MPR**, flagged `non-uniform Z · 1 skipped`, `1,215.5 ms` total JS+Worker+f16+ESS | **`68.12 MB` RAM**, opened **`DIRFILE.dcm` black `0×0` frame first!** Required clicking `HEAD` → `I1000.dcm` to see crisp CT (`WL: 40 WW: 80`, HU probe `-951`) |
| **Philips `S3010` (`16.5°` tilt, `31×512×512`)** | Rendered **3D skull + orbits + 3-plane MPR** with **`16.5° tilt · non-uniform Z · 1 skipped`** badge (`1,320.8 ms` total) | — (tested `S2020` + `J2K`) |
| **16-frame Cardiac MR (`multiframe-test1.dcm`)** | Expanded to **`256×256×16`**, auto-windowed **`WC 86 / WW 172`**, crisp heart chambers in MPR (`159.5 ms`) | — |
| **CR `MONOCHROME1` Chest X-ray (`gdcm-CR-MONO1-10-chest.dcm`)** | **`440×440×1`**, correctly inverted polarity (`WC 550 / WW 1024`, `27.8 ms`) | — |
| **RGB Ultrasound (`SC_rgb.dcm`)** | Cleanly rejected: `Load error: Unsupported photometric / SamplesPerPixel: 3` (zero crash, kept prior image!) | Supported in desktop viewer |
| **JPEG 2000 Lossless CT (`693_J2KR.dcm`)** | Cleanly rejected: `-3 UnsupportedTransferSyntax` | **Rendered cleanly** (`CQ500-CT-310`, `40.13 MB` RAM!) |

*Honest Browser-Side Observation:* In backgrounded/automated Chrome CDP capture, software/throttled WebGPU dropped to `1–4 FPS` on `512×512×31` volumes (`~974.7 MB` total Chrome multi-process WS RAM), whereas the foreground `64×64×48` interactive window ran at **`25–32 FPS`**. Note also `Blood-Wasm` ran `512×512` `MONOCHROME1` / masked-bit 2D windowing in JS fallback (`15.6–32.2 ms`), exposing another clear P1 optimization target!

---

## 3. 3-Way SWOT Analysis & Gap Identification

### Strengths & Weaknesses Across Tools

| Tool | Key Strengths | Key Weaknesses / Gaps |
|---|---|---|
| **Blood-Wasm `0.0.28` + WebGPU** | • **`6.50 KB` gzip** zero-install static web core (`0 B` PHI uploaded)<br>• **Fastest raw core:** **~611×** faster `48×64×64`, **~13×** faster Philips `31×512×512`, **~5.3×** faster `512×512` windowing vs `dicomtk`<br>• Built-in **3D WebGPU `r16float` + `8×8×8` ESS + 3-Plane MPR** & auto-skips `DIRFILE.dcm` + flags `16.5°` tilt & non-uniform Z<br>• Safety-verified: `17/17` tests, `141K` fuzz, `0` traps, `0` lint warnings | • **No compressed codecs** (JPEG 2000, JPEG-LS, RLE, HTJ2K)<br>• **No RGB / PALETTE COLOR** rendering<br>• **`BitsStored=12` misses SIMD128 fast path** (`370` vs `1,396 MB/s`)<br>• **2D `MONOCHROME1` / masked-bit** falls back to JS (`15–32 ms` vs `0.44 ms` Wasm!)<br>• **High browser host RAM** (`~975 MB` Chrome multi-process WS vs `40–68 MB` MicroDicom)<br>• **No gantry-tilt shear matrix** in WGSL yet (warns only) & no measurement/ROI tools |
| **`dicomtk` `0.6.0` (R / DCMTK)** | • **149-export clinical/research Swiss army knife:** PACS, DICOMweb, FHIR, OMOP MI-CDM, de-id/defacing, MONAI/nnU-Net, RT/SEG/SR/DVH, WSI pyramids<br>• Rich **geometry diagnostics** (warns on `16.5°` tilt & irregular spacing)<br>• Supports **RGB**, **multi-frame**, and **Enhanced CT `SQ`** | • **`25.36 MB`** R install + **`238.55 MB`** RAM<br>• **13× slower** series load (`560 ms` vs `41.86 ms`) & **5.3× slower** `512×512` windowing<br>• Bundled DCMTK lacks **JPEG 2000 (`1.2.840.10008.1.2.4.90`)** native decompression |
| **`MicroDicom` `2022.1` x64** | • **Native JPEG 2000** (`693_J2KR.dcm` at `40.13 MB` RAM!) & full DICOM codec coverage<br>• **Ultra-low desktop RAM** (`40–68 MB`!)<br>• Mature **clinical UX:** DICOM tag tree, HU pixel probe, measurements, annotations, export | • **`16.93 MB`** Windows-only binary (no browser/zero-server web share)<br>• **No 3D WebGPU volume raymarching** in free 2022.1 build<br>• **UX quirk:** opened black **`DIRFILE.dcm`** first on folder drop instead of auto-selecting CT series |

### Prioritized Next-Wave Engineering Gaps (Wave 4)
1. **P0 — SIMD128 fast path for `BitsStored = 12` (unsigned/signed) & `MONOCHROME1` 2D Wasm:** Closes the `370` vs `1,396 MB/s` Philips CT gap AND cuts 2D `S3010`/`CR-MONO1` windowing from `15–32 ms` down to **`<0.5 ms`**!
2. **P1 — Optional Web Worker J2K / JPEG-LS / RLE decoder plugin (`OpenJPEG` / `CharLS`):** Matches MicroDicom's codec coverage while keeping the pure-Blood core **`6.50 KB` gzip**.
3. **P1 — Inverse gantry-tilt shear matrix in `raymarch.wgsl`:** Correctly un-skews Philips `16.5°` tilted volumes (`S3010`) instead of only showing a warning badge.
4. **P2 — RGB (`SamplesPerPixel = 3`) & `PALETTE COLOR` canvas support + HU crosshair probe & ruler tool:** Closes the remaining everyday UX gap versus MicroDicom & `dicomtk`.

---

## 4. Manual Testing Guide — Exact Unseen Image & Series Locations

Drag-and-drop **any folder's `.dcm` files** (or single `.dcm` file) directly onto `http://127.0.0.1:8080`, or open them in **MicroDicom** (`C:\Users\lauye\Downloads\microdicom-2022.1-x64\mDicom.exe`).

### Multi-Slice Series Folders (`data/unseen_ood/series/`)
| Series Folder | Contents | What to Verify Manually |
|---|---|---|
| [In_Philips_S21570_S2020](file:///c:/Users/lauye/Downloads/blood/data/unseen_ood/series/In_Philips_S21570_S2020) | `32` files (`31` real `512×512` Philips CT + `DIRFILE.dcm`) | Select all 32 files → drops cleanly into `512×512×31`, skips `DIRFILE.dcm`, shows `non-uniform Z · 1 skipped`, toggle `Bone` / `Soft Tissue`. |
| [In_Philips_S21570_S2030](file:///c:/Users/lauye/Downloads/blood/data/unseen_ood/series/In_Philips_S21570_S2030) | `32` files (`31` real `512×512` Philips CT + `DIRFILE.dcm`) | Companion Philips reconstruction (`512×512×31`). |
| [In_Philips_S21610_S3010](file:///c:/Users/lauye/Downloads/blood/data/unseen_ood/series/In_Philips_S21610_S3010) | `32` files (`31` tilted `512×512` CT + `DIRFILE.dcm`) | Shows **`16.5° tilt · non-uniform Z · 1 skipped`** badge & 3D skull + orbits! |
| [dwv_series_dwv](file:///c:/Users/lauye/Downloads/blood/data/unseen_ood/series/dwv_series_dwv) | `5` mixed valid/corrupt MR test files | Skips bad-prefix & missing-Rows files cleanly! |
| [dwv_series_gdcm](file:///c:/Users/lauye/Downloads/blood/data/unseen_ood/series/dwv_series_gdcm) | `4` mixed CR/US files | Auto-skips RGB/BE files and renders `CR MONO1`. |

### Single-File & Multi-Frame Test Cases (`data/unseen_ood/single/`)
| File | Modality / Spec | Expected Result (Blood-Wasm / MicroDicom) |
|---|---|---|
| [dwv_unseen_multiframe-test1.dcm](file:///c:/Users/lauye/Downloads/blood/data/unseen_ood/single/dwv_unseen_multiframe-test1.dcm) | `MR` `256×256` **`16` frames** | Expands into `256×256×16` + auto-WL/WW (`86/172`)! |
| [pydicom_unseen_eCT_Supplemental.dcm](file:///c:/Users/lauye/Downloads/blood/data/unseen_ood/single/pydicom_unseen_eCT_Supplemental.dcm) | Enhanced `CT` `512×512` **`2` frames** | Expands into `512×512×2`! |
| [pydicom_unseen_emri_small.dcm](file:///c:/Users/lauye/Downloads/blood/data/unseen_ood/single/pydicom_unseen_emri_small.dcm) | `MR` `64×64` **`10` frames** | Expands into `64×64×10`! |
| [dwv_unseen_gdcm-CR-MONO1-10-chest.dcm](file:///c:/Users/lauye/Downloads/blood/data/unseen_ood/single/dwv_unseen_gdcm-CR-MONO1-10-chest.dcm) | `CR` `440×440` `MONOCHROME1` (`10`-bit) | Inverted chest X-ray (`WC 550 / WW 1024`)! |
| [dicomParser_CT1_UNC.explicit_little_endian.dcm](file:///c:/Users/lauye/Downloads/blood/data/unseen_ood/single/dicomParser_CT1_UNC.explicit_little_endian.dcm) | `CT` `512×512` EVRLE | Exact `0`-diff clinical CT slice. |
| [dicomParser_CT1_UNC.implicit_little_endian.dcm](file:///c:/Users/lauye/Downloads/blood/data/unseen_ood/single/dicomParser_CT1_UNC.implicit_little_endian.dcm) | `CT` `512×512` IVRLE | Implicit VR LE clinical CT slice. |
| [pydicom_unseen_693_J2KR.dcm](file:///c:/Users/lauye/Downloads/blood/data/unseen_ood/single/pydicom_unseen_693_J2KR.dcm) | `CT` `512×512` **JPEG 2000 Lossless** | Blood-Wasm rejects `-3`; **MicroDicom renders `CQ500-CT-310`!** |
| [pydicom_unseen_SC_rgb.dcm](file:///c:/Users/lauye/Downloads/blood/data/unseen_ood/single/pydicom_unseen_SC_rgb.dcm) | `OT` `100×100` **`RGB` (`SPP=3`)** | Blood-Wasm rejects `-10 UnsupportedPhotometric` (no crash!). |

*Built-in synthetic phantom slices:* [data/synthetic_thorax_ct](file:///c:/Users/lauye/Downloads/blood/data/synthetic_thorax_ct) (`48` files, `64×64×48`).  
*Previously seen open-source corpus:* [data/opensource_stress](file:///c:/Users/lauye/Downloads/blood/data/opensource_stress) (`24` records).

---

## 5. Wave-4 Remediation Delta (Closed Loop — Native Blood vs. External Layers)

| Priority | Item Implemented | Where It Lives | Native Pure Blood? | Measured Result |
|---|---|---|---|---|
| **P0** | Generalized branchless SIMD128 `BitsStored 1..16` (signed & unsigned) `r8unorm` packing | [windowing.blood](file:///c:/Users/lauye/Downloads/blood/src/windowing.blood) | **Yes (Native Blood)** | Philips `S2020` `41.86 ms` → **`13.53 ms` (`1,145.7 MB/s`, `3.09×` faster)**; `S3010` → **`13.61 ms` (`1,138.8 MB/s`)**; **41× faster** than `dicomtk v0.6.0` (`560 ms`)! |
| **P0** | Packed `MONOCHROME1` + `BitsStored`/`HighBit` flags in `wasm_map_window_rgba_bits` + branchless 16-bit fast loop | [windowing.blood](file:///c:/Users/lauye/Downloads/blood/src/windowing.blood) | **Yes (Native Blood)** | `512×512` 12-bit `MONOCHROME1`: **`486.9 µs` p50** (vs `15–32 ms` JS fallback — **~32×–66× faster!**); `CR MONO1` pack `0.97` → **`0.29 ms`** |
| **P1** | WGSL inverse gantry-tilt shear correction (`essRange.w = tan(gantryTiltRad)`) | [raymarch.wgsl](file:///c:/Users/lauye/Downloads/blood/web/raymarch.wgsl) | **No — NOT native Blood** (WebGPU shader) | Un-skews `16.5°` tilted **3D volumes** (`S3010`) along supine tilt axis only (does not resample 2D Sag/Cor MPR; extreme corners can clip slightly at AABB boundary) |
| **P1** | External browser codec & color layer: RLE Lossless (`.2.5`), 8-bit JPEG Baseline (`.4.50/.51`), RGB & `PALETTE COLOR` | [codecs_ext.js](file:///c:/Users/lauye/Downloads/blood/web/codecs_ext.js) | **No — NOT native Blood** (JS / `createImageBitmap` / Canvas) | Single-file/external drop fallback — verified in Node: RLE `800×535`, RGB `100×100`, PALETTE `800×600` OK; **no** 12-bit/lossless JPEG or multi-slice Worker compressed series; J2K/JLS/HTJ2K return truthful external-Wasm error |
| **P2** | Axial **HU hover probe** & calibrated **`Ruler (mm)`** drag overlay | [index.html](file:///c:/Users/lauye/Downloads/blood/web/index.html), [main.js](file:///c:/Users/lauye/Downloads/blood/web/main.js) | **No — NOT native Blood** (Browser UI / Canvas) | **Axial plane only** — live `(x, y) HU: +XXX` + `XX.X mm` via `PixelSpacing` (falls back to `px` if absent; non-diagnostic) |

*Wave-4 Pure-Blood build:* `15,953 B` raw / **`6,952 B` (`6.79 KB`) gzip-9**, **`19/19` tests**, **`142,877` 5s fuzz cases (`0` fail)**, **`0` lint findings**, **`16/16` seen + `11/11` unseen + `93/93` Philips CT (`0` diffs, `0` traps)**, **`48×64×64` parse `0.327 ms`**, **`512×512` `MONO2` RGBA `483.6 µs`**.

*RAM & Ecosystem Comparison Note:* **MicroDicom 2022.1** wins native **JPEG 2000 / JPEG-LS / HTJ2K** and standalone desktop RAM (`40–68 MB` vs. **`2.31 MB` Blood Wasm heap** inside **`~969 MB` isolated Chrome multi-process WS** — `969.12 MB` in [live_chrome_stress.json](file:///c:/Users/lauye/Downloads/blood/loop/live_chrome_stress.json)). **Local R `dicomtk` v0.6.0 (wrapping C++ DCMTK)** shines as a 149-function clinical/research toolkit (PACS, DICOMweb, FHIR, OMOP MI-CDM, de-id/defacing, MONAI/nnU-Net, RT/SEG/SR/WSI, explicit tilt & spacing diagnostics; note `dicomtk` also failed native J2K `.4.90` in our local test).
