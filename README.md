# Blood-Wasm + WebGPU 3D & 2D MPR CT DICOM Prototype

A zero-server browser **3D WebGPU CT raymarcher + synchronized 3-Plane MPR (Axial / Sagittal / Coronal)** viewer powered by a **`6.79 KB` gzipped** pure-[Blood](https://github.com/anomalyco/blood) (`0.0.28`) freestanding WebAssembly core (`src/parser.blood` + `src/windowing.blood`, zero `std.Unsafe`, zero GC).

> **Non-Diagnostic / Pre-Alpha Disclaimer:**
> This project is a **non-diagnostic R&D prototype only** using synthetic and public CC-BY / QA DICOM fixtures (**zero patient PHI**). `anomalyco/blood` (`v0.0.28`) is an early pre-alpha language with no 1.0 stability guarantee. **Never use for clinical diagnosis or real patient PHI.**

---

## Native Pure-Blood vs. Browser / External Layers (NOT Native Blood)

To keep the pure-Blood Wasm binary tiny and strictly truthful, browser, GPU shader, and fallback codec code are clearly separated:

| Capability | Where It Lives | Native Pure Blood? | Notes & Caveats |
|---|---|---|---|
| DICOM Part 10 EVRLE (`1.2.840.10008.1.2.1`) & IVRLE (`1.2.840.10008.1.2`) parser | `src/parser.blood` | **Yes (100% Blood)** | Zero unsafe pointers, nested `SQ` undef-length skip, `DS` scientific notation, `RI` default `0.0`, `SamplesPerPixel`/`Photometric` allowlist |
| Branchless SIMD128 `BitsStored 1..16` (signed & unsigned) `r8unorm` packing | `src/windowing.blood` | **Yes (100% Blood)** | Generalized in Wave 4 — real Philips `S2020` CT (`31×512×512`, `BitsStored=12`) packs at `1,145.7 MB/s` |
| `r16float` (IEEE-754 binary16) HU texture pack & multi-frame `wasm_parse_frame_pack` | `src/windowing.blood`, `src/parser.blood` | **Yes (100% Blood)** | Zero-copy TypedArray handoff directly into `GPUQueue.writeTexture()` |
| Linear WL/WW → 8-bit RGBA (`MONOCHROME1` & `MONOCHROME2`, packed flags) | `src/windowing.blood` | **Yes (100% Blood)** | `483.6 µs` `MONO2` / `486.9 µs` 12-bit `MONOCHROME1` via `wasm_map_window_rgba_bits` |
| Inverse gantry-tilt shear correction (`16.5°` Philips `S3010`) | `web/raymarch.wgsl` | **No — NOT native Blood** (WebGPU WGSL) | Un-skews the **3D volume** along the supine tilt axis (`Y` vs `Z`) only — does **not** resample 2D Sagittal/Coronal MPR; extreme tilted corners can clip slightly at the AABB boundary |
| Web Worker off-thread parsing, `SeriesInstanceUID` grouping, 3D normal-vector slice sort, `DIRFILE.dcm` skip | `web/dicom_worker.js` | **No — NOT native Blood** (Browser JS) | Keeps UI responsive; pure-Blood parses each slice/frame buffer |
| Axial **HU hover probe** & calibrated **`Ruler (mm)`** drag overlay | `web/index.html`, `web/main.js` | **No — NOT native Blood** (Browser UI / Canvas) | **Axial plane only** via `PixelSpacing` (`0028,0030`); falls back to `px` if absent. Non-diagnostic |
| **RLE Lossless (`.2.5`)**, **8-bit JPEG Baseline (`.4.50/.51`)**, **RGB (`SPP=3`)**, **`PALETTE COLOR`** | `web/codecs_ext.js` | **No — NOT native Blood** (Browser JS / `createImageBitmap`) | Single-file/external drop fallback; covers **8-bit lossy** JPEG Baseline only (not 12-bit/lossless JPEG or multi-slice Worker compressed series) |
| **JPEG 2000 (`.4.90/.91`)**, **JPEG-LS (`.4.80/.81`)**, **HTJ2K (`.4.201/.203`)**, **Big Endian (`.2.2`)** | *Not bundled* | **No** | Cleanly rejected with truthful external-Wasm guidance (e.g. OpenJPEG / CharLS needed). **MicroDicom** wins native J2K today |
| Clinical stack (PACS, DICOMweb, FHIR, OMOP MI-CDM, de-id/defacing, MONAI/nnU-Net, RT/SEG/SR/WSI) | *Out of scope* | **No** | Local **R `dicomtk` v0.6.0 (wrapping C++ DCMTK)** shines here (`149` exports + tilt/spacing diagnostics) |

---

## Measured Benchmarks (Wave 4 — Zero Fabricated Numbers)

Measured on **Intel i7-13650HX, 20 cores, 23.7 GB RAM, Windows 11 x64** (Node.js v25.1.0, Python 3.14 baseline; source: [loop/metrics_ledger.json](loop/metrics_ledger.json) and [docs/COMPARATIVE_BENCHMARK_SWOT.md](docs/COMPARATIVE_BENCHMARK_SWOT.md)):

| Metric | Blood-Wasm `0.0.28` + WebGPU | Local R `dicomtk` `0.6.0` (C++ DCMTK) | `MicroDicom` `2022.1` x64 | Pure Python Baseline |
|---|---|---|---|---|
| **Install / Wire Footprint** | **`6.79 KB` gzip-9** (`15,953 B` raw) | `25.36 MB` R package (`149` exports) | `16.93 MB` desktop bundle | Runtime + libs |
| **Pure-Blood Verification** | **`19 / 19` tests · `142,877` fuzz cases (`0` fail) · `0` lint** | — | — | — |
| **Open-Source Parity** | **`16/16` seen · `11/11` unseen · `93/93` Philips CT (`0` diffs, `0` traps)** | — | — | — |
| **`48×64×64` synthetic phantom parse+pack** | **`0.327 ms` median** | `220 ms` | GUI interactive | — |
| **Philips `S2020` (`31×512×512`, `BitsStored=12`)** | **`13.53 ms` (`1,145.7 MB/s`)** — **`41×` faster** | `560 ms` warm / `720 ms` cold | Instant tree (`DIRFILE` shown first) | — |
| **Philips `S3010` (`16.5°` tilt, `31×512×512`)** | **`13.61 ms` (`1,138.8 MB/s`)** | `500 ms` (explicit tilt warning) | GUI tree | — |
| **`512×512` `MONO2` WL/WW → RGBA** | **`483.6 µs` p50** | `2,374.8 µs` (`dicom_window`) | Real-time GPU/GDI | `233.197 ms` |
| **`512×512` 12-bit `MONOCHROME1` → RGBA** | **`486.9 µs` p50** | — | Real-time GPU/GDI | — |
| **RAM Footprint** | **`~2.31 MB` Wasm heap** (`~969 MB` isolated Chrome multi-process WS) | `238.55 MB` R process WS | **`40–68 MB`** desktop | — |
| **Native JPEG 2000 (`.4.90`)** | Clean reject (`-3`) | Failed natively in local test | **Supported (`40.13 MB`)** | Needs plugin |

> **RAM framing note:** `~969 MB` (`969.12 MB` in `loop/live_chrome_stress.json`) is the **entire isolated Chrome multi-process working set** (browser + GPU/Dawn + renderer + worker + CDP). The Blood Wasm linear memory itself is **`~2.31 MB`**.

---

## Run Locally

Requires a WebGPU-capable browser (Chrome/Edge 113+). Zero bytes are uploaded when loading local `.dcm` files or series folders.

```bash
python -m http.server 8080 --directory web
```

Open `http://127.0.0.1:8080` in Chrome/Edge. Drag and drop any uncompressed DICOM file or series folder (or try the built-in synthetic thorax phantom under `web/data/`).

---

## Deploy to Cloudflare Pages (Recommended)

[web/_headers](web/_headers) sets `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` natively (GitHub Pages does not serve custom COOP/COEP headers without a service-worker workaround).

1. Connect this repository to **Cloudflare Pages**.
2. Set:
   - **Root directory:** `/`
   - **Build command:** *(leave empty)*
   - **Build output directory:** `web`
3. Or deploy via Wrangler CLI:
   ```bash
   npx wrangler pages deploy web --project-name blood-dicom-webgpu-demo
   ```

---

## Reproduce Blood Verification & Wasm Build

Requires [`anomalyco/blood`](https://github.com/anomalyco/blood) (`0.0.28 #de7e0ab5`), `wasm-ld`, and Binaryen `wasm-opt` (built via WSL2 Ubuntu in this workspace):

```bash
blood check src/parser.blood
blood lint src/parser.blood src/windowing.blood
blood test src/parser.blood src/windowing.blood
blood test --fuzz 5s src/parser.blood src/windowing.blood
blood build --target wasm32-unknown-unknown --emit cdylib --opt 3 -o blood_dicom_raw.wasm src/parser.blood
wasm-opt -Oz --merge-similar-functions --merge-blocks --strip-debug --strip-producers \
  --enable-simd --enable-nontrapping-float-to-int --enable-bulk-memory \
  --enable-sign-ext --enable-mutable-globals \
  blood_dicom_raw.wasm -o web/blood_dicom.wasm
```

Verify bundle integrity and metrics ratchet locally:

```bash
python .agents/skills/blood-dicom-wasm-proto/scripts/verify_bundle.py --strict
python loop/neon_orchestrator_loop.py --verify --strict
```

---

## Repository Layout

```text
blood-dicom-webgpu/
├── src/
│   ├── parser.blood          # Pure-Blood DICOM Part 10 parser + MemFs & fuzz tests
│   └── windowing.blood       # Pure-Blood branchless SIMD128 BitsStored 1..16 + RGBA + r16float
├── web/                      # Self-contained Cloudflare Pages root (zero build step)
│   ├── index.html            # 3D WebGPU hero + 3-Plane MPR drawer + HU probe + ruler UI
│   ├── main.js               # Zero-copy Wasm views, WebGPU pipeline, Canvas MPR & ruler
│   ├── dicom_worker.js       # Browser JS Web Worker (series grouping, sort, DIRFILE skip)
│   ├── codecs_ext.js         # Browser JS fallback (RLE, 8-bit JPEG Baseline, RGB, PALETTE)
│   ├── raymarch.wgsl         # Single-pass WebGPU raymarcher + ESS + 3D tilt shear
│   ├── blood_dicom.wasm      # Compiled pure-Blood binary (15,953 B raw / 6.79 KB gzip)
│   ├── _headers              # Cloudflare Pages COOP/COEP headers
│   └── data/                 # Built-in synthetic thorax CT phantom (0 PHI)
├── data/synthetic_thorax_ct/ # 48 synthetic Part 10 slices + manifest (0 PHI)
├── docs/
│   ├── COMPARATIVE_BENCHMARK_SWOT.md   # 3-way benchmark vs R dicomtk & MicroDicom + Wave-4 delta
│   ├── LINKEDIN_POST_FINAL.md          # LinkedIn + X launch copy & hosting guide
│   └── ...                             # Architecture, stress-test & dataset guides
├── loop/                     # Metrics ledger & ratchet verifier
├── scripts/                  # Stress tests, series benchmarks & open-source fetchers
├── mcp/                      # Workspace MCP helper server (zero-dependency stdlib)
└── .agents/                  # Workspace rules, skills & verification hooks
```

*Note:* Third-party open-source DICOM stress corpora (`data/opensource_stress/`, `data/unseen_ood/`) and local video captures (`video/`) are excluded via `.gitignore`. Re-fetch test fixtures via `scripts/fetch_opensource_dicoms.py` and `scripts/fetch_unseen_dicoms.py`.

## License

MIT — see [LICENSE](LICENSE).
