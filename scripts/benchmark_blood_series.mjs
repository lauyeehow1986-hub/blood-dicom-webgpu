#!/usr/bin/env node
/**
 * Measure Blood-Wasm (`web/blood_dicom.wasm`) on the exact same real unseen
 * Philips clinical CT series & single/multi-frame DICOMs benchmarked against
 * local R `dicomtk` v0.6.0 and MicroDicom 2022.1.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const WASM_PATH = path.join(ROOT, 'web', 'blood_dicom.wasm');
const OUT_JSON = path.join(ROOT, 'loop', 'benchmark_blood_series.json');

function dirSizeMb(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) total += dirSizeMb(p);
    else total += fs.statSync(p).size / (1024 * 1024);
  }
  return total;
}

async function benchBlood() {
  const wasmBytes = fs.readFileSync(WASM_PATH);
  const gzBytes = zlib.gzipSync(wasmBytes, { level: 9 });
  const { instance } = await WebAssembly.instantiate(wasmBytes, {});
  const ex = instance.exports;
  if (ex.__wasm_call_ctors) ex.__wasm_call_ctors();

  const packSeries = (relDir, reps = 5) => {
    const absDir = path.join(ROOT, relDir);
    const files = fs.readdirSync(absDir)
      .filter((f) => f.toLowerCase().endsWith('.dcm'))
      .sort()
      .map((f) => ({ name: f, buf: fs.readFileSync(path.join(absDir, f)) }));
    const maxLen = Math.max(...files.map((f) => f.buf.length), 64);
    const maxPx = 512 * 512;
    const inPtr = ex.blood_alloc(maxLen, 16) >>> 0;
    const metaPtr = ex.blood_alloc(40, 16) >>> 0;
    const u8Ptr = ex.blood_alloc(maxPx, 16) >>> 0;
    const f16Ptr = ex.blood_alloc(maxPx * 2, 16) >>> 0;

    const runOnce = (includeF16) => {
      let ok = 0, skipped = 0, totalPxBytes = 0;
      const t0 = performance.now();
      for (const f of files) {
        new Uint8Array(ex.memory.buffer, inPtr, f.buf.length).set(f.buf);
        const mrc = ex.wasm_parse_slice_dims(inPtr, f.buf.length, metaPtr, 10);
        if (mrc !== 0) { skipped++; continue; }
        const m = new Int32Array(ex.memory.buffer, metaPtr, 10);
        const px = m[0] * m[1];
        const bpp = m[2] === 16 ? 2 : 1;
        const r8 = ex.wasm_parse_frame_pack(inPtr, f.buf.length, 0, 0, u8Ptr, px);
        if (r8 === px) {
          ok++;
          totalPxBytes += px * bpp;
          if (includeF16) ex.wasm_parse_frame_pack(inPtr, f.buf.length, 0, 1, f16Ptr, px * 2);
        } else {
          skipped++;
        }
      }
      return { ms: performance.now() - t0, ok, skipped, pxMb: totalPxBytes / (1024 * 1024) };
    };

    // warmup
    runOnce(false);
    const u8Times = [], bothTimes = [];
    let lastMeta = null;
    for (let i = 0; i < reps; i++) {
      const r = runOnce(false);
      u8Times.push(r.ms);
      lastMeta = r;
    }
    for (let i = 0; i < reps; i++) {
      bothTimes.push(runOnce(true).ms);
    }
    u8Times.sort((a, b) => a - b);
    bothTimes.sort((a, b) => a - b);
    ex.blood_free(inPtr, maxLen);
    ex.blood_free(metaPtr, 40);
    ex.blood_free(u8Ptr, maxPx);
    ex.blood_free(f16Ptr, maxPx * 2);

    const medU8 = u8Times[Math.floor(u8Times.length / 2)];
    const medBoth = bothTimes[Math.floor(bothTimes.length / 2)];
    return {
      series: relDir,
      files_total: files.length,
      slices_ok: lastMeta.ok,
      slices_skipped: lastMeta.skipped,
      pixel_mb: Number(lastMeta.pxMb.toFixed(2)),
      u8_median_ms: Number(medU8.toFixed(2)),
      u8_throughput_mb_s: Number((lastMeta.pxMb / (medU8 / 1000)).toFixed(1)),
      u8_and_f16_median_ms: Number(medBoth.toFixed(2)),
      wasm_mem_mb: Number((ex.memory.buffer.byteLength / (1024 * 1024)).toFixed(2)),
    };
  };

  const singleFile = (relFile) => {
    const buf = fs.readFileSync(path.join(ROOT, relFile));
    const inPtr = ex.blood_alloc(Math.max(buf.length, 64), 16) >>> 0;
    const metaPtr = ex.blood_alloc(40, 16) >>> 0;
    new Uint8Array(ex.memory.buffer, inPtr, buf.length).set(buf);
    const mrc = ex.wasm_parse_slice_dims(inPtr, buf.length, metaPtr, 10);
    let out = { file: path.basename(relFile), meta_rc: mrc };
    if (mrc === 0) {
      const m = new Int32Array(ex.memory.buffer, metaPtr, 10);
      const px = m[0] * m[1];
      const frames = m[8];
      const u8Ptr = ex.blood_alloc(px, 16) >>> 0;
      const t0 = performance.now();
      for (let f = 0; f < frames; f++) {
        ex.wasm_parse_frame_pack(inPtr, buf.length, f, 0, u8Ptr, px);
      }
      out = { ...out, dims: `${m[0]}x${m[1]}x${frames}`, total_ms: Number((performance.now() - t0).toFixed(2)), ok: true };
      ex.blood_free(u8Ptr, px);
    } else {
      out.ok = false;
    }
    ex.blood_free(inPtr, Math.max(buf.length, 64));
    ex.blood_free(metaPtr, 40);
    return out;
  };

  const microdicomDir = 'C:\\Users\\lauye\\Downloads\\microdicom-2022.1-x64';
  const result = {
    timestamp_utc: new Date().toISOString(),
    blood_wasm_raw_bytes: wasmBytes.length,
    blood_wasm_gzip_bytes: gzBytes.length,
    blood_wasm_gzip_kb: Number((gzBytes.length / 1024).toFixed(2)),
    microdicom_disk_mb: fs.existsSync(microdicomDir) ? Number(dirSizeMb(microdicomDir).toFixed(2)) : null,
    synthetic_48x64x64: packSeries('data/synthetic_thorax_ct', 10),
    philips_s2020: packSeries('data/unseen_ood/series/In_Philips_S21570_S2020', 5),
    philips_s3010_tilt: packSeries('data/unseen_ood/series/In_Philips_S21610_S3010', 5),
    singles: [
      singleFile('data/unseen_ood/single/dicomParser_CT1_UNC.explicit_little_endian.dcm'),
      singleFile('data/unseen_ood/single/dwv_unseen_gdcm-CR-MONO1-10-chest.dcm'),
      singleFile('data/unseen_ood/single/pydicom_unseen_eCT_Supplemental.dcm'),
      singleFile('data/unseen_ood/single/pydicom_unseen_emri_small.dcm'),
      singleFile('data/unseen_ood/single/dwv_unseen_multiframe-test1.dcm'),
      singleFile('data/unseen_ood/single/pydicom_unseen_693_J2KR.dcm'),
      singleFile('data/unseen_ood/single/pydicom_unseen_SC_rgb.dcm'),
    ],
  };
  fs.writeFileSync(OUT_JSON, JSON.stringify(result, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify(result, null, 2));
}

benchBlood().catch((e) => { console.error(e); process.exit(1); });
