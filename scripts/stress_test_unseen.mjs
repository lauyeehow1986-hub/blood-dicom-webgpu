#!/usr/bin/env node
/**
 * Unseen Out-of-Distribution (OOD) Stress Test Harness
 * Validates shipped P2 Blood-Wasm (`web/blood_dicom.wasm`) + JS fallback (`web/main.js`)
 * on strictly unseen single-slice DICOM edge cases AND complete real multi-slice CT series.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const WASM_PATH = path.join(ROOT, 'web', 'blood_dicom.wasm');
const SOURCES_JSON = path.join(ROOT, 'data', 'unseen_ood', 'SOURCES_UNSEEN.json');
const OUT_JSON = path.join(ROOT, 'loop', 'unseen_stress_results.json');

const ERR_NAMES = {
  0: 'OK',
  [-1]: 'TooShort',
  [-2]: 'InvalidMagic',
  [-3]: 'UnsupportedTransferSyntax',
  [-4]: 'CompressedNotSupported',
  [-5]: 'TruncatedElement',
  [-6]: 'InvalidDimensions',
  [-7]: 'MissingPixelData',
  [-8]: 'IoError',
  [-9]: 'MetaBufferTooSmall',
  [-10]: 'UnsupportedPhotometric',
};

const SUPPORTED_TS = new Set(['1.2.840.10008.1.2.1', '1.2.840.10008.1.2']);

function loadJsParser() {
  const src = fs.readFileSync(path.join(ROOT, 'web', 'main.js'), 'utf8');
  const vrsPart = src.slice(src.indexOf('const LONG_VRS'), src.indexOf('let currentPreset'));
  const parserPart = src.slice(src.indexOf('function readAscii'), src.indexOf('function buildVolumeFromSlices'));
  const fn = new Function(`${vrsPart}\n${parserPart}\nreturn { parseDicomSlice };`);
  return fn().parseDicomSlice;
}

function f16ToF32(h) {
  const s = (h & 0x8000) ? -1 : 1;
  const e = (h >> 10) & 0x1F;
  const f = h & 0x3FF;
  if (e === 0) return s * (f / 1024) * Math.pow(2, -14);
  if (e === 31) return f ? NaN : s * Infinity;
  return s * (1 + f / 1024) * Math.pow(2, e - 15);
}

function normalDot(ipp, iop) {
  if (!ipp || ipp.length < 3 || !iop || iop.length < 6) return null;
  const rx = iop[0], ry = iop[1], rz = iop[2];
  const cx = iop[3], cy = iop[4], cz = iop[5];
  const nx = ry * cz - rz * cy;
  const ny = rz * cx - rx * cz;
  const nz = rx * cy - ry * cx;
  return ipp[0] * nx + ipp[1] * ny + ipp[2] * nz;
}

async function testSingleRecord(mod, parseJs, rec) {
  const abs = path.join(ROOT, rec.file);
  const bytes = fs.readFileSync(abs);
  let inst = new WebAssembly.Instance(mod, {});
  let ex = inst.exports;
  if (typeof ex.__wasm_call_ctors === 'function') ex.__wasm_call_ctors();

  const inCap = Math.max(bytes.length, 64);
  const outPxCap = Math.max(rec.rows * rec.cols, 64);
  let metaRc = null, meta = null, packRc = null, f16Rc = null, rgbaRc = null;
  let r8Diffs = null, r8MaxDelta = null, gDiffs = null, gMaxDelta = null, f16MaxHuErr = null;
  let trapMsg = null;
  let parseUs = 0;

  try {
    const inPtr = ex.blood_alloc(inCap, 16) >>> 0;
    const metaPtr = ex.blood_alloc(40, 16) >>> 0;
    const outU8Ptr = ex.blood_alloc(outPxCap, 16) >>> 0;
    const outF16Ptr = ex.blood_alloc(outPxCap * 2, 16) >>> 0;
    const outRgbaPtr = ex.blood_alloc(outPxCap * 4, 16) >>> 0;

    new Uint8Array(ex.memory.buffer, inPtr, bytes.length).set(bytes);
    const t0 = performance.now();
    metaRc = ex.wasm_parse_slice_dims(inPtr, bytes.length, metaPtr, 10);
    parseUs = (performance.now() - t0) * 1000;

    if (metaRc === 0) {
      const m = new Int32Array(ex.memory.buffer, metaPtr, 10);
      meta = {
        rows: m[0],
        cols: m[1],
        bits_allocated: m[2],
        pixel_rep: m[3],
        wc: m[4] / 10,
        ww: m[5] / 10,
        intercept: m[6] / 10,
        slope: m[7] / 1000,
        num_frames: m[8],
        is_monochrome1: m[9] === 1,
      };
    }

    if (rec.truth && rec.truth.r8_ref_file) {
      const refR8 = fs.readFileSync(path.join(ROOT, rec.truth.r8_ref_file));
      packRc = ex.wasm_parse_and_pack_u8(inPtr, bytes.length, outU8Ptr, refR8.length);
      if (packRc === refR8.length) {
        const got = new Uint8Array(ex.memory.buffer, outU8Ptr, refR8.length);
        r8Diffs = 0; r8MaxDelta = 0;
        for (let i = 0; i < refR8.length; i++) {
          const d = Math.abs(got[i] - refR8[i]);
          if (d > 0) r8Diffs++;
          if (d > r8MaxDelta) r8MaxDelta = d;
        }
      }

      f16Rc = ex.wasm_parse_and_pack_f16(inPtr, bytes.length, outF16Ptr, refR8.length * 2);
      if (f16Rc === refR8.length) {
        const fv = new Uint16Array(ex.memory.buffer, outF16Ptr, refR8.length);
        let mn = Infinity, mx = -Infinity;
        for (let i = 0; i < refR8.length; i++) {
          const v = f16ToF32(fv[i]);
          if (v < mn) mn = v;
          if (v > mx) mx = v;
        }
        f16MaxHuErr = Number(Math.max(Math.abs(mn - rec.truth.hu_min), Math.abs(mx - rec.truth.hu_max)).toFixed(2));
      }

      const refG = fs.readFileSync(path.join(ROOT, rec.truth.g8_ref_file));
      rgbaRc = ex.wasm_parse_and_window_rgba(inPtr, bytes.length, rec.window_center, rec.window_width, outRgbaPtr, refG.length * 4);
      if (rgbaRc === refG.length) {
        const got = new Uint8Array(ex.memory.buffer, outRgbaPtr, refG.length * 4);
        gDiffs = 0; gMaxDelta = 0;
        for (let i = 0; i < refG.length; i++) {
          const d = Math.abs(got[i * 4] - refG[i]);
          if (d > 0) gDiffs++;
          if (d > gMaxDelta) gMaxDelta = d;
        }
      }
      if (rec.num_frames > 1 && typeof ex.wasm_parse_frame_pack === 'function') {
        const lastFrameRc = ex.wasm_parse_frame_pack(inPtr, bytes.length, rec.num_frames - 1, 0, outU8Ptr, refR8.length);
        if (meta && meta.last_frame_rc === undefined) meta.last_frame_rc = lastFrameRc;
      }
    } else if (metaRc === 0) {
      // Non-monochrome / RGB file that parser ACCEPTED — record!
      packRc = ex.wasm_parse_and_pack_u8(inPtr, bytes.length, outU8Ptr, outPxCap);
    }

    ex.blood_free(inPtr, inCap);
    ex.blood_free(metaPtr, 40);
    ex.blood_free(outU8Ptr, outPxCap);
    ex.blood_free(outF16Ptr, outPxCap * 2);
    ex.blood_free(outRgbaPtr, outPxCap * 4);
  } catch (err) {
    trapMsg = String(err);
  }

  // Test JS fallback too
  let jsOk = false, jsErr = null;
  try {
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const jm = parseJs(ab);
    jsOk = jm.rows === rec.rows && jm.cols === rec.cols;
    if (!jsOk) jsErr = `dim_mismatch(${jm.rows}x${jm.cols})`;
  } catch (err) {
    jsErr = err.message;
  }

  // Categorize outcome honestly
  const anomalies = [];
  if (meta) {
    if (!rec.has_rescale_intercept && Math.abs(meta.intercept - 0) > 0.1) {
      anomalies.push(`omitted_RI_defaulted_to_${meta.intercept}_instead_of_0`);
    }
    if (rec.samples_per_pixel > 1) {
      anomalies.push(`RGB_samples_${rec.samples_per_pixel}_accepted_as_grayscale`);
    }
    if (rec.num_frames > 1) {
      if (meta.num_frames !== rec.num_frames) {
        anomalies.push(`multiframe_count_mismatch(got=${meta.num_frames},exp=${rec.num_frames})`);
      }
      if (meta.last_frame_rc !== rec.rows * rec.cols) {
        anomalies.push(`multiframe_last_frame_pack_failed(rc=${meta.last_frame_rc})`);
      }
    }
    if (rec.photometric_interpretation && !['MONOCHROME1', 'MONOCHROME2'].includes(rec.photometric_interpretation.trim())) {
      anomalies.push(`photometric_${rec.photometric_interpretation}_accepted`);
    }
    if (r8Diffs !== null && r8Diffs > 0) {
      anomalies.push(`r8_diffs=${r8Diffs}(max${r8MaxDelta})`);
    }
    if (gDiffs !== null && gDiffs > 0) {
      anomalies.push(`g8_diffs=${gDiffs}(max${gMaxDelta})`);
    }
    if (meta.rows !== rec.rows || meta.cols !== rec.cols) {
      anomalies.push(`dim_mismatch(${meta.rows}x${meta.cols}!=${rec.rows}x${rec.cols})`);
    }
  }

  const isSupportedSpec = rec.has_dicm_magic
    && SUPPORTED_TS.has(rec.transfer_syntax_uid)
    && rec.rows >= 16 && rec.cols >= 16
    && (rec.bits_allocated === 8 || rec.bits_allocated === 16)
    && rec.samples_per_pixel === 1
    && ['MONOCHROME1', 'MONOCHROME2', ''].includes((rec.photometric_interpretation || '').trim());

  let category;
  if (trapMsg) {
    category = 'TRAP';
  } else if (metaRc === 0 && anomalies.length > 0) {
    category = 'SILENT_MISMATCH_OR_ACCEPT_ANOMALY';
  } else if (metaRc === 0 && r8Diffs === 0 && gDiffs === 0) {
    category = 'TRUE_PASS';
  } else if (metaRc !== 0 && !isSupportedSpec) {
    category = 'EXPECTED_CLEAN_REJECT';
  } else {
    category = 'UNEXPECTED_REJECT';
  }

  return {
    name: rec.name,
    source_repo: rec.source_repo,
    modality: rec.modality || '-',
    ts: rec.transfer_syntax_uid,
    has_dicm: rec.has_dicm_magic,
    dims: `${rec.rows}x${rec.cols}`,
    frames: rec.num_frames,
    spp: rec.samples_per_pixel,
    photo: rec.photometric_interpretation || '-',
    bits: `${rec.bits_allocated}/${rec.bits_stored}/${rec.high_bit}`,
    rep: rec.pixel_representation,
    has_ri: rec.has_rescale_intercept,
    has_rs: rec.has_rescale_slope,
    sq_undef: rec.has_undefined_sq_delim,
    wasm_status: trapMsg ? `TRAP:${trapMsg}` : (ERR_NAMES[metaRc] ?? String(metaRc)),
    wasm_rc: metaRc,
    parse_us: Number(parseUs.toFixed(1)),
    r8_diffs: r8Diffs,
    r8_max_delta: r8MaxDelta,
    f16_max_hu_err: f16MaxHuErr,
    g8_diffs: gDiffs,
    g8_max_delta: gMaxDelta,
    js_ok: jsOk,
    js_err: jsErr,
    anomalies,
    category,
  };
}

async function testSeries(mod, parseJs, seriesName, recs) {
  const inst = new WebAssembly.Instance(mod, {});
  const ex = inst.exports;
  if (typeof ex.__wasm_call_ctors === 'function') ex.__wasm_call_ctors();

  let okSlices = 0;
  let totalPxBytes = 0;
  let r8TotalDiffs = 0;
  let g8TotalDiffs = 0;
  let traps = 0;
  let totalParseMs = 0;
  const slopes = new Set();
  const intercepts = new Set();
  const spacings = new Set();
  const tilts = new Set();
  const sliceMeta = [];
  const errors = [];

  for (const rec of recs) {
    const res = await testSingleRecord(mod, parseJs, rec);
    if (res.category === 'TRAP') traps++;
    if (res.wasm_rc === 0 && (res.r8_diffs === 0 || res.r8_diffs === null) && (res.g8_diffs === 0 || res.g8_diffs === null)) {
      okSlices++;
    } else if (res.wasm_rc !== 0 || (res.r8_diffs && res.r8_diffs > 0) || (res.g8_diffs && res.g8_diffs > 0)) {
      errors.push({ file: rec.name, status: res.wasm_status, anomalies: res.anomalies });
    }
    if (res.r8_diffs) r8TotalDiffs += res.r8_diffs;
    if (res.g8_diffs) g8TotalDiffs += res.g8_diffs;
    totalParseMs += res.parse_us / 1000;
    totalPxBytes += rec.rows * rec.cols * (rec.bits_allocated / 8);
    slopes.add(rec.rescale_slope);
    intercepts.add(rec.rescale_intercept);
    spacings.add(JSON.stringify(rec.pixel_spacing));
    tilts.add(rec.gantry_tilt);
    sliceMeta.push({
      name: rec.name,
      instNum: rec.instance_number,
      ipp2: rec.ipp && rec.ipp.length >= 3 ? rec.ipp[2] : null,
      normalProj: normalDot(rec.ipp, rec.iop),
    });
  }

  // Compare naive IPP[2] sort vs true 3D normal-vector sort
  const byIpp2 = [...sliceMeta].sort((a, b) => (a.ipp2 ?? a.instNum) - (b.ipp2 ?? b.instNum)).map((s) => s.name);
  const byNormal = [...sliceMeta].sort((a, b) => (a.normalProj ?? a.instNum) - (b.normalProj ?? b.instNum)).map((s) => s.name);
  const sortOrderMatches = byIpp2.every((nm, i) => nm === byNormal[i]);

  // Check spacing uniformity along true normal
  const normalCoords = [...sliceMeta]
    .map((s) => s.normalProj)
    .filter((v) => v !== null)
    .sort((a, b) => a - b);
  const deltas = [];
  for (let i = 1; i < normalCoords.length; i++) {
    const d = Math.abs(normalCoords[i] - normalCoords[i - 1]);
    if (d > 1e-4) deltas.push(d);
  }
  const minDz = deltas.length ? Math.min(...deltas) : null;
  const maxDz = deltas.length ? Math.max(...deltas) : null;
  const spacingRatio = (minDz && maxDz) ? Number((maxDz / minDz).toFixed(3)) : null;

  return {
    series: seriesName,
    slice_count: recs.length,
    dims: recs.length ? `${recs[0].rows}x${recs[0].cols}` : '-',
    ts: recs.length ? recs[0].transfer_syntax_uid : '-',
    ok_slices: okSlices,
    traps,
    r8_total_diffs: r8TotalDiffs,
    g8_total_diffs: g8TotalDiffs,
    total_parse_ms: Number(totalParseMs.toFixed(2)),
    pixel_mb: Number((totalPxBytes / (1024 * 1024)).toFixed(2)),
    varying_rescale_slope: slopes.size > 1,
    varying_rescale_intercept: intercepts.size > 1,
    varying_pixel_spacing: spacings.size > 1,
    gantry_tilts: Array.from(tilts),
    ipp2_vs_normal_sort_matches: sortOrderMatches,
    min_dz_mm: minDz !== null ? Number(minDz.toFixed(3)) : null,
    max_dz_mm: maxDz !== null ? Number(maxDz.toFixed(3)) : null,
    dz_uniformity_ratio: spacingRatio,
    sample_errors: errors.slice(0, 8),
  };
}

async function main() {
  const wasmBytes = fs.readFileSync(WASM_PATH);
  const mod = await WebAssembly.compile(wasmBytes);
  const parseJs = loadJsParser();
  const sources = JSON.parse(fs.readFileSync(SOURCES_JSON, 'utf8'));

  const singleResults = [];
  for (const rec of sources.single_files) {
    singleResults.push(await testSingleRecord(mod, parseJs, rec));
  }

  const seriesResults = [];
  for (const [sname, recs] of Object.entries(sources.series || {})) {
    seriesResults.push(await testSeries(mod, parseJs, sname, recs));
  }

  const counts = {};
  for (const r of singleResults) counts[r.category] = (counts[r.category] || 0) + 1;

  const report = {
    timestamp_utc: new Date().toISOString(),
    wasm_path: 'web/blood_dicom.wasm',
    wasm_bytes: wasmBytes.length,
    summary_counts: counts,
    single_slice_results: singleResults,
    multi_slice_series_results: seriesResults,
  };
  fs.writeFileSync(OUT_JSON, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log('SUMMARY COUNTS:', JSON.stringify(counts, null, 2));
  console.log('\n=== ANOMALIES / SILENT MISMATCHES / UNEXPECTED REJECTS ===');
  for (const r of singleResults) {
    if (r.category !== 'TRUE_PASS' && r.category !== 'EXPECTED_CLEAN_REJECT') {
      console.log(`  [${r.category}] ${r.name} | mod=${r.modality} ts=${r.ts} ${r.dims} frames=${r.frames} spp=${r.spp} photo=${r.photo} bits=${r.bits} hasRI=${r.has_ri} | wasm=${r.wasm_status} | anomalies=${JSON.stringify(r.anomalies)}`);
    }
  }
  console.log('\n=== TRUE PASS ===');
  for (const r of singleResults.filter((x) => x.category === 'TRUE_PASS')) {
    console.log(`  [PASS] ${r.name} | ${r.modality} ${r.dims} ${r.bits} photo=${r.photo} f16Err=${r.f16_max_hu_err}`);
  }
  console.log('\n=== EXPECTED CLEAN REJECT ===');
  for (const r of singleResults.filter((x) => x.category === 'EXPECTED_CLEAN_REJECT')) {
    console.log(`  [REJECT] ${r.name} | ${r.modality} ts=${r.ts} dicm=${r.has_dicm} ${r.dims} spp=${r.spp} -> ${r.wasm_status}`);
  }
  console.log('\n=== MULTI-SLICE SERIES ===');
  console.log(JSON.stringify(seriesResults, null, 2));
}

main().catch((err) => { console.error(err); process.exit(1); });
