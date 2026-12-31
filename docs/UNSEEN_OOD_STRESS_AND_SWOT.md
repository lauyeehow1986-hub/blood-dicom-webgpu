# Unseen Out-of-Distribution (OOD) DICOM Stress Test & Updated SWOT Report (Post-P2)

> **Non-Diagnostic Scope Notice:** This report stress-tests the shipped **P2 Blood-Wasm** engine (`web/blood_dicom.wasm`, `14,856 B` raw / `6.11 KB` gzip-9, `blood 0.0.28 --opt 3` + `wasm-opt -Oz`) and JS fallback (`web/main.js`) against a **100% strictly unseen** public open-source DICOM corpus (**zero overlap** with `data/opensource_stress/`, **zero patient PHI**). Neither `src/` nor `web/` was modified during this test.

---

## 1. Executive Verdict

- **Real Unseen Clinical CT Validation: `97 / 97` (`100%`) TRUE PASS, `0` pixel diffs, `0` traps!**
  - **93 / 93** real multi-slice Philips scanner CT slices across **3 complete series** (`In_Philips_S21570_S2020`: 31/31, `In_Philips_S21570_S2030`: 31/31, `In_Philips_S21610_S3010`: 31/31 — **`16.77M`+ real clinical voxels, `46.5 MB` pixel payload**) parsed in **`0.49 ms` total Wasm header parse time** with **`0` `r8unorm` diffs, `0` RGBA diffs, and `0` traps!** (Plus 3 non-image `DIRFILE.dcm` records cleanly rejected with `-7 MissingPixelData`.)
  - **4 / 4** unseen single-slice `512×512` clinical CT benchmarks (`693_UNCI.dcm`, `693_UNCR.dcm`, `CT1_UNC.explicit_little_endian.dcm`, `CT1_UNC.implicit_little_endian.dcm`) passed with **`0` `r8unorm` diffs and `0` RGBA diffs**, including `16/14/13` `BitsStored` masking and Implicit VR LE!
- **Cross-Modality / OOD Edge-Case Discovery: `0` traps, `22` clean rejects, AND `12` REAL Silent Mismatch / Accept Anomalies exposed!**
  - The single most impactful bug exposed in the entire OOD suite is a **1-line DICOM PS3.3 spec bug**:
    > **`rescale_intercept` defaults to `-1024.0` instead of `0.0` when tag `(0028,1052)` is omitted!**  
    > That single default shifted every MR, CR (`MONOCHROME1` chest X-ray), NM, US, and Enhanced Multi-Frame CT slice without `(0028,1052)` by **`-1024.0`**, causing `100%` of pixels to differ by up to **`235` gray levels** (`gdcm-CR-MONO1-10-chest.dcm`)!
  - Three more genuine OOD acceptance/geometry gaps surfaced:
    1. **No `SamplesPerPixel == 1` or `PhotometricInterpretation` guard** — silently accepts **`RGB`** (`SC_rgb.dcm`, `US1_UNCI.dcm`, `color-px.dcm`, `gdcm-US-RGB-8-esopecho.dcm`) and **`PALETTE COLOR`** (`OBXXXX1A.dcm`) and misinterprets them as grayscale!
    2. **No `NumberOfFrames (0028,0008)` support** — silently treats multi-frame DICOMs (`emri_small.dcm` 10f, `multiframe-test1.dcm` 16f, `eCT_Supplemental.dcm` 2f) as a single slice!
    3. **Real Philips gantry-tilted series (`In_Philips_S21610_S3010`: `GantryDetectorTilt = 16.5°`!) + non-uniform Z spacing (`dz_uniformity_ratio = 7.0×` in `S3010`, `88.0×` in `S2020`/`S2030`)** — our 3D WebGPU volume builder currently assumes orthogonal slices with uniform Z spacing and **no shear correction**!

---

## 2. Unseen Corpus Inventory & Zero-PHI Provenance

Machine-readable sources & raw outputs:
- [SOURCES_UNSEEN.json](file:///c:/Users/lauye/Downloads/blood/data/unseen_ood/SOURCES_UNSEEN.json) (fetcher: [fetch_unseen_dicoms.py](file:///c:/Users/lauye/Downloads/blood/scripts/fetch_unseen_dicoms.py))
- [unseen_stress_results.json](file:///c:/Users/lauye/Downloads/blood/loop/unseen_stress_results.json) (harness: [stress_test_unseen.mjs](file:///c:/Users/lauye/Downloads/blood/scripts/stress_test_unseen.mjs))

| Source Repository | License | Unseen Assets Tested |
|---|---|---|
| `ivmartel/dwv` (`tests/data`) | GPL-3.0 test fixtures (de-identified) | 14 unseen single files (`CR MONO1 10-bit`, `US RGB`, `MR multiframe`, `JPEG/RLE/J2K`) + 5 grouped directories |
| `pydicom/pydicom-data` | MIT (de-identified test fixtures) | 21 unseen single files (`693_UNCI/UNCR` CT, `eCT_Supplemental` 2-frame CT, `emri_small` 10-frame MR, `JPEG2000_UNC` NM, `OBXXXX1A` PALETTE COLOR, `US1_UNCI`, `SC_rgb`, `HTJ2K`/`JLSL`/`JLSN`/`RLE`) |
| `cornerstonejs/dicomParser` (`testImages`) | MIT (de-identified test fixtures) | 3 unseen `512×512` `CT1_UNC` files (Explicit LE, Implicit LE, Explicit BE) |
| `neurolabusc/dcm_qa_ct` | BSD-2-Clause QA phantom / de-identified CT | **3 complete real Philips multi-slice CT series** (`32` files each = `96` files; `93` real `512×512` CT slices + `3` `DIRFILE.dcm`) |

---

## 3. Part A — Unseen Single-Slice Validation Matrix (38 Files)

Summary counts: **`4` TRUE_PASS** · **`22` EXPECTED_CLEAN_REJECT** · **`12` SILENT_MISMATCH_OR_ACCEPT_ANOMALY** · **`0` UNEXPECTED_REJECT** · **`0` Wasm TRAPS**.

### 3.1 True Passes (`0` meta / `r8unorm` / RGBA diffs vs `pydicom`)

| File | Modality | TS | Dims | Bits (A/S/H) | Photo | `f16` Max HU Err |
|---|---|---|---|---|---|---|
| `pydicom_unseen_693_UNCI.dcm` | CT | `...1.2` (Implicit VR LE) | `512×512` | `16/14/13` | `MONOCHROME2` | `1 HU` (`>2048` f16 step) |
| `pydicom_unseen_693_UNCR.dcm` | CT | `...1.2.1` (Explicit VR LE) | `512×512` | `16/14/13` | `MONOCHROME2` | `0 HU` |
| `dicomParser_CT1_UNC.explicit_little_endian.dcm` | CT | `...1.2.1` | `512×512` | `16/16/15` | `MONOCHROME2` | `0 HU` |
| `dicomParser_CT1_UNC.implicit_little_endian.dcm` | CT | `...1.2` | `512×512` | `16/16/15` | `MONOCHROME2` | `0 HU` |

### 3.2 Silent Mismatches / Accept Anomalies (12 Real OOD Bugs Exposed!)

| File | Mod | Dims | Frames / SPP / Photo | `hasRI` | Observed Defect |
|---|---|---|---|---|---|
| `dwv_unseen_dwv-test-sequence.dcm` | MR | `32×32` | `1 / 1 / MONO2` | `false` | Omitted RI defaulted to `-1024` (vs `0`) → `r8` diff `64`, `g8` diff `84` |
| `dwv_unseen_dwv-test-simple.dcm` | MR | `32×32` | `1 / 1 / MONO2` | `false` | Omitted RI defaulted to `-1024` (vs `0`) → `r8` diff `64`, `g8` diff `84` |
| `dwv_unseen_gdcm-CR-MONO1-10-chest.dcm` | CR | `440×440` | `1 / 1 / MONO1` | `false` | Omitted RI defaulted to `-1024` (vs `0`) → `g8` diff **`235`** |
| `pydicom_unseen_JPEG2000_UNC.dcm` | NM | `1024×256` | `1 / 1 / MONO2` | `false` | Omitted RI defaulted to `-1024` (vs `0`) → `g8` diff `106` |
| `pydicom_unseen_eCT_Supplemental.dcm` | CT | `512×512` | **`2` / 1 / MONO2** | `false` | Omitted RI (`-1024` vs `0`) **+** multi-frame `2` treated as 1 slice |
| `pydicom_unseen_emri_small.dcm` | MR | `64×64` | **`10` / 1 / MONO2** | `false` | Omitted RI (`-1024` vs `0`) **+** multi-frame `10` treated as 1 slice |
| `dwv_unseen_multiframe-test1.dcm` | MR | `256×256` | **`16` / 1 / MONO2** | `false` | Omitted RI (`-1024` vs `0`) **+** multi-frame `16` treated as 1 slice |
| `pydicom_unseen_OBXXXX1A.dcm` | US | `600×800` | `1 / 1 / PALETTE COLOR` | `false` | Omitted RI **+** **`PALETTE COLOR`** accepted as grayscale |
| `dwv_unseen_gdcm-US-RGB-8-esopecho.dcm` | US | `120×256` | `1 / 3 / RGB` | `false` | **`SamplesPerPixel=3 RGB`** silently accepted as grayscale |
| `pydicom_unseen_SC_rgb.dcm` | OT | `100×100` | `1 / 3 / RGB` | `false` | **`SamplesPerPixel=3 RGB`** silently accepted as grayscale |
| `pydicom_unseen_US1_UNCI.dcm` | US | `480×640` | `1 / 3 / RGB` | `false` | **`SamplesPerPixel=3 RGB`** silently accepted as grayscale |
| `pydicom_unseen_color-px.dcm` | US | `120×256` | `1 / 3 / RGB` | `false` | **`SamplesPerPixel=3 RGB`** silently accepted as grayscale |

*All 22 out-of-scope files (JPEG Baseline/Lossless, JPEG 2000, JPEG-LS, HTJ2K, RLE, Explicit Big Endian `1.2.840.10008.1.2.2`, missing `DICM` preamble `dwv-test_bad-prefix.dcm`, missing `Rows` `dwv-test_no-number-rows.dcm`) cleanly returned typed negative error codes (`InvalidMagic`, `InvalidDimensions`, `UnsupportedTransferSyntax`) with **`0` traps**.*

---

## 4. Part B — Unseen Real Multi-Slice CT Series Stress

| Series | Files (`Real CT`) | Dims | OK / Traps | `r8` / `g8` Diffs | Header Parse | Gantry Tilt | `IPP[2]` vs Normal Sort | `dz` Ratio (`max/min`) |
|---|---|---|---|---|---|---|---|---|
| `In_Philips_S21570_S2020` | `32` (`31` + `DIRFILE`) | `512×512` | **`31 / 0`** | **`0 / 0`** | `0.16 ms` | `0°` | Match | **`88.0×`** (`1`–`88 mm` gap!) |
| `In_Philips_S21570_S2030` | `32` (`31` + `DIRFILE`) | `512×512` | **`31 / 0`** | **`0 / 0`** | `0.16 ms` | `0°` | Match | **`88.0×`** (`1`–`88 mm` gap!) |
| `In_Philips_S21610_S3010` | `32` (`31` + `DIRFILE`) | `512×512` | **`31 / 0`** | **`0 / 0`** | `0.17 ms` | **`16.5°`!** | Match | **`7.0×`** (`2.40`–`16.78 mm`) |

*Key real-world multi-slice observations:*
- All 3 `DIRFILE.dcm` metadata directory files (no pixel payload) were cleanly rejected with `-7 MissingPixelData` and `0` traps.
- All **93 / 93** real Philips `512×512` CT slices matched `pydicom` ground truth with **`0` pixel diffs**.
- *Note:* In our harness, `varying_rescale_intercept` / `varying_pixel_spacing` flagged `true` because `DIRFILE.dcm` sits inside each folder with default `0`/`[]`; real CT slices should also be filtered by `Modality` / `SeriesInstanceUID` in `web/main.js` when a user drops an entire mixed study folder!
- **Real clinical geometry challenge found:** `In_Philips_S21610_S3010` has a real **`16.5°` gantry tilt** and **`7×` slice-gap jumps** (scout/skipped slices) — both silently distorted if rendered onto an orthogonal uniform grid without shear/gap handling!

---

## 5. Refreshed SWOT Analysis (Post-P2 Shipped Prototype on Unseen OOD Data)

| | Helpful | Harmful |
|---|---|---|
| **Internal** | **Strengths**<br>• **`97 / 97` (`100%`) unseen clinical CT pass rate** (93 Philips `512×512` + 4 `CT1_UNC`/`693_UNC` incl. Implicit VR LE & `BitsStored=14`) with **`0` pixel diffs**<br>• **`0` Wasm traps** across ALL 38 unseen single + 96 multi-slice + 216 adversarial + 139.7K Blood fuzz cases<br>• **Ultra-lean `6.11 KB` gzip Wasm** (`14,856 B` raw) hitting **`1,279.7 MB/s`** `512×512×128` pack & **`441.8 µs` p50** RGBA<br>• Complete modern viewer stack: `r16float` + `256×1` TF LUT + `8×8×8` ESS + `ign()` jitter + Web Worker + 3-Plane MPR + Wasm trap auto-recovery<br>• Clean **0-warning `blood lint`** & **13/13 `blood test`** | **Weaknesses**<br>• **DICOM PS3.3 default bug:** `rescale_intercept` defaults to **`-1024.0` instead of `0.0`** when `(0028,1052)` is omitted (broke 12/12 non-CT/omitted-RI unseen files!)<br>• **No `SamplesPerPixel` / `PhotometricInterpretation` gate:** silently accepts `RGB` and `PALETTE COLOR` as grayscale<br>• **No `NumberOfFrames` handling:** silently parses only frame 0 of multi-frame CT/MR (`eCT_Supplemental`, `emri_small`)<br>• **Series loader lacks `SeriesInstanceUID` / `DIRFILE` filtering** & **3D normal-vector slice sorting** (`dot(IPP, cross(rowCos, colCos))`)<br>• **No gantry-tilt shear or non-uniform Z-gap handling** (real Philips `S3010` has `16.5°` tilt + `7×` gap)<br>• **No `MONOCHROME1`/masked-bit Wasm fast path in `renderAxialSlice2D`** (falls back to JS) |
| **External** | **Opportunities**<br>• **Fixing `intercept=0.0` + `SamplesPerPixel`/`Photo` guard** immediately unlocks true multi-modality (`CT` + `MR` + `CR` + `NM`) accuracy with <20 lines of Blood code<br>• **Multi-frame Enhanced CT support** enables single-file drag-and-drop volumes (growing standard in modern hospitals & IDC/TCIA)<br>• **Direct Blood-Wasm `r16float` + `ESS` brick builder** eliminates the JS double-loop inside `dicom_worker.js`<br>• **Real Philips `S2020`/`S2030` 3D demo** (CC/BSD QA scans) makes an even stronger LinkedIn showcase than synthetic phantoms alone | **Threats**<br>• **Real-world folder drops are messy:** hospital folders mix `DIRFILE`/`DICOMDIR`, `SR`, `RTSTRUCT`, localizers, and tilted series with varying `RescaleIntercept` — silent mis-renders erode trust fast<br>• **Compressed syntaxes dominate public datasets:** **22/38** (`58%`) of unseen web fixtures used JPEG/J2K/JPEG-LS/HTJ2K/RLE/Big-Endian<br>• **Pre-alpha `anomalyco/blood`** churn before 1.0 & single-threaded Wasm (`Tasks.width() == 1`) |

---

## 6. Prioritized Next-Wave Gap Roadmap (Wave 3: P0 / P1 / P2)

| Priority | Gap / Bug Found on Unseen OOD Data | Exact File | Recommended Fix |
|---|---|---|---|
| **P0** | **`rescale_intercept` wrongly defaults to `-1024.0` when `(0028,1052)` is absent** (corrupts MR, CR, NM, Enhanced CT) | [parser.blood](file:///c:/Users/lauye/Downloads/blood/src/parser.blood) line 308, [main.js](file:///c:/Users/lauye/Downloads/blood/web/main.js), [dicom_worker.js](file:///c:/Users/lauye/Downloads/blood/web/dicom_worker.js) | Change default from `-1024.0` to **`0.0`** per **DICOM PS3.3 C.11.1.1.2** (every real CT with HU shift explicitly writes `(0028,1052) = -1024`). |
| **P0** | **No `SamplesPerPixel (0028,0002)` or `PhotometricInterpretation (0028,0004)` allowlist** (silently mis-renders `RGB` & `PALETTE COLOR`) | [parser.blood](file:///c:/Users/lauye/Downloads/blood/src/parser.blood), [main.js](file:///c:/Users/lauye/Downloads/blood/web/main.js), [dicom_worker.js](file:///c:/Users/lauye/Downloads/blood/web/dicom_worker.js) | Extract `(0028,0002)` and reject `SamplesPerPixel != 1` or photometric values outside `MONOCHROME1`/`MONOCHROME2` with a new typed error (`UnsupportedPhotometric = -10`). |
| **P0** | **Multi-frame (`NumberOfFrames > 1`) silently treated as single slice** (`eCT_Supplemental`, `emri_small`, `multiframe-test1`) | [parser.blood](file:///c:/Users/lauye/Downloads/blood/src/parser.blood), [windowing.blood](file:///c:/Users/lauye/Downloads/blood/src/windowing.blood) | Extract `(0028,0008)` `NumberOfFrames`; expose `num_frames` in `DicomSliceMeta` and either unpack all frames in `dicom_worker.js` or reject multi-frame cleanly until supported. |
| **P1** | **Messy folder drops (`DIRFILE`, `SR`, mixed `SeriesInstanceUID`, non-uniform Z spacing)** | [dicom_worker.js](file:///c:/Users/lauye/Downloads/blood/web/dicom_worker.js), [main.js](file:///c:/Users/lauye/Downloads/blood/web/main.js) | Filter out non-image files (`DIRFILE`, missing pixels), group by `(0020,000E) SeriesInstanceUID` + dimensions, auto-pick largest series, and warn on `dz_uniformity_ratio > 1.25`. |
| **P1** | **3D normal-vector slice sorting & gantry-tilt (`16.5°`) shear detection** | [dicom_worker.js](file:///c:/Users/lauye/Downloads/blood/web/dicom_worker.js), [main.js](file:///c:/Users/lauye/Downloads/blood/web/main.js), [raymarch.wgsl](file:///c:/Users/lauye/Downloads/blood/web/raymarch.wgsl) | Sort slices by `dot(ImagePositionPatient, cross(rowCos, colCos))` instead of raw `IPP[2]`, detect `(0018,1120) GantryDetectorTilt != 0`, and apply inverse shear matrix inside `raymarch.wgsl` (or show a geometry warning badge). |
| **P1** | **Per-slice `RescaleSlope`/`RescaleIntercept` & `MONOCHROME1`/masked-bit Wasm fast path** | [dicom_worker.js](file:///c:/Users/lauye/Downloads/blood/web/dicom_worker.js), [main.js](file:///c:/Users/lauye/Downloads/blood/web/main.js) | Store per-slice rescale arrays in `volume` (not just slice 0) and pass `bitsStored`/`highBit`/`isMonochrome1` into Blood Wasm `wasm_parse_and_window_rgba` / extended `map_window_rgba_ex` export. |
| **P2** | **Move `8×8×8` ESS min-max brick generation into Blood Wasm** | [windowing.blood](file:///c:/Users/lauye/Downloads/blood/src/windowing.blood) | Eliminates the extra JS loop over all voxels inside `dicom_worker.js`, speeding up large `512×512×256` study loads. |
| **P2** | **Optional JS/Wasm compressed decoder plugin (`OpenJPEG` / `CharLS` / `RLE`)** | `starter/ffi_codec/` or Web Worker plugin | Covers the **58%** of real-world fixtures (`22/38`) using JPEG/J2K/JPEG-LS/RLE/HTJ2K while keeping the pure-Blood core `6 KB` gzip! |
| **P2** | **Dynamic CT/MR/CR Auto-Windowing when `(0028,1050)/(1051)` omitted** | [main.js](file:///c:/Users/lauye/Downloads/blood/web/main.js) | Compute 2nd–98th percentile WL/WW automatically for MR/CR/NM scans that lack preset window tags (instead of defaulting to Bone `400/1800`!). |

---

## 7. Wave-3 Post-Fix Verification Delta (Closed Loop)

Following approval of the Wave-3 P0 + high-value P1 fixes, the pure-Blood core (`package.blood`, `src/parser.blood`, `src/windowing.blood`), Web Worker / frontend (`web/dicom_worker.js`, `web/main.js`), and seen/unseen harnesses were updated, slimmed via branchless signed/unsigned decode (preventing LLVM SIMD128 loop unswitching), and re-verified end-to-end.

### Before vs. After Metrics

| Metric | Pre-Wave-3 (P2) | Post-Wave-3 (Branchless `--opt 3`) | Delta |
|---|---|---|---|
| Unseen single/multi-frame `TRUE_PASS` | `4 / 38` | **`11 / 38`** (`CR MONO1`, `MR`, `NM`, `CT`, + all 3 multi-frame!) | **`+7`** |
| Unseen `EXPECTED_CLEAN_REJECT` | `22 / 38` | **`27 / 38`** (incl. 4 `RGB` + 1 `PALETTE COLOR` → `-10 UnsupportedPhotometric`) | **`+5`** |
| Unseen `SILENT_MISMATCH_OR_ACCEPT_ANOMALY` | `12` | **`0`** | **`-12` (100% resolved)** |
| Unseen `UNEXPECTED_REJECT` / Wasm `TRAP` | `0 / 0` | **`0 / 0`** | Clean |
| Philips clinical multi-slice CT (`3` series) | `93 / 93` (`0` diffs) | **`93 / 93` (`0` diffs)** | Clean |
| Seen open-source corpus (`≥16×16`) | `16 / 16` (`0` diffs) | **`16 / 16` (`0` diffs)** | Clean (RI `0.0` truth refreshed) |
| `blood test` / `--fuzz 5s` / `blood lint` | `13/13` / `139.7K` / `0` | **`17/17` / `141,313` / `0`** | `+4` tests, `0` fail |
| `web/blood_dicom.wasm` raw / gzip-9 | `14,856 B` / `6,258 B` (`6.11 KB`) | **`15,001 B` / `6,661 B` (`6.50 KB`)** | Passes `<= 6,883 B` ratchet |
| `48×64×64` synthetic phantom parse+pack | `0.402 ms` | **`0.280 ms`** | **`-30%` faster** |
| `512×512×128` pack throughput (Node v25) | `1,279.7 MB/s` (`50.01 ms`) | **`1,396.1 MB/s` (`45.84 ms`)** | **`+9.1%` faster** |
| `512×512` linear WL/WW → RGBA `p50` | `441.8 µs` | **`445.0 µs`** (`min 386.9 µs`, `p95 494.7 µs`, `2,247 FPS`) | Ratchet OK |

### Key Fixes Landed in Wave 3
- **Wave3-P0-1:** Default `rescale_intercept` fixed from `-1024.0` → **`0.0`** (DICOM PS3.3 C.11.1.1.2) across `src/parser.blood`, `web/main.js`, `web/dicom_worker.js`, and `scripts/fetch_opensource_dicoms.py` (refreshing seen-corpus MR ground truth).
- **Wave3-P0-2:** `SamplesPerPixel (0028,0002) == 1` & `PhotometricInterpretation (0028,0004)` allowlist (`MONOCHROME1`/`MONOCHROME2` via unified `classify_photometric`) returning typed error `-10 UnsupportedPhotometric`.
- **Wave3-P0-3:** `NumberOfFrames (0028,0008)` metadata (`out_meta[8]`, `is_monochrome1` in `out_meta[9]`) + unified `@export("wasm_parse_frame_pack")` (`mode 0 = r8unorm`, `mode 1 = r16float`) unpacking all frames of `eCT_Supplemental.dcm` (2f), `emri_small.dcm` (10f), and `multiframe-test1.dcm` (16f).
- **Wave3-P1-1:** `SeriesInstanceUID (0020,000E)` grouping, skipping non-image files (`DIRFILE.dcm`), 3D normal-vector slice sorting (`dot(IPP, cross(rowCos, colCos))`), per-slice rescale arrays, gantry-tilt & non-uniform Z badges, and 2nd–98th percentile auto-WL/WW when window tags are omitted. Verified via folder-drop smoke test on `In_Philips_S21610_S3010`: `SERIES_FILES=32 GROUPS=1 LOADED=31 SKIPPED=1 DIMS=512x512x31 LABEL=31 local slice(s) · 16.5° tilt · non-uniform Z · 1 skipped`.
- **Size Optimization:** Replaced branching `read_i16_or_u16_le` in `pack_hu_to_r8unorm_16_fast` with branchless XOR+bias integer decode (`(raw_u16 ^ xor_mask) + bias_i32`), stopping LLVM `--opt 3` from loop-unswitching two copies of the SIMD128 loop (`17,145 B` → `15,001 B` raw, `7,153 B` → `6,650 B` gzip-9, `+9.1%` faster pack).
