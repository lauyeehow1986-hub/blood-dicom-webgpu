#!/usr/bin/env node
/**
 * 3-Tier Stress Test Harness for Blood-Wasm (`web/blood_dicom.wasm`) & `web/main.js`
 *
 * Tier 1: Real open-source uncompressed DICOM corpus parity vs `pydicom` ground truth
 * Tier 2: Clinical-scale 512x512x64 / 512x512x128 volume throughput, p50/p95/p99
 *         latency, 1,000-cycle allocator churn, and adversarial zero-trap battery
 *
 * NOTE: Does NOT modify src/ or web/ — measures the exact current prototype honestly.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const WASM_PATH = path.join(ROOT, 'web', 'blood_dicom.wasm');
const SOURCES_JSON = path.join(ROOT, 'data', 'opensource_stress', 'SOURCES.json');
const OUT_JSON = path.join(ROOT, 'loop', 'stress_test_results.json');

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

function loadJsParserFromMain() {
  const src = fs.readFileSync(path.join(ROOT, 'web', 'main.js'), 'utf8');
  const vrsPart = src.slice(src.indexOf('const LONG_VRS'), src.indexOf('let currentPreset'));
  const parserPart = src.slice(src.indexOf('function readAscii'), src.indexOf('function buildVolumeFromSlices'));
  const fn = new Function(`${vrsPart}\n${parserPart}\nreturn { parseDicomSlice };`);
  return fn().parseDicomSlice;
}

async function instantiateBlood(wasmBytes) {
  const { instance } = await WebAssembly.instantiate(wasmBytes, {});
  const ex = instance.exports;
  if (typeof ex.__wasm_call_ctors === 'function') ex.__wasm_call_ctors();
  return ex;
}

function pct(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return sorted[idx];
}

function buildSyntheticEvrleSlice(rows, cols, slope = 1.0, intercept = -1024.0, wc = 400.0, ww = 1800.0, opts = {}) {
  const parts = [];
  const pushU16 = (v) => { const b = Buffer.allocUnsafe(2); b.writeUInt16LE(v, 0); return b; };
  const pushU32 = (v) => { const b = Buffer.allocUnsafe(4); b.writeUInt32LE(v >>> 0, 0); return b; };
  const elemShort = (g, e, vr, valBuf) => {
    const pad = valBuf.length % 2 === 1 ? Buffer.from([vr === 'UI' ? 0 : 0x20]) : Buffer.alloc(0);
    const v = Buffer.concat([valBuf, pad]);
    return Buffer.concat([pushU16(g), pushU16(e), Buffer.from(vr, 'ascii'), pushU16(v.length), v]);
  };
  const elemLong = (g, e, vr, valBuf, overrideLen = null) => {
    const pad = valBuf.length % 2 === 1 ? Buffer.from([0]) : Buffer.alloc(0);
    const v = Buffer.concat([valBuf, pad]);
    const len = overrideLen === null ? v.length : overrideLen;
    return Buffer.concat([pushU16(g), pushU16(e), Buffer.from(vr, 'ascii'), pushU16(0), pushU32(len), v]);
  };

  parts.push(Buffer.alloc(128, 0));
  parts.push(Buffer.from(opts.magic ?? 'DICM', 'ascii'));
  if (!opts.omitTs) {
    parts.push(elemShort(0x0002, 0x0010, 'UI', Buffer.from(opts.ts ?? '1.2.840.10008.1.2.1', 'ascii')));
  }
  if (opts.extraElem) {
    parts.push(opts.extraElem);
  }
  parts.push(elemShort(0x0028, 0x0010, 'US', pushU16(rows)));
  parts.push(elemShort(0x0028, 0x0011, 'US', pushU16(cols)));
  parts.push(elemShort(0x0028, 0x0100, 'US', pushU16(opts.bitsAllocated ?? 16)));
  parts.push(elemShort(0x0028, 0x0103, 'US', pushU16(opts.pixelRep ?? 0)));
  parts.push(elemShort(0x0028, 0x1050, 'DS', Buffer.from(opts.wcStr ?? String(wc), 'ascii')));
  parts.push(elemShort(0x0028, 0x1051, 'DS', Buffer.from(opts.wwStr ?? String(ww), 'ascii')));
  parts.push(elemShort(0x0028, 0x1052, 'DS', Buffer.from(opts.riStr ?? String(intercept), 'ascii')));
  parts.push(elemShort(0x0028, 0x1053, 'DS', Buffer.from(opts.rsStr ?? String(slope), 'ascii')));

  if (!opts.omitPixels) {
    const px = Buffer.allocUnsafe(rows * cols * 2);
    for (let i = 0; i < rows * cols; i++) {
      const hu = -1024 + ((i * 17) % 2524);
      px.writeUInt16LE(Math.max(0, Math.min(65535, Math.round(hu - intercept))), i * 2);
    }
    parts.push(elemLong(0x7FE0, 0x0010, 'OW', px, opts.pixelLenOverride ?? null));
  }
  return Buffer.concat(parts);
}

function f16ToF32(h) {
  const s = (h & 0x8000) ? -1 : 1;
  const e = (h >> 10) & 0x1F;
  const f = h & 0x3FF;
  if (e === 0) return s * (f / 1024) * Math.pow(2, -14);
  if (e === 31) return f ? NaN : s * Infinity;
  return s * (1 + f / 1024) * Math.pow(2, e - 15);
}

async function runTier1(wasmBytes, parseJs) {
  const sources = JSON.parse(fs.readFileSync(SOURCES_JSON, 'utf8'));
  const ex = await instantiateBlood(wasmBytes);
  const results = [];

  for (const rec of sources.files) {
    const abs = path.join(ROOT, rec.file);
    const bytes = fs.readFileSync(abs);
    const inPtr = ex.blood_alloc(Math.max(bytes.length, 64), 16) >>> 0;
    const metaPtr = ex.blood_alloc(32, 16) >>> 0;
    const outCap = Math.max(rec.rows * rec.cols, 64);
    const outU8Ptr = ex.blood_alloc(outCap, 16) >>> 0;
    const outF16Ptr = ex.blood_alloc(outCap * 2, 16) >>> 0;
    const outRgbaPtr = ex.blood_alloc(outCap * 4, 16) >>> 0;

    let wasmMetaRc = null;
    let wasmMeta = null;
    let wasmPackRc = null;
    let wasmF16Rc = null;
    let f16MaxHuErr = null;
    let wasmRgbaRc = null;
    let r8Diffs = null;
    let r8MaxDelta = null;
    let gDiffs = null;
    let gMaxDelta = null;
    let wasmTrap = null;
    let tParseUs = 0;

    try {
      new Uint8Array(ex.memory.buffer, inPtr, bytes.length).set(bytes);
      const t0 = performance.now();
      wasmMetaRc = ex.wasm_parse_slice_dims(inPtr, bytes.length, metaPtr, 8);
      tParseUs = (performance.now() - t0) * 1000;
      if (wasmMetaRc === 0) {
        const m = new Int32Array(ex.memory.buffer, metaPtr, 8);
        wasmMeta = {
          rows: m[0],
          cols: m[1],
          bits_allocated: m[2],
          pixel_representation: m[3],
          window_center: m[4] / 10,
          window_width: m[5] / 10,
          rescale_intercept: m[6] / 10,
          rescale_slope: m[7] / 1000,
        };
      }

      if (rec.truth && rec.truth.r8_ref_file) {
        const refR8 = fs.readFileSync(path.join(ROOT, rec.truth.r8_ref_file));
        wasmPackRc = ex.wasm_parse_and_pack_u8(inPtr, bytes.length, outU8Ptr, refR8.length);
        if (wasmPackRc === refR8.length) {
          const got = new Uint8Array(ex.memory.buffer, outU8Ptr, refR8.length);
          r8Diffs = 0; r8MaxDelta = 0;
          for (let i = 0; i < refR8.length; i++) {
            const d = Math.abs(got[i] - refR8[i]);
            if (d > 0) r8Diffs++;
            if (d > r8MaxDelta) r8MaxDelta = d;
          }
        }

        const refG = fs.readFileSync(path.join(ROOT, rec.truth.rgba_g_ref_file));
        if (typeof ex.wasm_parse_and_pack_f16 === 'function') {
          wasmF16Rc = ex.wasm_parse_and_pack_f16(inPtr, bytes.length, outF16Ptr, refR8.length * 2);
          if (wasmF16Rc === refR8.length) {
            const f16v = new Uint16Array(ex.memory.buffer, outF16Ptr, refR8.length);
            // Sample HU monotonicity / range sanity across min/max bounds
            let fMin = Infinity, fMax = -Infinity;
            for (let i = 0; i < refR8.length; i++) {
              const v = f16ToF32(f16v[i]);
              if (v < fMin) fMin = v;
              if (v > fMax) fMax = v;
            }
            const errMin = Math.abs(fMin - rec.truth.hu_min);
            const errMax = Math.abs(fMax - rec.truth.hu_max);
            f16MaxHuErr = Number(Math.max(errMin, errMax).toFixed(2));
          }
        }
        wasmRgbaRc = ex.wasm_parse_and_window_rgba(
          inPtr, bytes.length, rec.window_center, rec.window_width, outRgbaPtr, refG.length * 4
        );
        if (wasmRgbaRc === refG.length) {
          const got = new Uint8Array(ex.memory.buffer, outRgbaPtr, refG.length * 4);
          gDiffs = 0; gMaxDelta = 0;
          for (let i = 0; i < refG.length; i++) {
            const d = Math.abs(got[i * 4] - refG[i]);
            if (d > 0) gDiffs++;
            if (d > gMaxDelta) gMaxDelta = d;
          }
        }
      }
    } catch (err) {
      wasmTrap = String(err);
    } finally {
      if (!wasmTrap) {
        ex.blood_free(inPtr, Math.max(bytes.length, 64));
        ex.blood_free(metaPtr, 32);
        ex.blood_free(outU8Ptr, outCap);
        ex.blood_free(outF16Ptr, outCap * 2);
        ex.blood_free(outRgbaPtr, outCap * 4);
      }
    }

    // Also test JS fallback parser in web/main.js
    let jsOk = false;
    let jsErr = null;
    try {
      const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      const jsMeta = parseJs(ab);
      jsOk = jsMeta.rows === rec.rows && jsMeta.cols === rec.cols;
      if (!jsOk) jsErr = `dim_mismatch(${jsMeta.rows}x${jsMeta.cols} vs ${rec.rows}x${rec.cols})`;
    } catch (err) {
      jsErr = err.message;
    }

    // Identify metadata mismatches if Wasm succeeded
    const metaDiffs = [];
    if (wasmMeta) {
      if (wasmMeta.rows !== rec.rows) metaDiffs.push(`rows:${wasmMeta.rows}!=${rec.rows}`);
      if (wasmMeta.cols !== rec.cols) metaDiffs.push(`cols:${wasmMeta.cols}!=${rec.cols}`);
      if (wasmMeta.bits_allocated !== rec.bits_allocated) metaDiffs.push(`bits:${wasmMeta.bits_allocated}!=${rec.bits_allocated}`);
      if (wasmMeta.pixel_representation !== rec.pixel_representation) metaDiffs.push(`rep:${wasmMeta.pixel_representation}!=${rec.pixel_representation}`);
      if (Math.abs(wasmMeta.window_center - rec.window_center) > 0.2) metaDiffs.push(`wc:${wasmMeta.window_center}!=${rec.window_center}`);
      if (Math.abs(wasmMeta.window_width - rec.window_width) > 0.2) metaDiffs.push(`ww:${wasmMeta.window_width}!=${rec.window_width}`);
      if (Math.abs(wasmMeta.rescale_intercept - rec.rescale_intercept) > 0.2) metaDiffs.push(`ri:${wasmMeta.rescale_intercept}!=${rec.rescale_intercept}`);
      if (Math.abs(wasmMeta.rescale_slope - rec.rescale_slope) > 0.01) metaDiffs.push(`rs:${wasmMeta.rescale_slope}!=${rec.rescale_slope}`);
    }

    results.push({
      name: rec.name,
      file: rec.file,
      source_repo: rec.source_repo,
      ts: rec.transfer_syntax_uid,
      modality: rec.modality,
      dims: `${rec.rows}x${rec.cols}`,
      bits: `${rec.bits_allocated}/${rec.bits_stored}/${rec.high_bit}`,
      pixel_rep: rec.pixel_representation,
      photo: rec.photometric_interpretation,
      has_undef_sq: rec.has_undefined_sq_delim,
      sq_count: (rec.sq_tags || []).length,
      has_sci_ds: rec.has_scientific_ds,
      file_bytes: rec.file_bytes,
      wasm_meta_rc: wasmMetaRc,
      wasm_meta_status: wasmTrap ? `TRAP: ${wasmTrap}` : (ERR_NAMES[wasmMetaRc] ?? String(wasmMetaRc)),
      wasm_parse_us: Number(tParseUs.toFixed(1)),
      wasm_meta_diffs: metaDiffs,
      wasm_pack_rc: wasmPackRc,
      r8_diffs: r8Diffs,
      r8_max_delta: r8MaxDelta,
      wasm_f16_rc: wasmF16Rc,
      f16_max_hu_err: f16MaxHuErr,
      wasm_rgba_rc: wasmRgbaRc,
      rgba_g_diffs: gDiffs,
      rgba_g_max_delta: gMaxDelta,
      js_ok: jsOk,
      js_err: jsErr,
    });
  }

  return results;
}

async function runTier2(wasmBytes) {
  const ex = await instantiateBlood(wasmBytes);
  const memStartBytes = ex.memory.buffer.byteLength;

  // 2A: Clinical 512x512 volume stress (64 slices & 128 slices)
  const slice512 = buildSyntheticEvrleSlice(512, 512, 1.0, -1024.0, 400.0, 1800.0);
  const nPx = 512 * 512;
  const inPtr = ex.blood_alloc(slice512.length, 16) >>> 0;
  const outU8Ptr = ex.blood_alloc(nPx, 16) >>> 0;
  new Uint8Array(ex.memory.buffer, inPtr, slice512.length).set(slice512);

  // Warmup
  for (let i = 0; i < 4; i++) ex.wasm_parse_and_pack_u8(inPtr, slice512.length, outU8Ptr, nPx);

  const volBench = {};
  for (const numSlices of [64, 128]) {
    const t0 = performance.now();
    let okSlices = 0;
    for (let z = 0; z < numSlices; z++) {
      // Simulate real upload copy into linear memory each slice
      new Uint8Array(ex.memory.buffer, inPtr, slice512.length).set(slice512);
      const rc = ex.wasm_parse_and_pack_u8(inPtr, slice512.length, outU8Ptr, nPx);
      if (rc === nPx) okSlices++;
    }
    const totalMs = performance.now() - t0;
    const totalPxMB = (numSlices * nPx * 2) / (1024 * 1024);
    volBench[`512x512x${numSlices}`] = {
      slices_ok: okSlices,
      total_voxels: numSlices * nPx,
      pixel_payload_mb: Number(totalPxMB.toFixed(2)),
      total_ms: Number(totalMs.toFixed(2)),
      per_slice_ms: Number((totalMs / numSlices).toFixed(3)),
      throughput_mb_s: Number((totalPxMB / (totalMs / 1000)).toFixed(1)),
      wasm_mem_mb: Number((ex.memory.buffer.byteLength / (1024 * 1024)).toFixed(2)),
    };
  }
  ex.blood_free(inPtr, slice512.length);
  ex.blood_free(outU8Ptr, nPx);

  // 2B: 200-iteration 512x512 WL/WW -> RGBA latency percentiles
  const pxLen = nPx * 2;
  const rgbaLen = nPx * 4;
  const pxPtr = ex.blood_alloc(pxLen, 16) >>> 0;
  const rgbaPtr = ex.blood_alloc(rgbaLen, 16) >>> 0;
  const dv = new DataView(ex.memory.buffer, pxPtr, pxLen);
  for (let i = 0; i < nPx; i++) dv.setUint16(i * 2, (i * 17) % 4096, true);
  for (let i = 0; i < 10; i++) ex.wasm_map_window_rgba(pxPtr, pxLen, 0, 1.0, -1024.0, 400.0, 1800.0, rgbaPtr, rgbaLen);
  const rgbaUs = [];
  for (let i = 0; i < 200; i++) {
    const wc = -600 + (i % 10) * 120;
    const t0 = performance.now();
    ex.wasm_map_window_rgba(pxPtr, pxLen, 0, 1.0, -1024.0, wc, 1800.0, rgbaPtr, rgbaLen);
    rgbaUs.push((performance.now() - t0) * 1000);
  }
  rgbaUs.sort((a, b) => a - b);
  ex.blood_free(pxPtr, pxLen);
  ex.blood_free(rgbaPtr, rgbaLen);

  const rgbaPercentiles = {
    iterations: 200,
    min_us: Number(rgbaUs[0].toFixed(1)),
    p50_us: Number(pct(rgbaUs, 0.50).toFixed(1)),
    p95_us: Number(pct(rgbaUs, 0.95).toFixed(1)),
    p99_us: Number(pct(rgbaUs, 0.99).toFixed(1)),
    max_us: Number(rgbaUs[rgbaUs.length - 1].toFixed(1)),
    max_2d_fps_at_p50: Number((1e6 / pct(rgbaUs, 0.50)).toFixed(0)),
  };

  // 2C: 1,000-cycle allocator churn + large-buffer growth test
  const memBeforeChurn = ex.memory.buffer.byteLength;
  const sizes = [64, 256, 1024, 8824, 65536, 524288, 1048576, 4194304];
  let allocFailures = 0;
  for (let i = 0; i < 1000; i++) {
    const sz = sizes[i % sizes.length];
    const p = ex.blood_alloc(sz, 16) >>> 0;
    if (!p) { allocFailures++; continue; }
    new Uint8Array(ex.memory.buffer, p, 1)[0] = i & 0xFF;
    ex.blood_free(p, sz);
  }
  const memAfterChurn = ex.memory.buffer.byteLength;

  // 2D: Adversarial / malformed DICOM battery (zero-trap guarantee)
  const cases = [];
  const baseGood = buildSyntheticEvrleSlice(16, 16);
  // Truncations across critical offsets
  for (const cut of [0, 1, 64, 127, 128, 131, 132, 135, 136, 140, 150, 180, 220, baseGood.length - 1, baseGood.length - 16, baseGood.length - 128]) {
    cases.push({ label: `truncate_${cut}`, buf: baseGood.subarray(0, cut) });
  }
  // Bad magic & malformed tags
  cases.push({ label: 'bad_magic', buf: buildSyntheticEvrleSlice(16, 16, 1, -1024, 400, 1800, { magic: 'NOPE' }) });
  cases.push({ label: 'implicit_vr_ts', buf: buildSyntheticEvrleSlice(16, 16, 1, -1024, 400, 1800, { ts: '1.2.840.10008.1.2' }) });
  cases.push({ label: 'jpeg2000_ts', buf: buildSyntheticEvrleSlice(16, 16, 1, -1024, 400, 1800, { ts: '1.2.840.10008.1.2.4.90' }) });
  cases.push({ label: 'explicit_be_ts', buf: buildSyntheticEvrleSlice(16, 16, 1, -1024, 400, 1800, { ts: '1.2.840.10008.1.2.2' }) });
  cases.push({ label: 'rows_0', buf: buildSyntheticEvrleSlice(0, 16) });
  cases.push({ label: 'rows_15', buf: buildSyntheticEvrleSlice(15, 16) });
  cases.push({ label: 'rows_4096_oom_guard', buf: buildSyntheticEvrleSlice(4096, 16, 1, -1024, 400, 1800, { omitPixels: true }) });
  cases.push({ label: 'bits_32', buf: buildSyntheticEvrleSlice(16, 16, 1, -1024, 400, 1800, { bitsAllocated: 32 }) });
  cases.push({ label: 'bits_12', buf: buildSyntheticEvrleSlice(16, 16, 1, -1024, 400, 1800, { bitsAllocated: 12 }) });
  cases.push({ label: 'missing_pixels', buf: buildSyntheticEvrleSlice(16, 16, 1, -1024, 400, 1800, { omitPixels: true }) });
  cases.push({ label: 'len_0xFFFFFFFF_px', buf: buildSyntheticEvrleSlice(16, 16, 1, -1024, 400, 1800, { pixelLenOverride: 0xFFFFFFFF }) });
  cases.push({ label: 'len_0x7FFFFFFF_px', buf: buildSyntheticEvrleSlice(16, 16, 1, -1024, 400, 1800, { pixelLenOverride: 0x7FFFFFFF }) });
  cases.push({ label: 'len_0xFFFFFFFE_px', buf: buildSyntheticEvrleSlice(16, 16, 1, -1024, 400, 1800, { pixelLenOverride: 0xFFFFFFFE }) });
  cases.push({ label: 'ww_zero', buf: buildSyntheticEvrleSlice(16, 16, 1, -1024, 400, 0, { wwStr: '0' }) });
  cases.push({ label: 'ww_negative', buf: buildSyntheticEvrleSlice(16, 16, 1, -1024, 400, -100, { wwStr: '-100' }) });
  cases.push({ label: 'slope_zero', buf: buildSyntheticEvrleSlice(16, 16, 0, -1024, 400, 1800, { rsStr: '0' }) });
  cases.push({ label: 'sci_notation_ds', buf: buildSyntheticEvrleSlice(16, 16, 1, -1024, 400, 1800, { wcStr: '4.0e2', wwStr: '1.8e3', riStr: '-1.024e3', rsStr: '1.0e0' }) });
  cases.push({ label: 'multi_val_ds', buf: buildSyntheticEvrleSlice(16, 16, 1, -1024, 400, 1800, { wcStr: '400\\40', wwStr: '1800\\400' }) });
  cases.push({ label: 'garbage_ds', buf: buildSyntheticEvrleSlice(16, 16, 1, -1024, 400, 1800, { wcStr: 'abc', wwStr: 'NaN', riStr: '---', rsStr: '+++' }) });

  // Synthetic SQ with undefined length (real scanner pattern!)
  const undefSq = Buffer.from([
    0x08, 0x00, 0x11, 0x11, 0x53, 0x51, 0x00, 0x00, 0xFF, 0xFF, 0xFF, 0xFF,
    0xFE, 0xFF, 0x00, 0xE0, 0x00, 0x00, 0x00, 0x00,
    0xFE, 0xFF, 0xDD, 0xE0, 0x00, 0x00, 0x00, 0x00,
  ]);
  cases.push({ label: 'undefined_length_SQ_metadata', buf: buildSyntheticEvrleSlice(16, 16, 1, -1024, 400, 1800, { extraElem: undefSq }) });

  // MONOCHROME2 vs MONOCHROME1 (no tag parsing difference today -> parity gap check)
  // Plus 180 deterministic random mutations
  let seed = 0x12345678;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed; };
  for (let i = 0; i < 180; i++) {
    const mut = Buffer.from(baseGood);
    const flips = 1 + (rand() % 6);
    for (let f = 0; f < flips; f++) {
      const idx = rand() % mut.length;
      mut[idx] = rand() & 0xFF;
    }
    cases.push({ label: `mut_${i}`, buf: mut });
  }

  let advTraps = 0;
  const trapDetails = [];
  const namedFindings = {};
  for (const c of cases) {
    let rc;
    let trapped = false;
    let msg = '';
    const inst = await instantiateBlood(wasmBytes);
    const sz = Math.max(c.buf.length, 64);
    const p = inst.blood_alloc(sz, 16) >>> 0;
    const mp = inst.blood_alloc(32, 16) >>> 0;
    try {
      if (c.buf.length > 0) new Uint8Array(inst.memory.buffer, p, c.buf.length).set(c.buf);
      rc = inst.wasm_parse_slice_dims(p, c.buf.length, mp, 8);
      if (c.label === 'sci_notation_ds' && rc === 0) {
        const m = Array.from(new Int32Array(inst.memory.buffer, mp, 8));
        msg = `parsed_as: wc=${m[4]/10}, ww=${m[5]/10}, ri=${m[6]/10}, rs=${m[7]/1000}`;
      } else if (c.label === 'multi_val_ds' && rc === 0) {
        const m = Array.from(new Int32Array(inst.memory.buffer, mp, 8));
        msg = `parsed_as: wc=${m[4]/10}, ww=${m[5]/10}`;
      } else if (c.label === 'garbage_ds' && rc === 0) {
        const m = Array.from(new Int32Array(inst.memory.buffer, mp, 8));
        msg = `parsed_as: wc=${m[4]/10}, ww=${m[5]/10}, ri=${m[6]/10}, rs=${m[7]/1000}`;
      } else if (c.label === 'ww_zero' && rc === 0 || c.label === 'ww_negative' && rc === 0) {
        const m = Array.from(new Int32Array(inst.memory.buffer, mp, 8));
        msg = `parsed_as: ww=${m[5]/10}`;
      }
    } catch (err) {
      trapped = true;
      advTraps++;
      msg = String(err);
      trapDetails.push({ label: c.label, error: msg });
    }
    if (!c.label.startsWith('mut_')) {
      namedFindings[c.label] = trapped ? `TRAP: ${msg}` : `${ERR_NAMES[rc] ?? rc}${msg ? ` (${msg})` : ''}`;
    }
  }

  return {
    wasm_mem_start_bytes: memStartBytes,
    volume_stress: volBench,
    rgba_512_percentiles: rgbaPercentiles,
    allocator_churn_1000: {
      alloc_failures: allocFailures,
      mem_before_mb: Number((memBeforeChurn / (1024 * 1024)).toFixed(2)),
      mem_after_mb: Number((memAfterChurn / (1024 * 1024)).toFixed(2)),
      grew_by_mb: Number(((memAfterChurn - memBeforeChurn) / (1024 * 1024)).toFixed(2)),
    },
    adversarial_battery: {
      total_cases: cases.length,
      traps: advTraps,
      trap_details: trapDetails,
      named_findings: namedFindings,
    },
  };
}

async function main() {
  const wasmBytes = fs.readFileSync(WASM_PATH);
  const parseJs = loadJsParserFromMain();
  const tier1 = await runTier1(wasmBytes, parseJs);
  const tier2 = await runTier2(wasmBytes);

  const report = {
    timestamp_utc: new Date().toISOString(),
    wasm_path: 'web/blood_dicom.wasm',
    wasm_bytes: wasmBytes.length,
    tier1_opensource_corpus: tier1,
    tier2_scale_and_adversarial: tier2,
  };
  fs.writeFileSync(OUT_JSON, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => { console.error(err); process.exit(1); });
