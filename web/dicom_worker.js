// Dedicated ES Module Web Worker for off-thread Blood-Wasm DICOM parsing,
// r16float + r8unorm volume packing, and 8x8x8 min-max ESS brick generation.

const LONG_VRS = new Set([
  'OB', 'OD', 'OF', 'OL', 'OV', 'OW', 'SQ', 'SV', 'UC', 'UN', 'UR', 'UT', 'UV',
]);

let wasmReady = null;

async function getWasm() {
  if (wasmReady) return wasmReady;
  wasmReady = (async () => {
    const resp = await fetch('./blood_dicom.wasm');
    if (!resp.ok) return null;
    let res;
    try {
      res = await WebAssembly.instantiateStreaming(resp.clone(), {});
    } catch {
      res = await WebAssembly.instantiate(await resp.arrayBuffer(), {});
    }
    const ex = res.instance.exports;
    if (!ex || !ex.memory || typeof ex.blood_alloc !== 'function') return null;
    if (typeof ex.__wasm_call_ctors === 'function') ex.__wasm_call_ctors();
    return ex;
  })().catch(() => null);
  return wasmReady;
}

function readAscii(bytes, start, end) {
  let out = '';
  for (let i = start; i < end; i++) {
    const ch = bytes[i];
    if (ch === 0) break;
    out += String.fromCharCode(ch);
  }
  return out.trim();
}

function parseFirstDs(bytes, start, end, fallback) {
  const txt = readAscii(bytes, start, end).split('\\')[0];
  const n = Number.parseFloat(txt);
  return Number.isFinite(n) ? n : fallback;
}

function skipUndefinedSq(bytes, dv, start, implicitVr) {
  let pos = start;
  let depth = 1;
  const maxDepth = 16;
  while (pos + 8 <= bytes.byteLength) {
    const g = dv.getUint16(pos, true);
    const e = dv.getUint16(pos + 2, true);
    if (g === 0xFFFE) {
      if (e === 0xE000) {
        const itemLen = dv.getUint32(pos + 4, true);
        pos += 8;
        if (itemLen !== 0xFFFFFFFF) {
          if (itemLen > bytes.byteLength - pos) break;
          pos += itemLen;
        }
      } else if (e === 0xE00D) {
        pos += 8;
      } else if (e === 0xE0DD) {
        pos += 8;
        depth--;
        if (depth === 0) return pos;
      } else {
        break;
      }
    } else if (implicitVr) {
      const elen = dv.getUint32(pos + 4, true);
      const vstart = pos + 8;
      if (elen === 0xFFFFFFFF) {
        if (depth >= maxDepth) break;
        depth++;
        pos = vstart;
      } else {
        if (elen > bytes.byteLength - vstart) break;
        pos = vstart + elen;
      }
    } else {
      const vr = String.fromCharCode(bytes[pos + 4], bytes[pos + 5]);
      let elen = 0;
      let vstart = 0;
      if (LONG_VRS.has(vr)) {
        if (pos + 12 > bytes.byteLength) break;
        elen = dv.getUint32(pos + 8, true);
        vstart = pos + 12;
      } else {
        elen = dv.getUint16(pos + 6, true);
        vstart = pos + 8;
      }
      if (elen === 0xFFFFFFFF) {
        if ((vr === 'SQ' || vr === 'UN') && depth < maxDepth) {
          depth++;
          pos = vstart;
        } else {
          break;
        }
      } else {
        if (elen > bytes.byteLength - vstart) break;
        pos = vstart + elen;
      }
    }
  }
  throw new Error('Truncated or invalid undefined-length SQ sequence');
}

function parseDicomSlice(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  if (bytes.byteLength < 136) throw new Error('DICOM buffer too short (<136 bytes)');
  if (String.fromCharCode(bytes[128], bytes[129], bytes[130], bytes[131]) !== 'DICM') {
    throw new Error('Missing DICM magic at offset 128');
  }
  const dv = new DataView(arrayBuffer);
  let rows = 0, cols = 0, bitsAllocated = 16, bitsStored = 0, highBit = 0, sawHighBit = false;
  let pixelRep = 0, isMonochrome1 = false, samplesPerPixel = 1, numFrames = 1;
  let windowCenter = 400, windowWidth = 1800, rescaleIntercept = 0, rescaleSlope = 1;
  let hasWindowTags = false;
  let pixelSpacingRow = 1.0, pixelSpacingCol = 1.0, sliceThickness = 1.0, gantryTilt = 0;
  let instanceNumber = 0, sliceZ = null, ipp = null, iop = null, seriesUid = '';
  let transferSyntax = '', isImplicitVr = false;
  let pixelOffset = 0, pixelBytes = 0;

  let pos = 132;
  while (pos + 8 <= bytes.byteLength) {
    const group = dv.getUint16(pos, true);
    const elem = dv.getUint16(pos + 2, true);
    const useImplicit = group > 2 && isImplicitVr;
    let vr = '', length = 0, valStart = 0;
    if (useImplicit) {
      length = dv.getUint32(pos + 4, true);
      valStart = pos + 8;
    } else {
      vr = String.fromCharCode(bytes[pos + 4], bytes[pos + 5]);
      if (LONG_VRS.has(vr)) {
        if (pos + 12 > bytes.byteLength) break;
        length = dv.getUint32(pos + 8, true);
        valStart = pos + 12;
      } else {
        length = dv.getUint16(pos + 6, true);
        valStart = pos + 8;
      }
    }

    if (length === 0xFFFFFFFF) {
      if (group === 0x7FE0 && elem === 0x0010) {
        throw new Error('Compressed / undefined-length PixelData not supported');
      }
      if (useImplicit || vr === 'SQ' || vr === 'UN') {
        pos = skipUndefinedSq(bytes, dv, valStart, useImplicit);
        continue;
      }
      throw new Error('Unsupported undefined-length element');
    }
    const valEnd = valStart + length;
    if (valEnd > bytes.byteLength) break;

    if (group === 0x0002 && elem === 0x0010) {
      transferSyntax = readAscii(bytes, valStart, valEnd);
      if (transferSyntax === '1.2.840.10008.1.2.1') isImplicitVr = false;
      else if (transferSyntax === '1.2.840.10008.1.2') isImplicitVr = true;
      else throw new Error(`Unsupported Transfer Syntax UID: ${transferSyntax}`);
    } else if (group === 0x0018 && elem === 0x0050) {
      const st = parseFirstDs(bytes, valStart, valEnd, sliceThickness);
      if (st > 0) sliceThickness = st;
    } else if (group === 0x0018 && elem === 0x1120) {
      gantryTilt = parseFirstDs(bytes, valStart, valEnd, 0);
    } else if (group === 0x0020 && elem === 0x000E) {
      seriesUid = readAscii(bytes, valStart, valEnd);
    } else if (group === 0x0020 && elem === 0x0013) {
      instanceNumber = Number.parseInt(readAscii(bytes, valStart, valEnd), 10) || 0;
    } else if (group === 0x0020 && elem === 0x0032) {
      const parts = readAscii(bytes, valStart, valEnd).split('\\').map((v) => Number.parseFloat(v));
      if (parts.length >= 3 && parts.slice(0, 3).every((v) => Number.isFinite(v))) {
        ipp = parts.slice(0, 3);
        sliceZ = ipp[2];
      }
    } else if (group === 0x0020 && elem === 0x0037) {
      const parts = readAscii(bytes, valStart, valEnd).split('\\').map((v) => Number.parseFloat(v));
      if (parts.length >= 6 && parts.slice(0, 6).every((v) => Number.isFinite(v))) {
        iop = parts.slice(0, 6);
      }
    } else if (group === 0x0028 && elem === 0x0002 && length >= 2) {
      samplesPerPixel = dv.getUint16(valStart, true);
      if (samplesPerPixel !== 1) {
        throw new Error(`Unsupported photometric / SamplesPerPixel: ${samplesPerPixel}`);
      }
    } else if (group === 0x0028 && elem === 0x0004) {
      const photo = readAscii(bytes, valStart, valEnd);
      if (photo === 'MONOCHROME1') isMonochrome1 = true;
      else if (photo === 'MONOCHROME2') isMonochrome1 = false;
      else throw new Error(`Unsupported PhotometricInterpretation: ${photo}`);
    } else if (group === 0x0028 && elem === 0x0008) {
      const nf = Number.parseInt(readAscii(bytes, valStart, valEnd), 10);
      if (Number.isFinite(nf) && nf >= 1) numFrames = Math.min(4096, nf);
    } else if (group === 0x0028 && elem === 0x0010 && length >= 2) {
      rows = dv.getUint16(valStart, true);
    } else if (group === 0x0028 && elem === 0x0011 && length >= 2) {
      cols = dv.getUint16(valStart, true);
    } else if (group === 0x0028 && elem === 0x0030) {
      const parts = readAscii(bytes, valStart, valEnd).split('\\');
      const r = Number.parseFloat(parts[0]);
      const c = Number.parseFloat(parts[1] ?? parts[0]);
      if (Number.isFinite(r) && r > 0) pixelSpacingRow = r;
      if (Number.isFinite(c) && c > 0) pixelSpacingCol = c;
    } else if (group === 0x0028 && elem === 0x0100 && length >= 2) {
      bitsAllocated = dv.getUint16(valStart, true);
    } else if (group === 0x0028 && elem === 0x0101 && length >= 2) {
      bitsStored = dv.getUint16(valStart, true);
    } else if (group === 0x0028 && elem === 0x0102 && length >= 2) {
      highBit = dv.getUint16(valStart, true);
      sawHighBit = true;
    } else if (group === 0x0028 && elem === 0x0103 && length >= 2) {
      pixelRep = dv.getUint16(valStart, true);
    } else if (group === 0x0028 && elem === 0x1050) {
      windowCenter = parseFirstDs(bytes, valStart, valEnd, windowCenter);
      hasWindowTags = true;
    } else if (group === 0x0028 && elem === 0x1051) {
      windowWidth = Math.max(1, parseFirstDs(bytes, valStart, valEnd, windowWidth));
      hasWindowTags = true;
    } else if (group === 0x0028 && elem === 0x1052) {
      rescaleIntercept = parseFirstDs(bytes, valStart, valEnd, rescaleIntercept);
    } else if (group === 0x0028 && elem === 0x1053) {
      const s = parseFirstDs(bytes, valStart, valEnd, rescaleSlope);
      rescaleSlope = s !== 0 ? s : 1;
    } else if (group === 0x7FE0 && elem === 0x0010) {
      pixelOffset = valStart;
      pixelBytes = length;
      break;
    }
    pos = valEnd;
  }

  if (rows < 16 || cols < 16 || rows > 2048 || cols > 2048 || pixelBytes === 0) {
    throw new Error('Invalid DICOM dimensions or missing PixelData (7FE0,0010)');
  }
  if (bitsAllocated !== 8 && bitsAllocated !== 16) {
    throw new Error(`Unsupported BitsAllocated: ${bitsAllocated}`);
  }
  const bytesPerPx = bitsAllocated === 16 ? 2 : 1;
  const requiredBytes = rows * cols * bytesPerPx * numFrames;
  if (pixelBytes < requiredBytes) {
    throw new Error(`Truncated PixelData: got ${pixelBytes}, need ${requiredBytes}`);
  }
  const effStored = (bitsStored > 0 && bitsStored <= bitsAllocated) ? bitsStored : bitsAllocated;
  const effHighBit = (sawHighBit && highBit < bitsAllocated) ? highBit : effStored - 1;
  return {
    rows, cols, bitsAllocated, bitsStored: effStored, highBit: effHighBit,
    pixelRep, isMonochrome1, numFrames, windowCenter, windowWidth, hasWindowTags,
    rescaleIntercept, rescaleSlope, pixelSpacingRow, pixelSpacingCol, sliceThickness,
    gantryTilt, instanceNumber, sliceZ, ipp, iop, seriesUid, transferSyntax,
    rawPixels: new Uint8Array(arrayBuffer.slice(pixelOffset, pixelOffset + requiredBytes)),
  };
}

function normalDot(ipp, normal) {
  if (!ipp || !normal) return null;
  return ipp[0] * normal[0] + ipp[1] * normal[1] + ipp[2] * normal[2];
}

function computeAutoWindow(huVol) {
  const step = Math.max(1, Math.floor(huVol.length / 65536));
  const n = Math.ceil(huVol.length / step);
  const sample = new Int16Array(n);
  for (let i = 0, j = 0; j < n && i < huVol.length; i += step, j++) sample[j] = huVol[i];
  sample.sort();
  const p2 = sample[Math.floor((n - 1) * 0.02)];
  const p98 = sample[Math.floor((n - 1) * 0.98)];
  return {
    wc: Math.round((p2 + p98) / 2),
    ww: Math.max(1, Math.round(p98 - p2)),
  };
}

function buildMinMaxBricks(u8, w, h, d, brick = 8) {
  const bw = Math.max(1, Math.ceil(w / brick));
  const bh = Math.max(1, Math.ceil(h / brick));
  const bd = Math.max(1, Math.ceil(d / brick));
  const out = new Uint8Array(bw * bh * bd * 2); // RG8UNORM: [minNorm, maxNorm]
  for (let bz = 0; bz < bd; bz++) {
    const z0 = bz * brick;
    const z1 = Math.min(d, z0 + brick);
    for (let by = 0; by < bh; by++) {
      const y0 = by * brick;
      const y1 = Math.min(h, y0 + brick);
      for (let bx = 0; bx < bw; bx++) {
        const x0 = bx * brick;
        const x1 = Math.min(w, x0 + brick);
        let mn = 255;
        let mx = 0;
        for (let z = z0; z < z1; z++) {
          const zBase = z * w * h;
          for (let y = y0; y < y1; y++) {
            const yBase = zBase + y * w;
            for (let x = x0; x < x1; x++) {
              const v = u8[yBase + x];
              if (v < mn) mn = v;
              if (v > mx) mx = v;
            }
          }
        }
        const p = (bz * bw * bh + by * bw + bx) * 2;
        out[p] = mn;
        out[p + 1] = mx;
      }
    }
  }
  return { essBytes: out, essDims: [bw, bh, bd] };
}

self.onmessage = async (ev) => {
  const { id, buffers, sourceLabel } = ev.data;
  try {
    const t0 = performance.now();
    const ex = await getWasm();
    const parsedPairs = [];
    let skippedCount = 0;
    let firstErr = null;
    for (const ab of buffers) {
      try {
        parsedPairs.push({ slice: parseDicomSlice(ab), ab });
      } catch (err) {
        skippedCount++;
        if (!firstErr) firstErr = err;
      }
    }
    if (!parsedPairs.length) {
      throw firstErr || new Error('No valid uncompressed monochrome DICOM slices found');
    }

    // Group by SeriesInstanceUID + dimensions and auto-select the largest series
    const groups = new Map();
    for (const p of parsedPairs) {
      const key = `${p.slice.seriesUid || 'default'}|${p.slice.cols}x${p.slice.rows}`;
      let g = groups.get(key);
      if (!g) {
        g = { items: [], totalFrames: 0 };
        groups.set(key, g);
      }
      g.items.push(p);
      g.totalFrames += p.slice.numFrames;
    }
    let bestGroup = null;
    for (const g of groups.values()) {
      if (!bestGroup || g.totalFrames > bestGroup.totalFrames) bestGroup = g;
    }
    const matching = bestGroup.items;

    // 3D normal-vector slice sorting: dot(IPP, cross(rowCos, colCos))
    const refIop = matching.find((p) => p.slice.iop && p.slice.iop.length >= 6)?.slice.iop || null;
    let sliceNormal = null;
    if (refIop) {
      const [rx, ry, rz, cx, cy, cz] = refIop;
      sliceNormal = [ry * cz - rz * cy, rz * cx - rx * cz, rx * cy - ry * cx];
    }
    matching.sort((a, b) => {
      const na = normalDot(a.slice.ipp, sliceNormal);
      const nb = normalDot(b.slice.ipp, sliceNormal);
      if (na !== null && nb !== null && Math.abs(na - nb) > 1e-4) return na - nb;
      if (a.slice.sliceZ !== null && b.slice.sliceZ !== null && a.slice.sliceZ !== b.slice.sliceZ) {
        return a.slice.sliceZ - b.slice.sliceZ;
      }
      return a.slice.instanceNumber - b.slice.instanceNumber;
    });

    // Check gantry tilt (preserving sign for WGSL shear correction) and Z-spacing uniformity
    let maxTilt = 0;
    let gantryTiltDeg = 0;
    const coords = [];
    for (const p of matching) {
      const tRaw = p.slice.gantryTilt || 0;
      const t = Math.abs(tRaw);
      if (t > maxTilt) {
        maxTilt = t;
        gantryTiltDeg = tRaw;
      }
      const nCoord = normalDot(p.slice.ipp, sliceNormal);
      if (nCoord !== null) coords.push(nCoord);
      else if (p.slice.sliceZ !== null) coords.push(p.slice.sliceZ);
    }
    coords.sort((a, b) => a - b);
    const deltas = [];
    for (let i = 1; i < coords.length; i++) {
      const d = Math.abs(coords[i] - coords[i - 1]);
      if (d > 1e-4) deltas.push(d);
    }
    const dzRatio = deltas.length >= 2 ? Math.max(...deltas) / Math.min(...deltas) : 1.0;

    // Flatten multi-frame DICOMs into individual slice entries
    const entries = [];
    for (const p of matching) {
      const s = p.slice;
      const fbytes = s.rows * s.cols * (s.bitsAllocated === 16 ? 2 : 1);
      for (let f = 0; f < s.numFrames; f++) {
        const frameView = s.numFrames === 1
          ? s.rawPixels
          : s.rawPixels.slice(f * fbytes, (f + 1) * fbytes);
        entries.push({ slice: s, ab: p.ab, frameIdx: f, rawPixels: frameView });
      }
    }

    const width = entries[0].slice.cols;
    const height = entries[0].slice.rows;
    const depth = entries.length;
    const slicePx = width * height;
    const u8 = new Uint8Array(slicePx * depth);
    const f16 = new Uint16Array(slicePx * depth);
    const huVol = new Int16Array(slicePx * depth);
    const rawSliceBytes = new Array(depth);
    const rescaleSlopes = new Float32Array(depth);
    const rescaleIntercepts = new Float32Array(depth);

    const hasFramePack = ex && typeof ex.wasm_parse_frame_pack === 'function';
    const hasF16 = ex && typeof ex.wasm_parse_and_pack_f16 === 'function';
    const hasU8 = ex && typeof ex.wasm_parse_and_pack_u8 === 'function';
    let inPtr = 0, inCap = 0, u8Ptr = 0, f16Ptr = 0, lastAb = null;
    if (hasU8 || hasFramePack) u8Ptr = ex.blood_alloc(slicePx, 16) >>> 0;
    if (hasF16 || hasFramePack) f16Ptr = ex.blood_alloc(slicePx * 2, 16) >>> 0;

    let wasmPacked = 0;
    for (let zi = 0; zi < depth; zi++) {
      const entry = entries[zi];
      const s = entry.slice;
      const ab = entry.ab;
      const frameIdx = entry.frameIdx;
      const base = zi * slicePx;
      rawSliceBytes[zi] = entry.rawPixels;
      rescaleSlopes[zi] = s.rescaleSlope;
      rescaleIntercepts[zi] = s.rescaleIntercept;

      let gotU8 = false;
      let gotF16 = false;
      if (ex && (hasU8 || hasF16 || hasFramePack) && (s.bitsAllocated === 16 || s.bitsAllocated === 8)) {
        if (ab !== lastAb) {
          if (ab.byteLength > inCap) {
            if (inPtr) ex.blood_free(inPtr, inCap);
            inCap = Math.max(ab.byteLength, 64);
            inPtr = ex.blood_alloc(inCap, 16) >>> 0;
          }
          new Uint8Array(ex.memory.buffer, inPtr, ab.byteLength).set(new Uint8Array(ab));
          lastAb = ab;
        }
        if (u8Ptr && (hasFramePack || (hasU8 && frameIdx === 0))) {
          const rc = hasFramePack
            ? ex.wasm_parse_frame_pack(inPtr, ab.byteLength, frameIdx, 0, u8Ptr, slicePx)
            : ex.wasm_parse_and_pack_u8(inPtr, ab.byteLength, u8Ptr, slicePx);
          if (rc === slicePx) {
            u8.set(new Uint8Array(ex.memory.buffer, u8Ptr, slicePx), base);
            gotU8 = true;
          }
        }
        if (f16Ptr && (hasFramePack || (hasF16 && frameIdx === 0))) {
          const rc = hasFramePack
            ? ex.wasm_parse_frame_pack(inPtr, ab.byteLength, frameIdx, 1, f16Ptr, slicePx * 2)
            : ex.wasm_parse_and_pack_f16(inPtr, ab.byteLength, f16Ptr, slicePx * 2);
          if (rc === slicePx) {
            f16.set(new Uint16Array(ex.memory.buffer, f16Ptr, slicePx), base);
            gotF16 = true;
          }
        }
        if (gotU8 || gotF16) wasmPacked++;
      }

      const rawPx = entry.rawPixels;
      const dv = new DataView(rawPx.buffer, rawPx.byteOffset, rawPx.byteLength);
      const is16 = s.bitsAllocated === 16;
      for (let i = 0; i < slicePx; i++) {
        let raw = 0;
        if (is16) {
          const off = i * 2;
          if (off + 2 <= rawPx.byteLength) {
            raw = dv.getUint16(off, true);
            if (s.bitsStored > 0 && s.bitsStored < 16) {
              const shift = Math.max(0, s.highBit + 1 - s.bitsStored);
              const mask = (1 << s.bitsStored) - 1;
              raw = (raw >> shift) & mask;
              if (s.pixelRep === 1 && (raw & (1 << (s.bitsStored - 1)))) {
                raw -= (1 << s.bitsStored);
              }
            } else if (s.pixelRep === 1 && raw >= 32768) {
              raw -= 65536;
            }
          }
        } else if (i < rawPx.byteLength) {
          raw = s.pixelRep === 1 ? dv.getInt8(i) : rawPx[i];
        }
        const hu = raw * s.rescaleSlope + s.rescaleIntercept;
        huVol[base + i] = Math.max(-32768, Math.min(32767, Math.round(hu)));
        if (!gotU8) u8[base + i] = Math.max(0, Math.min(255, Math.round(((hu + 1024) / 4095) * 255)));
      }
    }
    if (ex) {
      if (inPtr) ex.blood_free(inPtr, inCap);
      if (u8Ptr) ex.blood_free(u8Ptr, slicePx);
      if (f16Ptr) ex.blood_free(f16Ptr, slicePx * 2);
    }

    const first = matching[0].slice;
    const last = matching[matching.length - 1].slice;
    const spX = first.pixelSpacingCol || 1.0;
    const spY = first.pixelSpacingRow || 1.0;
    let spZ = first.sliceThickness || 1.0;
    if (deltas.length >= 1) {
      const midDelta = [...deltas].sort((a, b) => a - b)[Math.floor(deltas.length / 2)];
      if (midDelta > 0.05 && Number.isFinite(midDelta)) spZ = midDelta;
    } else if (matching.length > 1 && first.sliceZ !== null && last.sliceZ !== null) {
      const derivedZ = Math.abs(last.sliceZ - first.sliceZ) / (matching.length - 1);
      if (derivedZ > 0.05 && Number.isFinite(derivedZ)) spZ = derivedZ;
    }
    const physX = width * spX, physY = height * spY, physZ = depth * spZ;
    const maxPhys = Math.max(physX, physY, physZ, 1e-3);
    const boxHalfExt = [physX / (2 * maxPhys), physY / (2 * maxPhys), physZ / (2 * maxPhys)];
    const { essBytes, essDims } = buildMinMaxBricks(u8, width, height, depth, 8);
    const parseMs = performance.now() - t0;

    let defaultWc = first.windowCenter;
    let defaultWw = first.windowWidth;
    let autoWindowed = false;
    if (!first.hasWindowTags) {
      const aw = computeAutoWindow(huVol);
      defaultWc = aw.wc;
      defaultWw = aw.ww;
      autoWindowed = true;
    }

    const flags = [wasmPacked === depth ? 'Worker+Blood Wasm' : 'Worker'];
    if (maxTilt >= 1.0) flags.push(`${maxTilt.toFixed(1)}° tilt (WGSL un-sheared)`);
    if (dzRatio > 1.25) flags.push('non-uniform Z');
    if (skippedCount > 0) flags.push(`${skippedCount} skipped`);

    const transfers = [u8.buffer, huVol.buffer, essBytes.buffer, rescaleSlopes.buffer, rescaleIntercepts.buffer];
    const hasPackedF16 = wasmPacked === depth && (hasF16 || hasFramePack);
    if (hasPackedF16) transfers.push(f16.buffer);
    for (const arr of rawSliceBytes) transfers.push(arr.buffer);

    self.postMessage({
      id,
      ok: true,
      volume: {
        u8,
        f16: hasPackedF16 ? f16 : null,
        huVol,
        rawSliceBytes,
        rescaleSlopes,
        rescaleIntercepts,
        essBytes,
        essDims,
        pixelRep: first.pixelRep,
        bitsStored: first.bitsStored,
        highBit: first.highBit,
        isMonochrome1: first.isMonochrome1,
        rescaleSlope: first.rescaleSlope,
        rescaleIntercept: first.rescaleIntercept,
        bitsAllocated: first.bitsAllocated,
        pixelSpacingRow: spY,
        pixelSpacingCol: spX,
        gantryTiltDeg,
        boxHalfExt,
        width,
        height,
        depth,
        defaultWc,
        defaultWw,
        autoWindowed,
        sourceLabel: `${sourceLabel} · ${flags.join(' · ')}`,
        parseMs,
      },
    }, transfers);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err.message || String(err) });
  }
};
