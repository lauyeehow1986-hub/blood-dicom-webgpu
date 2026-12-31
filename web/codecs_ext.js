// External Browser Codec & Color Helper (NOT native Blood Wasm)
// Handles DICOM features intentionally kept outside the 6.79 KB pure-Blood core:
//   - RLE Lossless (1.2.840.10008.1.2.5) PackBits byte-plane decoder (JS)
//   - 8-bit JPEG Baseline/Extended (1.2.840.10008.1.2.4.50/.51) via browser createImageBitmap
//   - RGB (SamplesPerPixel=3, planar/interleaved) & PALETTE COLOR LUT -> 2D RGBA Canvas
//   - Explicit honest error messages for JPEG 2000 / JPEG-LS / HTJ2K (require OpenJPEG/CharLS Wasm)

const LONG_VRS = new Set([
  'OB', 'OD', 'OF', 'OL', 'OV', 'OW', 'SQ', 'SV', 'UC', 'UN', 'UR', 'UT', 'UV',
]);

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
  while (pos + 8 <= bytes.byteLength && depth > 0) {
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
      } else {
        break;
      }
    } else if (implicitVr) {
      const len = dv.getUint32(pos + 4, true);
      pos += 8;
      if (len === 0xFFFFFFFF) depth++;
      else {
        if (len > bytes.byteLength - pos) break;
        pos += len;
      }
    } else {
      const vr = String.fromCharCode(bytes[pos + 4], bytes[pos + 5]);
      const isLong = LONG_VRS.has(vr);
      if (isLong && pos + 12 > bytes.byteLength) break;
      const len = isLong ? dv.getUint32(pos + 8, true) : dv.getUint16(pos + 6, true);
      pos += isLong ? 12 : 8;
      if (len === 0xFFFFFFFF) depth++;
      else {
        if (len > bytes.byteLength - pos) break;
        pos += len;
      }
    }
  }
  return pos;
}

function extractEncapsulatedFragments(bytes, dv, start) {
  const fragments = [];
  let pos = start;
  let index = 0;
  while (pos + 8 <= bytes.byteLength) {
    const g = dv.getUint16(pos, true);
    const e = dv.getUint16(pos + 2, true);
    const len = dv.getUint32(pos + 4, true);
    pos += 8;
    if (g === 0xFFFE && e === 0xE0DD) break;
    if (g === 0xFFFE && e === 0xE000) {
      if (len > bytes.byteLength - pos) break;
      // Fragment 0 is the Basic Offset Table (BOT)
      if (index > 0 && len > 0) {
        fragments.push(bytes.subarray(pos, pos + len));
      }
      pos += len;
      index++;
    } else {
      break;
    }
  }
  return fragments;
}

function decodePackBitsSegment(src, dstLen) {
  const out = new Uint8Array(dstLen);
  let sp = 0;
  let dp = 0;
  while (sp < src.length && dp < dstLen) {
    const hdr = (src[sp++] << 24) >> 24; // signed int8
    if (hdr >= 0 && hdr <= 127) {
      const n = hdr + 1;
      for (let i = 0; i < n && sp < src.length && dp < dstLen; i++) {
        out[dp++] = src[sp++];
      }
    } else if (hdr >= -127 && hdr <= -1) {
      const n = 1 - hdr;
      if (sp >= src.length) break;
      const val = src[sp++];
      for (let i = 0; i < n && dp < dstLen; i++) {
        out[dp++] = val;
      }
    }
    // hdr === -128 is a NOP per DICOM PS3.5 Annex G
  }
  return out;
}

export function decodeDicomRleFrame(frameBytes, rows, cols, bitsAllocated, samplesPerPixel) {
  if (frameBytes.byteLength < 64) {
    throw new Error('RLE header too short (<64 bytes)');
  }
  const dv = new DataView(frameBytes.buffer, frameBytes.byteOffset, frameBytes.byteLength);
  const numSegments = dv.getUint32(0, true);
  const pxCount = rows * cols;
  const bytesPerSample = bitsAllocated === 16 ? 2 : 1;
  const expectedSegs = samplesPerPixel * bytesPerSample;
  if (numSegments < expectedSegs || numSegments > 15) {
    throw new Error(`Invalid RLE segment count: ${numSegments} (expected ${expectedSegs})`);
  }
  const offsets = [];
  for (let i = 0; i < numSegments; i++) {
    offsets.push(dv.getUint32((i + 1) * 4, true));
  }
  const segments = [];
  for (let i = 0; i < numSegments; i++) {
    const start = offsets[i];
    const end = i + 1 < numSegments ? offsets[i + 1] : frameBytes.byteLength;
    segments.push(decodePackBitsSegment(frameBytes.subarray(start, end), pxCount));
  }

  if (samplesPerPixel === 1 && bytesPerSample === 2) {
    // DICOM RLE stores 16-bit pixels MSB-plane first, then LSB-plane
    const out = new Uint8Array(pxCount * 2);
    const msb = segments[0];
    const lsb = segments[1];
    for (let i = 0; i < pxCount; i++) {
      out[i * 2] = lsb[i];
      out[i * 2 + 1] = msb[i];
    }
    return out;
  }
  if (samplesPerPixel === 3 && bytesPerSample === 1) {
    const out = new Uint8Array(pxCount * 3);
    for (let i = 0; i < pxCount; i++) {
      out[i * 3] = segments[0][i];
      out[i * 3 + 1] = segments[1][i];
      out[i * 3 + 2] = segments[2][i];
    }
    return out;
  }
  return segments[0];
}

function parsePaletteLut(bytes, dv, descOff, dataBytes, bitsAllocated) {
  const countRaw = descOff ? descOff[0] : 0;
  const count = countRaw === 0 ? 65536 : countRaw;
  const firstMapped = descOff ? descOff[1] : 0;
  const entryBits = descOff ? descOff[2] : bitsAllocated;
  const lut = new Uint8Array(count);
  const dView = new DataView(dataBytes.buffer, dataBytes.byteOffset, dataBytes.byteLength);
  if (entryBits === 16 && dataBytes.byteLength >= count * 2) {
    for (let i = 0; i < count; i++) lut[i] = dView.getUint16(i * 2, true) >> 8;
  } else if (dataBytes.byteLength >= count) {
    for (let i = 0; i < count; i++) lut[i] = dataBytes[i];
  } else {
    for (let i = 0; i < Math.min(count, dataBytes.byteLength); i++) lut[i] = dataBytes[i];
  }
  return { firstMapped, lut };
}

function parseExtHeader(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  if (bytes.byteLength < 136 || String.fromCharCode(bytes[128], bytes[129], bytes[130], bytes[131]) !== 'DICM') {
    throw new Error('Missing DICM magic at offset 128');
  }
  const dv = new DataView(arrayBuffer);
  let ts = '', isImplicit = false;
  let rows = 0, cols = 0, bitsAllocated = 8, bitsStored = 0, highBit = 0, sawHigh = false;
  let pixelRep = 0, samplesPerPixel = 1, planarConfig = 0, photo = 'MONOCHROME2';
  let slope = 1, intercept = 0, wc = 128, ww = 256, hasWindow = false;
  let spRow = 1, spCol = 1, gantryTilt = 0;
  let pixelOffset = 0, pixelBytes = 0, encapsulated = false, fragments = [];
  const palDesc = { r: null, g: null, b: null };
  const palData = { r: null, g: null, b: null };

  let pos = 132;
  while (pos + 8 <= bytes.byteLength) {
    const g = dv.getUint16(pos, true);
    const e = dv.getUint16(pos + 2, true);
    const useImp = g > 2 && isImplicit;
    let vr = '', len = 0, vStart = 0;
    if (useImp) {
      len = dv.getUint32(pos + 4, true);
      vStart = pos + 8;
    } else {
      vr = String.fromCharCode(bytes[pos + 4], bytes[pos + 5]);
      if (LONG_VRS.has(vr)) {
        if (pos + 12 > bytes.byteLength) break;
        len = dv.getUint32(pos + 8, true);
        vStart = pos + 12;
      } else {
        len = dv.getUint16(pos + 6, true);
        vStart = pos + 8;
      }
    }
    if (len === 0xFFFFFFFF) {
      if (g === 0x7FE0 && e === 0x0010) {
        encapsulated = true;
        fragments = extractEncapsulatedFragments(bytes, dv, vStart);
        break;
      }
      pos = skipUndefinedSq(bytes, dv, vStart, useImp);
      continue;
    }
    const vEnd = vStart + len;
    if (vEnd > bytes.byteLength) break;

    if (g === 0x0002 && e === 0x0010) {
      ts = readAscii(bytes, vStart, vEnd);
      isImplicit = ts === '1.2.840.10008.1.2';
    } else if (g === 0x0018 && e === 0x1120) {
      gantryTilt = parseFirstDs(bytes, vStart, vEnd, 0);
    } else if (g === 0x0028 && e === 0x0002 && len >= 2) {
      samplesPerPixel = dv.getUint16(vStart, true);
    } else if (g === 0x0028 && e === 0x0004) {
      photo = readAscii(bytes, vStart, vEnd);
    } else if (g === 0x0028 && e === 0x0006 && len >= 2) {
      planarConfig = dv.getUint16(vStart, true);
    } else if (g === 0x0028 && e === 0x0010 && len >= 2) {
      rows = dv.getUint16(vStart, true);
    } else if (g === 0x0028 && e === 0x0011 && len >= 2) {
      cols = dv.getUint16(vStart, true);
    } else if (g === 0x0028 && e === 0x0030) {
      const parts = readAscii(bytes, vStart, vEnd).split('\\');
      const r = Number.parseFloat(parts[0]);
      const c = Number.parseFloat(parts[1] ?? parts[0]);
      if (Number.isFinite(r) && r > 0) spRow = r;
      if (Number.isFinite(c) && c > 0) spCol = c;
    } else if (g === 0x0028 && e === 0x0100 && len >= 2) {
      bitsAllocated = dv.getUint16(vStart, true);
    } else if (g === 0x0028 && e === 0x0101 && len >= 2) {
      bitsStored = dv.getUint16(vStart, true);
    } else if (g === 0x0028 && e === 0x0102 && len >= 2) {
      highBit = dv.getUint16(vStart, true);
      sawHigh = true;
    } else if (g === 0x0028 && e === 0x0103 && len >= 2) {
      pixelRep = dv.getUint16(vStart, true);
    } else if (g === 0x0028 && e === 0x1050) {
      wc = parseFirstDs(bytes, vStart, vEnd, wc);
      hasWindow = true;
    } else if (g === 0x0028 && e === 0x1051) {
      ww = Math.max(1, parseFirstDs(bytes, vStart, vEnd, ww));
      hasWindow = true;
    } else if (g === 0x0028 && e === 0x1052) {
      intercept = parseFirstDs(bytes, vStart, vEnd, intercept);
    } else if (g === 0x0028 && e === 0x1053) {
      const s = parseFirstDs(bytes, vStart, vEnd, slope);
      slope = s !== 0 ? s : 1;
    } else if (g === 0x0028 && e === 0x1101 && len >= 6) {
      palDesc.r = [dv.getUint16(vStart, true), dv.getInt16(vStart + 2, true), dv.getUint16(vStart + 4, true)];
    } else if (g === 0x0028 && e === 0x1102 && len >= 6) {
      palDesc.g = [dv.getUint16(vStart, true), dv.getInt16(vStart + 2, true), dv.getUint16(vStart + 4, true)];
    } else if (g === 0x0028 && e === 0x1103 && len >= 6) {
      palDesc.b = [dv.getUint16(vStart, true), dv.getInt16(vStart + 2, true), dv.getUint16(vStart + 4, true)];
    } else if (g === 0x0028 && e === 0x1201) {
      palData.r = bytes.subarray(vStart, vEnd);
    } else if (g === 0x0028 && e === 0x1202) {
      palData.g = bytes.subarray(vStart, vEnd);
    } else if (g === 0x0028 && e === 0x1203) {
      palData.b = bytes.subarray(vStart, vEnd);
    } else if (g === 0x7FE0 && e === 0x0010) {
      pixelOffset = vStart;
      pixelBytes = len;
      break;
    }
    pos = vEnd;
  }

  return {
    ts, rows, cols, bitsAllocated,
    bitsStored: (bitsStored > 0 && bitsStored <= bitsAllocated) ? bitsStored : bitsAllocated,
    highBit: (sawHigh && highBit < bitsAllocated) ? highBit : Math.max(0, bitsAllocated - 1),
    pixelRep, samplesPerPixel, planarConfig, photo, slope, intercept, wc, ww, hasWindow,
    spRow, spCol, gantryTilt, encapsulated, fragments, palDesc, palData,
    rawPixels: encapsulated ? null : bytes.subarray(pixelOffset, pixelOffset + pixelBytes),
  };
}

const UNSUPPORTED_EXTERNAL = {
  '1.2.840.10008.1.2.4.90': 'JPEG 2000 Lossless',
  '1.2.840.10008.1.2.4.91': 'JPEG 2000',
  '1.2.840.10008.1.2.4.80': 'JPEG-LS Lossless',
  '1.2.840.10008.1.2.4.81': 'JPEG-LS Near-Lossless',
  '1.2.840.10008.1.2.4.201': 'HTJ2K Lossless',
  '1.2.840.10008.1.2.4.203': 'HTJ2K',
  '1.2.840.10008.1.2.4.70': 'JPEG Lossless (Process 14 SV1)',
  '1.2.840.10008.1.2.2': 'Explicit VR Big Endian',
};

function computeAutoWindow(huVol) {
  const step = Math.max(1, Math.floor(huVol.length / 65536));
  const n = Math.ceil(huVol.length / step);
  const sample = new Int16Array(n);
  for (let i = 0, j = 0; j < n && i < huVol.length; i += step, j++) sample[j] = huVol[i];
  sample.sort();
  const p2 = sample[Math.floor((n - 1) * 0.02)];
  const p98 = sample[Math.floor((n - 1) * 0.98)];
  return { wc: Math.round((p2 + p98) / 2), ww: Math.max(1, Math.round(p98 - p2)) };
}

export async function tryDecodeExternalDicom(buffers) {
  const t0 = performance.now();
  const h = parseExtHeader(buffers[0]);
  if (UNSUPPORTED_EXTERNAL[h.ts]) {
    throw new Error(
      `Compressed codec ${UNSUPPORTED_EXTERNAL[h.ts]} (${h.ts}) requires external C/C++ Wasm (OpenJPEG/CharLS) — NOT native Blood; decompress offline with dicomtk or pydicom.`
    );
  }
  if (h.rows < 16 || h.cols < 16) {
    throw new Error(`Invalid external DICOM dimensions: ${h.rows}×${h.cols}`);
  }

  const pxCount = h.rows * h.cols;
  let codecLabel = 'External JS/Canvas';
  let colorRgbaFrames = null;
  let decodedRaw = h.rawPixels;

  if (h.ts === '1.2.840.10008.1.2.5') {
    if (!h.fragments.length) throw new Error('RLE DICOM missing encapsulated pixel fragments');
    decodedRaw = decodeDicomRleFrame(h.fragments[0], h.rows, h.cols, h.bitsAllocated, h.samplesPerPixel);
    codecLabel = 'RLE Lossless (JS ext · not Blood)';
  } else if (h.ts === '1.2.840.10008.1.2.4.50' || h.ts === '1.2.840.10008.1.2.4.51') {
    if (typeof createImageBitmap !== 'function' || !h.fragments.length) {
      throw new Error(`JPEG Baseline (${h.ts}) requires browser createImageBitmap API (external, not Blood)`);
    }
    const blob = new Blob([h.fragments[0]], { type: 'image/jpeg' });
    const bmp = await createImageBitmap(blob);
    const cv = typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(bmp.width, bmp.height)
      : Object.assign(document.createElement('canvas'), { width: bmp.width, height: bmp.height });
    const cx = cv.getContext('2d');
    cx.drawImage(bmp, 0, 0);
    const id = cx.getImageData(0, 0, bmp.width, bmp.height);
    colorRgbaFrames = [id.data];
    codecLabel = 'JPEG Baseline (Browser API · not Blood)';
  } else if (h.photo === 'RGB' || h.samplesPerPixel === 3) {
    if (!decodedRaw || decodedRaw.byteLength < pxCount * 3) {
      throw new Error('Truncated RGB pixel data');
    }
    const rgba = new Uint8ClampedArray(pxCount * 4);
    if (h.planarConfig === 1) {
      for (let i = 0; i < pxCount; i++) {
        rgba[i * 4] = decodedRaw[i];
        rgba[i * 4 + 1] = decodedRaw[pxCount + i];
        rgba[i * 4 + 2] = decodedRaw[pxCount * 2 + i];
        rgba[i * 4 + 3] = 255;
      }
    } else {
      for (let i = 0; i < pxCount; i++) {
        rgba[i * 4] = decodedRaw[i * 3];
        rgba[i * 4 + 1] = decodedRaw[i * 3 + 1];
        rgba[i * 4 + 2] = decodedRaw[i * 3 + 2];
        rgba[i * 4 + 3] = 255;
      }
    }
    colorRgbaFrames = [rgba];
    codecLabel = 'RGB (JS Canvas · not Blood)';
  } else if (h.photo === 'PALETTE COLOR' && h.palData.r && h.palData.g && h.palData.b) {
    const rLut = parsePaletteLut(null, null, h.palDesc.r, h.palData.r, h.bitsAllocated);
    const gLut = parsePaletteLut(null, null, h.palDesc.g, h.palData.g, h.bitsAllocated);
    const bLut = parsePaletteLut(null, null, h.palDesc.b, h.palData.b, h.bitsAllocated);
    const rgba = new Uint8ClampedArray(pxCount * 4);
    const dv = new DataView(decodedRaw.buffer, decodedRaw.byteOffset, decodedRaw.byteLength);
    for (let i = 0; i < pxCount; i++) {
      const idxRaw = h.bitsAllocated === 16 ? dv.getUint16(i * 2, true) : decodedRaw[i];
      const ri = Math.max(0, Math.min(rLut.lut.length - 1, idxRaw - rLut.firstMapped));
      const gi = Math.max(0, Math.min(gLut.lut.length - 1, idxRaw - gLut.firstMapped));
      const bi = Math.max(0, Math.min(bLut.lut.length - 1, idxRaw - bLut.firstMapped));
      rgba[i * 4] = rLut.lut[ri];
      rgba[i * 4 + 1] = gLut.lut[gi];
      rgba[i * 4 + 2] = bLut.lut[bi];
      rgba[i * 4 + 3] = 255;
    }
    colorRgbaFrames = [rgba];
    codecLabel = 'PALETTE COLOR (JS Canvas · not Blood)';
  }

  const u8 = new Uint8Array(pxCount);
  const huVol = new Int16Array(pxCount);
  if (colorRgbaFrames) {
    const rgba = colorRgbaFrames[0];
    for (let i = 0; i < pxCount; i++) {
      const lum = Math.round(0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]);
      u8[i] = lum;
      huVol[i] = lum;
    }
  } else if (decodedRaw) {
    const dv = new DataView(decodedRaw.buffer, decodedRaw.byteOffset, decodedRaw.byteLength);
    const is16 = h.bitsAllocated === 16;
    for (let i = 0; i < pxCount; i++) {
      let raw = is16 ? dv.getUint16(i * 2, true) : decodedRaw[i];
      if (is16 && h.pixelRep === 1 && raw >= 32768) raw -= 65536;
      const hu = raw * h.slope + h.intercept;
      huVol[i] = Math.max(-32768, Math.min(32767, Math.round(hu)));
      u8[i] = Math.max(0, Math.min(255, Math.round(((hu + 1024) / 4095) * 255)));
    }
  }

  const aw = h.hasWindow ? { wc: h.wc, ww: h.ww } : computeAutoWindow(huVol);
  const physX = h.cols * h.spCol;
  const physY = h.rows * h.spRow;
  const maxPhys = Math.max(physX, physY, 1);
  return {
    u8,
    f16: null,
    huVol,
    colorRgbaFrames,
    rawSliceBytes: decodedRaw ? [decodedRaw] : null,
    pixelRep: h.pixelRep,
    bitsStored: h.bitsStored,
    highBit: h.highBit,
    isMonochrome1: h.photo === 'MONOCHROME1',
    rescaleSlope: h.slope,
    rescaleIntercept: h.intercept,
    bitsAllocated: h.bitsAllocated,
    pixelSpacingRow: h.spRow,
    pixelSpacingCol: h.spCol,
    gantryTiltDeg: h.gantryTilt,
    boxHalfExt: [physX / (2 * maxPhys), physY / (2 * maxPhys), 0.08],
    width: h.cols,
    height: h.rows,
    depth: 1,
    defaultWc: aw.wc,
    defaultWw: aw.ww,
    autoWindowed: !h.hasWindow,
    sourceLabel: `1 local file · ${codecLabel}`,
    parseMs: performance.now() - t0,
  };
}
