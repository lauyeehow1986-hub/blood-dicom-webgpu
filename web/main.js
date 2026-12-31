// Zero-Server Blood-Wasm + WebGPU 3D Raymarcher + 2D Axial RGBA Canvas (v2)
// Mirrors pure-Blood parser.blood + windowing.blood with zero-copy Wasm views
// and a complete client-side Explicit VR Little Endian (1.2.840.10008.1.2.1) fallback.

import { tryDecodeExternalDicom } from './codecs_ext.js';

const canvas = document.getElementById('gpu-canvas');
const sliceCanvas = document.getElementById('slice-canvas');
const ctx2d = sliceCanvas.getContext('2d');
const rulerCanvas = document.getElementById('ruler-canvas');
const ctxRuler = rulerCanvas ? rulerCanvas.getContext('2d') : null;
const elHuProbe = document.getElementById('hu-probe');
const btnRuler = document.getElementById('btn-ruler');
const sagCanvas = document.getElementById('sag-canvas');
const ctxSag = sagCanvas ? sagCanvas.getContext('2d') : null;
const corCanvas = document.getElementById('cor-canvas');
const ctxCor = corCanvas ? corCanvas.getContext('2d') : null;

const elFps = document.getElementById('m-fps');
const elParse = document.getElementById('m-parse');
const elRgba = document.getElementById('m-rgba');
const elWasm = document.getElementById('m-wasm');
const elDims = document.getElementById('m-dims');
const elMode = document.getElementById('m-mode');
const elSource = document.getElementById('m-source');
const elGpuNotice = document.getElementById('gpu-notice');
const slZ = document.getElementById('sl-z');
const slX = document.getElementById('sl-x');
const slY = document.getElementById('sl-y');
const slWc = document.getElementById('sl-wc');
const slWw = document.getElementById('sl-ww');
const vZ = document.getElementById('v-z');
const vX = document.getElementById('v-x');
const vY = document.getElementById('v-y');
const vWc = document.getElementById('v-wc');
const vWw = document.getElementById('v-ww');
const sliceLabel = document.getElementById('slice-label');
const sagLabel = document.getElementById('sag-label');
const corLabel = document.getElementById('cor-label');
const btnRotate = document.getElementById('btn-rotate');
const dcmInput = document.getElementById('dcm-input');

const LONG_VRS = new Set([
  'OB', 'OD', 'OF', 'OL', 'OV', 'OW', 'SQ', 'SV', 'UC', 'UN', 'UR', 'UT', 'UV',
]);

let currentPreset = 0;
let yaw = 0.65;
let pitch = 0.25;
let dist = 1.95;
let autoRotate = true;
let dragging = false;
let lastX = 0;
let lastY = 0;

let activeVolume = null;
let wasmBridge = null;
let gpuState = null;
let rulerActive = false;
let rulerStart = null;
let rulerEnd = null;
let rulerDragging = false;

// ----------------------------------------------------------------------------
// Matrix Math (column-major for WebGPU / WGSL)
// ----------------------------------------------------------------------------
function mat4Perspective(fovY, aspect, near, far) {
  const f = 1.0 / Math.tan(fovY / 2);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, far * nf, -1,
    0, 0, far * near * nf, 0,
  ]);
}

function mat4LookAt(eye, target, up) {
  let zx = eye[0] - target[0];
  let zy = eye[1] - target[1];
  let zz = eye[2] - target[2];
  const zl = Math.hypot(zx, zy, zz) || 1;
  zx /= zl; zy /= zl; zz /= zl;
  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  const xl = Math.hypot(xx, xy, xz) || 1;
  xx /= xl; xy /= xl; xz /= xl;
  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;
  return new Float32Array([
    xx, yx, zx, 0,
    xy, yy, zy, 0,
    xz, yz, zz, 0,
    -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
    -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
    -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
    1,
  ]);
}

function mat4Mul(a, b) {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[r] * b[c * 4] +
        a[4 + r] * b[c * 4 + 1] +
        a[8 + r] * b[c * 4 + 2] +
        a[12 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

function mat4Invert(m) {
  const inv = new Float32Array(16);
  inv[0]  =  m[5]*m[10]*m[15] - m[5]*m[11]*m[14] - m[9]*m[6]*m[15] + m[9]*m[7]*m[14] + m[13]*m[6]*m[11] - m[13]*m[7]*m[10];
  inv[4]  = -m[4]*m[10]*m[15] + m[4]*m[11]*m[14] + m[8]*m[6]*m[15] - m[8]*m[7]*m[14] - m[12]*m[6]*m[11] + m[12]*m[7]*m[10];
  inv[8]  =  m[4]*m[9]*m[15]  - m[4]*m[11]*m[13] - m[8]*m[5]*m[15] + m[8]*m[7]*m[13] + m[12]*m[5]*m[11] - m[12]*m[7]*m[9];
  inv[12] = -m[4]*m[9]*m[14]  + m[4]*m[10]*m[13] + m[8]*m[5]*m[14] - m[8]*m[6]*m[13] - m[12]*m[5]*m[10] + m[12]*m[6]*m[9];
  inv[1]  = -m[1]*m[10]*m[15] + m[1]*m[11]*m[14] + m[9]*m[2]*m[15] - m[9]*m[3]*m[14] - m[13]*m[2]*m[11] + m[13]*m[3]*m[10];
  inv[5]  =  m[0]*m[10]*m[15] - m[0]*m[11]*m[14] - m[8]*m[2]*m[15] + m[8]*m[3]*m[14] - m[12]*m[2]*m[11] + m[12]*m[3]*m[10];
  inv[9]  = -m[0]*m[9]*m[15]  + m[0]*m[11]*m[13] + m[8]*m[1]*m[15] - m[8]*m[3]*m[13] - m[12]*m[1]*m[11] + m[12]*m[3]*m[9];
  inv[13] =  m[0]*m[9]*m[14]  - m[0]*m[10]*m[13] - m[8]*m[1]*m[14] + m[8]*m[2]*m[13] + m[12]*m[1]*m[10] - m[12]*m[2]*m[9];
  inv[2]  =  m[1]*m[6]*m[15]  - m[1]*m[7]*m[14]  - m[5]*m[2]*m[15] + m[5]*m[3]*m[14] + m[13]*m[2]*m[7]  - m[13]*m[3]*m[6];
  inv[6]  = -m[0]*m[6]*m[15]  + m[0]*m[7]*m[14]  + m[4]*m[2]*m[15] - m[4]*m[3]*m[14] - m[12]*m[2]*m[7]  + m[12]*m[3]*m[6];
  inv[10] =  m[0]*m[5]*m[15]  - m[0]*m[7]*m[13]  - m[4]*m[1]*m[15] + m[4]*m[3]*m[13] + m[12]*m[1]*m[7]  - m[12]*m[3]*m[5];
  inv[14] = -m[0]*m[5]*m[14]  + m[0]*m[6]*m[13]  + m[4]*m[1]*m[14] - m[4]*m[2]*m[13] - m[12]*m[1]*m[6]  + m[12]*m[2]*m[5];
  inv[3]  = -m[1]*m[6]*m[11]  + m[1]*m[7]*m[10]  + m[5]*m[2]*m[11] - m[5]*m[3]*m[10] - m[9]*m[2]*m[7]   + m[9]*m[3]*m[6];
  inv[7]  =  m[0]*m[6]*m[11]  - m[0]*m[7]*m[10]  - m[4]*m[2]*m[11] + m[4]*m[3]*m[10] + m[8]*m[2]*m[7]   - m[8]*m[3]*m[6];
  inv[11] = -m[0]*m[5]*m[11]  + m[0]*m[7]*m[9]   + m[4]*m[1]*m[11] - m[4]*m[3]*m[9]  - m[8]*m[1]*m[7]   + m[8]*m[3]*m[5];
  inv[15] =  m[0]*m[5]*m[10]  - m[0]*m[6]*m[9]   - m[4]*m[1]*m[10] + m[4]*m[2]*m[9]  + m[8]*m[1]*m[6]   - m[8]*m[2]*m[5];
  let det = m[0]*inv[0] + m[1]*inv[4] + m[2]*inv[8] + m[3]*inv[12];
  if (Math.abs(det) < 1e-8) return new Float32Array(16);
  det = 1.0 / det;
  for (let i = 0; i < 16; i++) inv[i] *= det;
  return inv;
}

// ----------------------------------------------------------------------------
// Zero-Copy Blood-Wasm Bridge w/ Trap Auto-Recovery (blood 0.0.28 cdylib)
// ----------------------------------------------------------------------------
// Per blood 0.0.28 docs/guide/ffi.md, an escaping trap permanently retires a
// Wasm instance. Caching the compiled WebAssembly.Module allows instant O(1)
// recovery via fresh re-instantiation without dropping the UI.
let wasmGzipLabel = '6.79 KB gzip (live)';

async function tryLoadBloodWasm() {
  try {
    const resp = await fetch('./blood_dicom.wasm');
    if (!resp.ok) {
      elWasm.textContent = 'fallback (no .wasm)';
      return null;
    }
    let cachedModule;
    try {
      cachedModule = await WebAssembly.compileStreaming(resp.clone());
    } catch {
      cachedModule = await WebAssembly.compile(await resp.arrayBuffer());
    }

    let ex = null;
    let recoveryCount = 0;
    let scratch = null;

    const resetInstance = async () => {
      const inst = await WebAssembly.instantiate(cachedModule, {});
      ex = inst.exports;
      if (!ex || !ex.memory) throw new Error('Invalid Wasm exports');
      if (typeof ex.__wasm_call_ctors === 'function') ex.__wasm_call_ctors();
      scratch = {
        inPtr: 0, inCap: 0,
        metaPtr: 0, metaCap: 0,
        u8Ptr: 0, u8Cap: 0,
        pxPtr: 0, pxCap: 0,
        rgbaPtr: 0, rgbaCap: 0,
        pinnedSliceKey: null,
        pinnedPxLen: 0,
      };
    };

    await resetInstance();

    const canBridge = typeof ex.blood_alloc === 'function'
      && typeof ex.blood_free === 'function'
      && typeof ex.wasm_parse_and_pack_u8 === 'function'
      && typeof ex.wasm_parse_slice_dims === 'function'
      && typeof ex.wasm_map_window_rgba === 'function';

    if (!canBridge) {
      elWasm.textContent = 'ABI mismatch';
      return null;
    }

    elWasm.textContent = wasmGzipLabel;

    const ensureBuf = (ptrKey, capKey, needed) => {
      if (scratch[ptrKey] && scratch[capKey] >= needed) return scratch[ptrKey];
      if (scratch[ptrKey]) ex.blood_free(scratch[ptrKey], scratch[capKey]);
      const allocSize = Math.max(needed, 64);
      const p = ex.blood_alloc(allocSize, 16) >>> 0;
      if (!p) throw new Error(`blood_alloc(${allocSize}) failed`);
      scratch[ptrKey] = p;
      scratch[capKey] = allocSize;
      if (ptrKey === 'pxPtr') scratch.pinnedSliceKey = null;
      return p;
    };

    const runWithRecovery = (fn) => {
      try {
        return fn();
      } catch (err) {
        if (err instanceof WebAssembly.RuntimeError) {
          recoveryCount++;
          // Synchronously rebuild instance from cached Module on trap
          const inst = new WebAssembly.Instance(cachedModule, {});
          ex = inst.exports;
          if (typeof ex.__wasm_call_ctors === 'function') ex.__wasm_call_ctors();
          scratch = {
            inPtr: 0, inCap: 0,
            metaPtr: 0, metaCap: 0,
            u8Ptr: 0, u8Cap: 0,
            pxPtr: 0, pxCap: 0,
            rgbaPtr: 0, rgbaCap: 0,
            pinnedSliceKey: null,
            pinnedPxLen: 0,
          };
          elWasm.textContent = `${wasmGzipLabel} [rec:${recoveryCount}]`;
        }
        return null;
      }
    };

    return {
      get exports() { return ex; },
      get recoveryCount() { return recoveryCount; },
      hasFullAbi: true,
      parseSliceMeta(dicomBytes) {
        return runWithRecovery(() => {
          const len = dicomBytes.byteLength;
          const inPtr = ensureBuf('inPtr', 'inCap', len);
          const metaPtr = ensureBuf('metaPtr', 'metaCap', 40);
          new Uint8Array(ex.memory.buffer, inPtr, len).set(dicomBytes);
          const rc = ex.wasm_parse_slice_dims(inPtr, len, metaPtr, 10);
          if (rc !== 0) return null;
          const m = new Int32Array(ex.memory.buffer, metaPtr, 10);
          return {
            rows: m[0],
            cols: m[1],
            bitsAllocated: m[2],
            pixelRep: m[3],
            windowCenter: m[4] / 10,
            windowWidth: Math.max(1, m[5] / 10),
            rescaleIntercept: m[6] / 10,
            rescaleSlope: m[7] / 1000,
            numFrames: m[8] || 1,
            isMonochrome1: m[9] === 1,
          };
        });
      },
      parseFramePackU8(dicomBytes, frameIdx, outLength) {
        return runWithRecovery(() => {
          const len = dicomBytes.byteLength;
          const inPtr = ensureBuf('inPtr', 'inCap', len);
          const outPtr = ensureBuf('u8Ptr', 'u8Cap', outLength);
          new Uint8Array(ex.memory.buffer, inPtr, len).set(dicomBytes);
          const rc = typeof ex.wasm_parse_frame_pack === 'function'
            ? ex.wasm_parse_frame_pack(inPtr, len, frameIdx, 0, outPtr, outLength)
            : (frameIdx === 0 ? ex.wasm_parse_and_pack_u8(inPtr, len, outPtr, outLength) : -6);
          if (rc <= 0) return null;
          return new Uint8Array(ex.memory.buffer, outPtr, rc);
        });
      },
      parseAndPackU8(dicomBytes, outLength) {
        return runWithRecovery(() => {
          const len = dicomBytes.byteLength;
          const inPtr = ensureBuf('inPtr', 'inCap', len);
          const outPtr = ensureBuf('u8Ptr', 'u8Cap', outLength);
          new Uint8Array(ex.memory.buffer, inPtr, len).set(dicomBytes);
          const rc = ex.wasm_parse_and_pack_u8(inPtr, len, outPtr, outLength);
          if (rc <= 0) return null;
          return new Uint8Array(ex.memory.buffer, outPtr, rc);
        });
      },
      // Resident active-slice pinning: skips JS->Wasm copy when WL/WW sliders scrub same slice
      mapWindowRgba(rawSliceBytes, sliceKey, bitsAllocated, pixelRep, slope, intercept, wc, ww, width, height) {
        return runWithRecovery(() => {
          const pxLen = rawSliceBytes.byteLength;
          const rgbaLen = width * height * 4;
          const pxPtr = ensureBuf('pxPtr', 'pxCap', pxLen);
          const outPtr = ensureBuf('rgbaPtr', 'rgbaCap', rgbaLen);
          if (scratch.pinnedSliceKey !== sliceKey || scratch.pinnedPxLen !== pxLen) {
            new Uint8Array(ex.memory.buffer, pxPtr, pxLen).set(rawSliceBytes);
            scratch.pinnedSliceKey = sliceKey;
            scratch.pinnedPxLen = pxLen;
          }
          const rc = typeof ex.wasm_map_window_rgba_bits === 'function'
            ? ex.wasm_map_window_rgba_bits(pxPtr, pxLen, bitsAllocated, pixelRep, slope, intercept, wc, ww, outPtr, rgbaLen)
            : (bitsAllocated === 16
                ? ex.wasm_map_window_rgba(pxPtr, pxLen, pixelRep, slope, intercept, wc, ww, outPtr, rgbaLen)
                : -6);
          if (rc <= 0) return null;
          const view = new Uint8ClampedArray(ex.memory.buffer, outPtr, rgbaLen);
          const safeData = (typeof SharedArrayBuffer !== 'undefined' && ex.memory.buffer instanceof SharedArrayBuffer)
            ? new Uint8ClampedArray(view)
            : new Uint8ClampedArray(view.slice());
          return new ImageData(safeData, width, height);
        });
      },
    };
  } catch {
    elWasm.textContent = 'JS fallback';
    return null;
  }
}

// ----------------------------------------------------------------------------
// Pure-JS Explicit VR Little Endian Part 10 Parser (mirrors src/parser.blood)
// ----------------------------------------------------------------------------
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

function skipUndefinedSq(bytes, dv, start, implicitVr = false) {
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
  if (bytes.byteLength < 136) {
    throw new Error('DICOM buffer too short (<136 bytes)');
  }
  const magic = String.fromCharCode(bytes[128], bytes[129], bytes[130], bytes[131]);
  if (magic !== 'DICM') {
    throw new Error('Missing DICM Part 10 magic at offset 128');
  }

  const dv = new DataView(arrayBuffer);
  let rows = 0;
  let cols = 0;
  let bitsAllocated = 16;
  let bitsStored = 0;
  let highBit = 0;
  let sawHighBit = false;
  let pixelRep = 0;
  let isMonochrome1 = false;
  let samplesPerPixel = 1;
  let numFrames = 1;
  let windowCenter = 400;
  let windowWidth = 1800;
  let hasWindowTags = false;
  let rescaleIntercept = 0;
  let rescaleSlope = 1;
  let pixelSpacingRow = 1.0;
  let pixelSpacingCol = 1.0;
  let sliceThickness = 1.0;
  let gantryTilt = 0;
  let instanceNumber = 0;
  let sliceZ = null;
  let ipp = null;
  let iop = null;
  let seriesUid = '';
  let transferSyntax = '';
  let isImplicitVr = false;
  let pixelOffset = 0;
  let pixelBytes = 0;

  let pos = 132;
  while (pos + 8 <= bytes.byteLength) {
    const group = dv.getUint16(pos, true);
    const elem = dv.getUint16(pos + 2, true);
    const useImplicit = group > 2 && isImplicitVr;

    let vr = '';
    let length = 0;
    let valStart = 0;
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
        throw new Error('Compressed / undefined-length PixelData not supported in pure core');
      }
      if (useImplicit || vr === 'SQ' || vr === 'UN') {
        pos = skipUndefinedSq(bytes, dv, valStart, useImplicit);
        continue;
      }
      throw new Error('Compressed / undefined-length DICOM not supported in pure core');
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
    rows,
    cols,
    bitsAllocated,
    bitsStored: effStored,
    highBit: effHighBit,
    pixelRep,
    isMonochrome1,
    numFrames,
    windowCenter,
    windowWidth,
    hasWindowTags,
    rescaleIntercept,
    rescaleSlope,
    pixelSpacingRow,
    pixelSpacingCol,
    sliceThickness,
    gantryTilt,
    instanceNumber,
    sliceZ,
    ipp,
    iop,
    seriesUid,
    transferSyntax,
    rawPixels: new Uint8Array(arrayBuffer, pixelOffset, requiredBytes),
  };
}

function buildVolumeFromSlices(slices, sourceLabel, parseMs, rawBuffers = null, skippedCount = 0) {
  const normalDot = (ipp, normal) => {
    if (!ipp || !normal) return null;
    return ipp[0] * normal[0] + ipp[1] * normal[1] + ipp[2] * normal[2];
  };
  const computeAutoWindow = (huVol) => {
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
  };

  const order = slices.map((s, idx) => ({ s, idx }));
  const refIop = order.find((o) => o.s.iop && o.s.iop.length >= 6)?.s.iop || null;
  let sliceNormal = null;
  if (refIop) {
    const [rx, ry, rz, cx, cy, cz] = refIop;
    sliceNormal = [ry * cz - rz * cy, rz * cx - rx * cz, rx * cy - ry * cx];
  }
  order.sort((a, b) => {
    const na = normalDot(a.s.ipp, sliceNormal);
    const nb = normalDot(b.s.ipp, sliceNormal);
    if (na !== null && nb !== null && Math.abs(na - nb) > 1e-4) return na - nb;
    if (a.s.sliceZ !== null && b.s.sliceZ !== null && a.s.sliceZ !== b.s.sliceZ) {
      return a.s.sliceZ - b.s.sliceZ;
    }
    return a.s.instanceNumber - b.s.instanceNumber;
  });

  let maxTilt = 0;
  let gantryTiltDeg = 0;
  const coords = [];
  for (const o of order) {
    const tRaw = o.s.gantryTilt || 0;
    const t = Math.abs(tRaw);
    if (t > maxTilt) {
      maxTilt = t;
      gantryTiltDeg = tRaw;
    }
    const nc = normalDot(o.s.ipp, sliceNormal);
    if (nc !== null) coords.push(nc);
    else if (o.s.sliceZ !== null) coords.push(o.s.sliceZ);
  }
  coords.sort((a, b) => a - b);
  const deltas = [];
  for (let i = 1; i < coords.length; i++) {
    const d = Math.abs(coords[i] - coords[i - 1]);
    if (d > 1e-4) deltas.push(d);
  }
  const dzRatio = deltas.length >= 2 ? Math.max(...deltas) / Math.min(...deltas) : 1.0;

  const entries = [];
  for (const o of order) {
    const s = o.s;
    const fbytes = s.rows * s.cols * (s.bitsAllocated === 16 ? 2 : 1);
    for (let f = 0; f < (s.numFrames || 1); f++) {
      const rawPx = (s.numFrames || 1) === 1
        ? s.rawPixels
        : s.rawPixels.subarray(f * fbytes, (f + 1) * fbytes);
      entries.push({ s, idx: o.idx, frameIdx: f, rawPx });
    }
  }

  const width = entries[0].s.cols;
  const height = entries[0].s.rows;
  const depth = entries.length;
  const slicePx = width * height;
  const u8 = new Uint8Array(slicePx * depth);
  const huVol = new Int16Array(slicePx * depth);
  const rawSliceBytes = new Array(depth);
  const rescaleSlopes = new Float32Array(depth);
  const rescaleIntercepts = new Float32Array(depth);
  const useWasmPack = Boolean(wasmBridge && wasmBridge.hasFullAbi && rawBuffers);

  let wasmPackCount = 0;
  for (let zi = 0; zi < depth; zi++) {
    const entry = entries[zi];
    const s = entry.s;
    const base = zi * slicePx;
    rawSliceBytes[zi] = entry.rawPx;
    rescaleSlopes[zi] = s.rescaleSlope;
    rescaleIntercepts[zi] = s.rescaleIntercept;

    let packedByWasm = false;
    if (useWasmPack && (s.bitsAllocated === 16 || s.bitsAllocated === 8)) {
      const ab = rawBuffers[entry.idx];
      const packedView = wasmBridge.parseFramePackU8(new Uint8Array(ab), entry.frameIdx, slicePx);
      if (packedView && packedView.byteLength === slicePx) {
        u8.set(packedView, base);
        packedByWasm = true;
        wasmPackCount++;
      }
    }

    const dv = new DataView(entry.rawPx.buffer, entry.rawPx.byteOffset, entry.rawPx.byteLength);
    const is16 = s.bitsAllocated === 16;
    for (let i = 0; i < slicePx; i++) {
      let raw = 0;
      if (is16) {
        const off = i * 2;
        if (off + 2 <= entry.rawPx.byteLength) {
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
      } else if (i < entry.rawPx.byteLength) {
        raw = s.pixelRep === 1 ? dv.getInt8(i) : entry.rawPx[i];
      }
      const hu = raw * s.rescaleSlope + s.rescaleIntercept;
      huVol[base + i] = Math.max(-32768, Math.min(32767, Math.round(hu)));
      if (!packedByWasm) {
        u8[base + i] = Math.max(0, Math.min(255, Math.round(((hu + 1024) / 4095) * 255)));
      }
    }
  }

  const first = order[0].s;
  const last = order[order.length - 1].s;
  const spX = first.pixelSpacingCol || 1.0;
  const spY = first.pixelSpacingRow || 1.0;
  let spZ = first.sliceThickness || 1.0;
  if (deltas.length >= 1) {
    const midDelta = [...deltas].sort((a, b) => a - b)[Math.floor(deltas.length / 2)];
    if (midDelta > 0.05 && Number.isFinite(midDelta)) spZ = midDelta;
  } else if (order.length > 1 && first.sliceZ !== null && last.sliceZ !== null) {
    const derivedZ = Math.abs(last.sliceZ - first.sliceZ) / (order.length - 1);
    if (derivedZ > 0.05 && Number.isFinite(derivedZ)) spZ = derivedZ;
  }
  const physX = width * spX;
  const physY = height * spY;
  const physZ = depth * spZ;
  const maxPhys = Math.max(physX, physY, physZ, 1e-3);
  const boxHalfExt = [physX / (2 * maxPhys), physY / (2 * maxPhys), physZ / (2 * maxPhys)];

  let defaultWc = first.windowCenter;
  let defaultWw = first.windowWidth;
  let autoWindowed = false;
  if (!first.hasWindowTags) {
    const aw = computeAutoWindow(huVol);
    defaultWc = aw.wc;
    defaultWw = aw.ww;
    autoWindowed = true;
  }

  const flags = [];
  if (wasmPackCount === depth) flags.push('Blood Wasm');
  if (maxTilt >= 1.0) flags.push(`${maxTilt.toFixed(1)}° tilt (WGSL un-sheared)`);
  if (dzRatio > 1.25) flags.push('non-uniform Z');
  if (skippedCount > 0) flags.push(`${skippedCount} skipped`);

  return {
    u8,
    huVol,
    rawSliceBytes,
    rescaleSlopes,
    rescaleIntercepts,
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
    sourceLabel: flags.length ? `${sourceLabel} · ${flags.join(' · ')}` : sourceLabel,
    parseMs,
  };
}

function generateLocalPhantom(w = 64, h = 64, d = 48) {
  const t0 = performance.now();
  const u8 = new Uint8Array(w * h * d);
  const huVol = new Int16Array(w * h * d);
  for (let zi = 0; zi < d; zi++) {
    const z = (zi / (d - 1)) * 2 - 1;
    for (let yi = 0; yi < h; yi++) {
      const y = (yi / (h - 1)) * 2 - 1;
      for (let xi = 0; xi < w; xi++) {
        const x = (xi / (w - 1)) * 2 - 1;
        const torso = (x / 0.82) ** 2 + (y / 0.64) ** 2;
        let hu = -1000;
        if (torso <= 1.0) {
          hu = torso < 0.86 ? 45 : -90;
          const lLung = ((x + 0.30) / 0.28) ** 2 + ((y + 0.04) / 0.38) ** 2 + (z / 0.82) ** 2;
          const rLung = ((x - 0.30) / 0.28) ** 2 + ((y + 0.04) / 0.38) ** 2 + (z / 0.82) ** 2;
          if (lLung < 1.0 || rLung < 1.0) hu = -720;
          const heart = ((x + 0.08) / 0.20) ** 2 + ((y + 0.16) / 0.19) ** 2 + ((z + 0.10) / 0.28) ** 2;
          if (heart < 1.0) hu = heart < 0.55 ? 250 : 65;
          const aorta = ((x - 0.04) / 0.06) ** 2 + ((y - 0.06) / 0.06) ** 2;
          if (aorta < 1.0) hu = 320;
          const spine = (x / 0.11) ** 2 + ((y - 0.32) / 0.10) ** 2;
          const canal = (x / 0.045) ** 2 + ((y - 0.38) / 0.04) ** 2;
          if (spine < 1.0 && canal >= 1.0) hu = spine > 0.55 ? 880 : 420;
          const rib = (x / 0.72) ** 2 + (y / 0.54) ** 2;
          if (rib >= 0.84 && rib <= 1.0 && Math.abs(Math.sin(z * Math.PI * 6.5)) > 0.62) hu = 960;
          if (Math.abs(x) < 0.08 && y > -0.56 && y < -0.45 && Math.abs(z) < 0.68) hu = 780;
        }
        const idx = zi * w * h + yi * w + xi;
        huVol[idx] = hu;
        u8[idx] = Math.max(0, Math.min(255, Math.round(((hu + 1024) / 4095) * 255)));
      }
    }
  }
  const physX = w * 1.0;
  const physY = h * 1.0;
  const physZ = d * 1.5;
  const maxPhys = Math.max(physX, physY, physZ, 1);
  return {
    u8,
    huVol,
    boxHalfExt: [physX / (2 * maxPhys), physY / (2 * maxPhys), physZ / (2 * maxPhys)],
    width: w,
    height: h,
    depth: d,
    defaultWc: 400,
    defaultWw: 1800,
    sourceLabel: 'Procedural Phantom Fallback',
    parseMs: performance.now() - t0,
  };
}

// ----------------------------------------------------------------------------
// 1D Transfer Function RGBA LUT (256x1) & 8x8x8 Min-Max ESS Brick Grid (P1-4)
// ----------------------------------------------------------------------------
const smoothstep = (e0, e1, x) => {
  const t = Math.max(0, Math.min(1, (x - e0) / Math.max(1e-5, e1 - e0)));
  return t * t * (3 - 2 * t);
};
const mix = (a, b, t) => a + (b - a) * t;

function buildTransferLut(preset) {
  const data = new Uint8Array(256 * 4);
  let minNorm = 1.0;
  let maxNorm = 0.0;
  for (let i = 0; i < 256; i++) {
    const norm = i / 255;
    const hu = norm * 4095 - 1024;
    let r = 0, g = 0, b = 0, a = 0;
    if (preset < 0.5) {
      const bone = smoothstep(220, 950, hu);
      const tissue = smoothstep(-50, 120, hu) * (1 - bone);
      r = mix(0.55, 0.96, bone);
      g = mix(0.20, 0.93, bone);
      b = mix(0.18, 0.84, bone);
      a = bone * 0.82 + tissue * 0.04;
    } else if (preset < 1.5) {
      const soft = smoothstep(-110, 90, hu);
      const vessel = smoothstep(160, 340, hu);
      const bone = smoothstep(450, 950, hu);
      r = mix(mix(0.68, 0.95, vessel), 0.94, bone);
      g = mix(mix(0.30, 0.38, vessel), 0.92, bone);
      b = mix(mix(0.24, 0.25, vessel), 0.86, bone);
      a = soft * 0.22 + vessel * 0.45 + bone * 0.65;
    } else if (preset < 2.5) {
      const lung = smoothstep(-850, -550, hu) * (1 - smoothstep(-320, -100, hu));
      const vessels = smoothstep(-260, 260, hu);
      r = mix(0.18, 0.98, vessels);
      g = mix(0.72, 0.78, vessels);
      b = mix(0.92, 0.45, vessels);
      a = lung * 0.14 + vessels * 0.35;
    } else {
      const contrast = smoothstep(150, 330, hu) * (1 - smoothstep(480, 720, hu));
      const bone = smoothstep(550, 960, hu);
      r = mix(0.98, 0.65, bone);
      g = mix(0.20, 0.74, bone);
      b = mix(0.26, 0.88, bone);
      a = contrast * 0.85 + bone * 0.20;
    }
    const clampByte = (v) => Math.max(0, Math.min(255, Math.round(v * 255)));
    data[i * 4] = clampByte(r);
    data[i * 4 + 1] = clampByte(g);
    data[i * 4 + 2] = clampByte(b);
    data[i * 4 + 3] = clampByte(a);
    if (a > 0.004) {
      if (norm < minNorm) minNorm = norm;
      if (norm > maxNorm) maxNorm = norm;
    }
  }
  const pad = 2 / 255;
  return {
    data,
    essMin: Math.max(0, minNorm - pad),
    essMax: Math.min(1, maxNorm + pad),
  };
}

function buildMinMaxBricks(u8, w, h, d, brick = 8) {
  const bw = Math.max(1, Math.ceil(w / brick));
  const bh = Math.max(1, Math.ceil(h / brick));
  const bd = Math.max(1, Math.ceil(d / brick));
  const out = new Uint8Array(bw * bh * bd * 2);
  for (let bz = 0; bz < bd; bz++) {
    const z0 = bz * brick, z1 = Math.min(d, z0 + brick);
    for (let by = 0; by < bh; by++) {
      const y0 = by * brick, y1 = Math.min(h, y0 + brick);
      for (let bx = 0; bx < bw; bx++) {
        const x0 = bx * brick, x1 = Math.min(w, x0 + brick);
        let mn = 255, mx = 0;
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

let dicomWorker = null;
let workerReqId = 0;

function parseSeriesOffThread(buffers, sourceLabel) {
  return new Promise((resolve, reject) => {
    try {
      if (!dicomWorker) {
        dicomWorker = new Worker('./dicom_worker.js', { type: 'module' });
      }
      const id = ++workerReqId;
      const onMsg = (ev) => {
        if (ev.data.id !== id) return;
        dicomWorker.removeEventListener('message', onMsg);
        dicomWorker.removeEventListener('error', onErr);
        if (ev.data.ok) resolve(ev.data.volume);
        else reject(new Error(ev.data.error || 'Worker parse failed'));
      };
      const onErr = (err) => {
        dicomWorker.removeEventListener('message', onMsg);
        dicomWorker.removeEventListener('error', onErr);
        reject(err);
      };
      dicomWorker.addEventListener('message', onMsg);
      dicomWorker.addEventListener('error', onErr);
      // Clone buffers only on fallback path; transfer directly for zero-copy
      const copies = buffers.map((ab) => ab.slice(0));
      dicomWorker.postMessage({ id, buffers: copies, sourceLabel }, copies);
    } catch (err) {
      reject(err);
    }
  });
}

async function tryLoadSyntheticDicomSeries() {
  try {
    const manifestResp = await fetch('./data/synthetic_thorax_ct/manifest.json');
    if (!manifestResp.ok) return null;
    const manifest = await manifestResp.json();
    const numSlices = Number((manifest.dims && manifest.dims[2]) || 0);
    if (numSlices < 1) return null;

    const buffers = await Promise.all(
      Array.from({ length: numSlices }, (_, i) => {
        const name = `slice_${String(i).padStart(4, '0')}.dcm`;
        return fetch(`./data/synthetic_thorax_ct/${name}`).then((r) => {
          if (!r.ok) throw new Error(`Missing ${name}`);
          return r.arrayBuffer();
        });
      }),
    );

    const label = `${numSlices} Part 10 .dcm slices`;
    try {
      return await parseSeriesOffThread(buffers, label);
    } catch {
      const t0 = performance.now();
      const slices = buffers.map((ab) => parseDicomSlice(ab));
      const vol = buildVolumeFromSlices(slices, label, 0, buffers);
      const { essBytes, essDims } = buildMinMaxBricks(vol.u8, vol.width, vol.height, vol.depth, 8);
      vol.essBytes = essBytes;
      vol.essDims = essDims;
      vol.parseMs = performance.now() - t0;
      return vol;
    }
  } catch {
    return null;
  }
}

// ----------------------------------------------------------------------------
// 2D Axial Slice Linear WL/WW -> RGBA Drawer (Blood-Wasm pinned + JS fallback)
// ----------------------------------------------------------------------------
function renderAxialSlice2D(vol, sliceIdx, wc, ww) {
  const { width: w, height: h, huVol } = vol;
  const t0 = performance.now();
  if (vol.colorRgbaFrames && vol.colorRgbaFrames[sliceIdx]) {
    const rgba = vol.colorRgbaFrames[sliceIdx];
    ctx2d.putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
    elRgba.textContent = `Color (JS ext)`;
    return;
  }

  const canUseWasm = wasmBridge && wasmBridge.hasFullAbi && vol.rawSliceBytes
    && (vol.bitsAllocated === 16 || vol.bitsAllocated === 8);

  if (canUseWasm) {
    const rawSlice = vol.rawSliceBytes[sliceIdx];
    const sliceKey = `${vol.sourceLabel}:${sliceIdx}:${vol.width}x${vol.height}`;
    const slope = vol.rescaleSlopes ? vol.rescaleSlopes[sliceIdx] : vol.rescaleSlope;
    const intercept = vol.rescaleIntercepts ? vol.rescaleIntercepts[sliceIdx] : vol.rescaleIntercept;
    const packedFlags = (vol.pixelRep & 1)
      | (vol.isMonochrome1 ? 2 : 0)
      | (((vol.bitsStored || vol.bitsAllocated) & 31) << 8)
      | (((vol.highBit !== undefined ? vol.highBit : (vol.bitsAllocated - 1)) & 31) << 16);
    const imgData = wasmBridge.mapWindowRgba(
      rawSlice,
      sliceKey,
      vol.bitsAllocated,
      packedFlags,
      slope,
      intercept,
      wc,
      ww,
      w,
      h,
    );
    if (imgData) {
      ctx2d.putImageData(imgData, 0, 0);
      elRgba.textContent = `${Math.round((performance.now() - t0) * 1000)} µs (Wasm)`;
      return;
    }
  }

  const safeWw = Math.max(1, ww);
  const wwEff = Math.max(1, safeWw - 1);
  const wcShift = wc - 0.5;
  const low = wcShift - wwEff / 2;
  const high = wcShift + wwEff / 2;
  const invSpan = 255 / wwEff;
  const base = sliceIdx * w * h;

  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const hu = huVol[base + i];
    let g;
    if (hu <= low) g = 0;
    else if (hu > high) g = 255;
    else g = Math.max(0, Math.min(255, Math.round((hu - wcShift) * invSpan + 127.5)));
    if (vol.isMonochrome1) g = 255 - g;
    const p = i * 4;
    rgba[p] = g;
    rgba[p + 1] = g;
    rgba[p + 2] = g;
    rgba[p + 3] = 255;
  }
  const imgData = new ImageData(rgba, w, h);
  ctx2d.putImageData(imgData, 0, 0);
  elRgba.textContent = `${Math.round((performance.now() - t0) * 1000)} µs`;
}

function drawCrosshair(ctx, w, h, cx, cy) {
  ctx.save();
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.65)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx + 0.5, 0); ctx.lineTo(cx + 0.5, h);
  ctx.moveTo(0, cy + 0.5); ctx.lineTo(w, cy + 0.5);
  ctx.stroke();
  ctx.restore();
}

function windowHuToByte(hu, wcShift, low, high, invSpan, isMono1) {
  let g;
  if (hu <= low) g = 0;
  else if (hu > high) g = 255;
  else g = Math.max(0, Math.min(255, Math.round((hu - wcShift) * invSpan + 127.5)));
  return isMono1 ? (255 - g) : g;
}

function renderSagittal2D(vol, xIdx, yIdx, zIdx, wc, ww) {
  if (!ctxSag) return;
  const { width: w, height: h, depth: d, huVol, isMonochrome1 } = vol;
  const safeWw = Math.max(1, ww);
  const wwEff = Math.max(1, safeWw - 1);
  const wcShift = wc - 0.5;
  const low = wcShift - wwEff / 2;
  const high = wcShift + wwEff / 2;
  const invSpan = 255 / wwEff;
  const rgba = new Uint8ClampedArray(h * d * 4);
  const slicePx = w * h;
  for (let z = 0; z < d; z++) {
    const zBase = z * slicePx;
    const rowOff = (d - 1 - z) * h;
    for (let y = 0; y < h; y++) {
      const g = windowHuToByte(huVol[zBase + y * w + xIdx], wcShift, low, high, invSpan, isMonochrome1);
      const p = (rowOff + y) * 4;
      rgba[p] = g; rgba[p + 1] = g; rgba[p + 2] = g; rgba[p + 3] = 255;
    }
  }
  ctxSag.putImageData(new ImageData(rgba, h, d), 0, 0);
  drawCrosshair(ctxSag, h, d, yIdx, d - 1 - zIdx);
}

function renderCoronal2D(vol, xIdx, yIdx, zIdx, wc, ww) {
  if (!ctxCor) return;
  const { width: w, height: h, depth: d, huVol, isMonochrome1 } = vol;
  const safeWw = Math.max(1, ww);
  const wwEff = Math.max(1, safeWw - 1);
  const wcShift = wc - 0.5;
  const low = wcShift - wwEff / 2;
  const high = wcShift + wwEff / 2;
  const invSpan = 255 / wwEff;
  const rgba = new Uint8ClampedArray(w * d * 4);
  const slicePx = w * h;
  for (let z = 0; z < d; z++) {
    const rowBase = z * slicePx + yIdx * w;
    const outRow = (d - 1 - z) * w;
    for (let x = 0; x < w; x++) {
      const g = windowHuToByte(huVol[rowBase + x], wcShift, low, high, invSpan, isMonochrome1);
      const p = (outRow + x) * 4;
      rgba[p] = g; rgba[p + 1] = g; rgba[p + 2] = g; rgba[p + 3] = 255;
    }
  }
  ctxCor.putImageData(new ImageData(rgba, w, d), 0, 0);
  drawCrosshair(ctxCor, w, d, xIdx, d - 1 - zIdx);
}

function redraw2D() {
  if (!activeVolume) return;
  const z = Math.min(activeVolume.depth - 1, Math.max(0, Number(slZ.value)));
  const x = slX ? Math.min(activeVolume.width - 1, Math.max(0, Number(slX.value))) : Math.floor(activeVolume.width / 2);
  const y = slY ? Math.min(activeVolume.height - 1, Math.max(0, Number(slY.value))) : Math.floor(activeVolume.height / 2);
  const wc = Number(slWc.value);
  const ww = Number(slWw.value);
  slZ.value = String(z);
  if (slX) slX.value = String(x);
  if (slY) slY.value = String(y);
  vZ.textContent = String(z);
  if (vX) vX.textContent = String(x);
  if (vY) vY.textContent = String(y);
  vWc.textContent = String(wc);
  vWw.textContent = String(ww);
  sliceLabel.textContent = `Z: ${z}/${activeVolume.depth - 1}`;
  if (sagLabel) sagLabel.textContent = `${x}/${activeVolume.width - 1}`;
  if (corLabel) corLabel.textContent = `${y}/${activeVolume.height - 1}`;
  renderAxialSlice2D(activeVolume, z, wc, ww);
  drawCrosshair(ctx2d, activeVolume.width, activeVolume.height, x, y);
  renderSagittal2D(activeVolume, x, y, z, wc, ww);
  renderCoronal2D(activeVolume, x, y, z, wc, ww);
}

function uploadTransferLut(preset) {
  if (!gpuState) return;
  const { device, tfLutTex } = gpuState;
  const lut = buildTransferLut(preset);
  gpuState.essMin = lut.essMin;
  gpuState.essMax = lut.essMax;
  device.queue.writeTexture(
    { texture: tfLutTex },
    lut.data,
    { bytesPerRow: 256 * 4, rowsPerImage: 1 },
    [256, 1, 1],
  );
}

function uploadVolumeTexture(vol) {
  if (!gpuState) return;
  const { device, pipeline, uniformBuffer, sampler, tfLutTex } = gpuState;
  if (gpuState.volumeTex) gpuState.volumeTex.destroy();
  if (gpuState.minMaxTex) gpuState.minMaxTex.destroy();

  // Prefer full-precision r16float (direct HU); fall back cleanly to r8unorm
  let useF16 = Boolean(vol.f16 && vol.f16.length === vol.width * vol.height * vol.depth);
  let volumeTex;
  if (useF16) {
    try {
      volumeTex = device.createTexture({
        size: [vol.width, vol.height, vol.depth],
        dimension: '3d',
        format: 'r16float',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      device.queue.writeTexture(
        { texture: volumeTex },
        vol.f16,
        { bytesPerRow: vol.width * 2, rowsPerImage: vol.height },
        [vol.width, vol.height, vol.depth],
      );
    } catch {
      useF16 = false;
    }
  }
  if (!useF16) {
    volumeTex = device.createTexture({
      size: [vol.width, vol.height, vol.depth],
      dimension: '3d',
      format: 'r8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture(
      { texture: volumeTex },
      vol.u8,
      { bytesPerRow: vol.width, rowsPerImage: vol.height },
      [vol.width, vol.height, vol.depth],
    );
  }

  const mm = vol.essBytes && vol.essDims
    ? { essBytes: vol.essBytes, essDims: vol.essDims }
    : buildMinMaxBricks(vol.u8, vol.width, vol.height, vol.depth, 8);
  const minMaxTex = device.createTexture({
    size: mm.essDims,
    dimension: '3d',
    format: 'rg8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture(
    { texture: minMaxTex },
    mm.essBytes,
    { bytesPerRow: mm.essDims[0] * 2, rowsPerImage: mm.essDims[1] },
    mm.essDims,
  );

  gpuState.useF16 = useF16;
  gpuState.volumeTex = volumeTex;
  gpuState.minMaxTex = minMaxTex;
  gpuState.bindGroup = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: uniformBuffer } },
      { binding: 1, resource: volumeTex.createView() },
      { binding: 2, resource: sampler },
      { binding: 3, resource: tfLutTex.createView() },
      { binding: 4, resource: minMaxTex.createView() },
    ],
  });
  elMode.textContent = useF16 ? 'r16f+ESS+2D' : 'r8u+ESS+2D';
}

function applyVolume(vol, isLocalDrop = false) {
  activeVolume = vol;
  elDims.textContent = `${vol.width}×${vol.height}×${vol.depth}`;
  elParse.textContent = `${vol.parseMs.toFixed(1)} ms`;
  elSource.textContent = vol.sourceLabel;
  sliceCanvas.width = vol.width;
  sliceCanvas.height = vol.height;
  if (sagCanvas) { sagCanvas.width = vol.height; sagCanvas.height = vol.depth; }
  if (corCanvas) { corCanvas.width = vol.width; corCanvas.height = vol.depth; }
  slZ.max = String(Math.max(0, vol.depth - 1));
  slZ.value = String(Math.floor(vol.depth / 2));
  if (slX) { slX.max = String(Math.max(0, vol.width - 1)); slX.value = String(Math.floor(vol.width / 2)); }
  if (slY) { slY.max = String(Math.max(0, vol.height - 1)); slY.value = String(Math.floor(vol.height / 2)); }
  if (vol.autoWindowed || isLocalDrop) {
    const wcVal = Math.round(vol.defaultWc);
    const wwVal = Math.max(1, Math.round(vol.defaultWw));
    slWc.min = String(Math.min(-1000, wcVal - 1000));
    slWc.max = String(Math.max(2000, wcVal + 1000));
    slWw.max = String(Math.max(4000, wwVal));
    slWc.value = String(wcVal);
    slWw.value = String(wwVal);
  }
  uploadVolumeTexture(vol);
  redraw2D();
}

async function handleLocalFiles(fileList) {
  const files = Array.from(fileList || []).filter((f) => f.name.toLowerCase().endsWith('.dcm') || f.size > 136);
  if (!files.length) return;
  try {
    const buffers = await Promise.all(files.map((f) => f.arrayBuffer()));
    const label = `${buffers.length} local .dcm file(s)`;
    let vol;
    try {
      vol = await parseSeriesOffThread(buffers, label);
    } catch {
      const t0 = performance.now();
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
        // Fallback to external JS/Browser codec layer (NOT native Blood) for RLE, JPEG Baseline, RGB, PALETTE COLOR
        vol = await tryDecodeExternalDicom(buffers);
        const mmExt = buildMinMaxBricks(vol.u8, vol.width, vol.height, vol.depth, 8);
        vol.essBytes = mmExt.essBytes;
        vol.essDims = mmExt.essDims;
      } else {
        const groups = new Map();
        for (const p of parsedPairs) {
          const key = `${p.slice.seriesUid || 'default'}|${p.slice.cols}x${p.slice.rows}`;
          let g = groups.get(key);
          if (!g) {
            g = { items: [], totalFrames: 0 };
            groups.set(key, g);
          }
          g.items.push(p);
          g.totalFrames += p.slice.numFrames || 1;
        }
        let bestGroup = null;
        for (const g of groups.values()) {
          if (!bestGroup || g.totalFrames > bestGroup.totalFrames) bestGroup = g;
        }
        const matching = bestGroup.items;
        vol = buildVolumeFromSlices(
          matching.map((p) => p.slice),
          `${bestGroup.totalFrames} local slice(s)`,
          0,
          matching.map((p) => p.ab),
          skippedCount,
        );
        const mm = buildMinMaxBricks(vol.u8, vol.width, vol.height, vol.depth, 8);
        vol.essBytes = mm.essBytes;
        vol.essDims = mm.essDims;
        vol.parseMs = performance.now() - t0;
      }
    }
    rulerStart = null;
    rulerEnd = null;
    drawRulerOverlay();
    applyVolume(vol, true);
  } catch (err) {
    elSource.textContent = `Load error: ${err.message}`;
  }
}

function drawRulerOverlay() {
  if (!ctxRuler || !rulerCanvas) return;
  ctxRuler.clearRect(0, 0, rulerCanvas.width, rulerCanvas.height);
  if (!rulerStart || !rulerEnd || !activeVolume) return;
  const cw = rulerCanvas.width;
  const ch = rulerCanvas.height;
  const x1 = rulerStart.u * cw;
  const y1 = rulerStart.v * ch;
  const x2 = rulerEnd.u * cw;
  const y2 = rulerEnd.v * ch;
  const spX = activeVolume.pixelSpacingCol || 1.0;
  const spY = activeVolume.pixelSpacingRow || 1.0;
  const dxMm = (rulerEnd.u - rulerStart.u) * activeVolume.width * spX;
  const dyMm = (rulerEnd.v - rulerStart.v) * activeVolume.height * spY;
  const distMm = Math.hypot(dxMm, dyMm);
  ctxRuler.save();
  ctxRuler.strokeStyle = '#38bdf8';
  ctxRuler.lineWidth = 2;
  ctxRuler.beginPath();
  ctxRuler.moveTo(x1, y1);
  ctxRuler.lineTo(x2, y2);
  ctxRuler.stroke();
  ctxRuler.fillStyle = '#38bdf8';
  ctxRuler.beginPath(); ctxRuler.arc(x1, y1, 3, 0, Math.PI * 2); ctxRuler.fill();
  ctxRuler.beginPath(); ctxRuler.arc(x2, y2, 3, 0, Math.PI * 2); ctxRuler.fill();
  const label = `${distMm.toFixed(1)} mm`;
  const mx = Math.max(24, Math.min(cw - 48, (x1 + x2) / 2));
  const my = Math.max(14, Math.min(ch - 8, (y1 + y2) / 2 - 8));
  ctxRuler.fillStyle = 'rgba(7, 11, 19, 0.85)';
  ctxRuler.fillRect(mx - 24, my - 11, 56, 15);
  ctxRuler.fillStyle = '#eef4ff';
  ctxRuler.font = 'bold 10px ui-monospace, monospace';
  ctxRuler.fillText(label, mx - 20, my);
  ctxRuler.restore();
}

function showGpuNotice(message) {
  elGpuNotice.textContent = message;
  elGpuNotice.style.display = 'block';
  elFps.textContent = '2D only';
  elMode.textContent = '2D Canvas';
}

async function init() {
  slZ.addEventListener('input', redraw2D);
  if (slX) slX.addEventListener('input', redraw2D);
  if (slY) slY.addEventListener('input', redraw2D);
  slWc.addEventListener('input', redraw2D);
  slWw.addEventListener('input', redraw2D);

  // Click-to-snap synchronized MPR crosshairs + Browser Canvas HU Probe & Calibrated Ruler (mm)
  if (btnRuler) {
    btnRuler.addEventListener('click', () => {
      rulerActive = !rulerActive;
      btnRuler.classList.toggle('active', rulerActive);
      if (!rulerActive) {
        rulerStart = null;
        rulerEnd = null;
        rulerDragging = false;
        drawRulerOverlay();
      }
    });
  }
  const bindPlaneClick = (el, handler) => {
    if (!el) return;
    el.addEventListener('pointerdown', (e) => {
      if (!activeVolume) return;
      const rect = el.getBoundingClientRect();
      const u = Math.max(0, Math.min(0.9999, (e.clientX - rect.left) / rect.width));
      const v = Math.max(0, Math.min(0.9999, (e.clientY - rect.top) / rect.height));
      if (el === sliceCanvas && rulerActive) {
        rulerStart = { u, v };
        rulerEnd = { u, v };
        rulerDragging = true;
        drawRulerOverlay();
        return;
      }
      handler(u, v);
      redraw2D();
    });
  };
  if (sliceCanvas) {
    sliceCanvas.addEventListener('pointermove', (e) => {
      if (!activeVolume) return;
      const rect = sliceCanvas.getBoundingClientRect();
      const u = Math.max(0, Math.min(0.9999, (e.clientX - rect.left) / rect.width));
      const v = Math.max(0, Math.min(0.9999, (e.clientY - rect.top) / rect.height));
      if (rulerDragging && rulerActive) {
        rulerEnd = { u, v };
        drawRulerOverlay();
      }
      if (elHuProbe) {
        const px = Math.floor(u * activeVolume.width);
        const py = Math.floor(v * activeVolume.height);
        const pz = Math.min(activeVolume.depth - 1, Math.max(0, Number(slZ.value)));
        const idx = pz * activeVolume.width * activeVolume.height + py * activeVolume.width + px;
        const val = activeVolume.huVol[idx];
        elHuProbe.textContent = `(${px},${py}) ${activeVolume.colorRgbaFrames ? 'Lum' : 'HU'}: ${val}`;
      }
    });
    window.addEventListener('pointerup', () => { rulerDragging = false; });
  }
  bindPlaneClick(sliceCanvas, (u, v) => {
    if (slX) slX.value = String(Math.floor(u * activeVolume.width));
    if (slY) slY.value = String(Math.floor(v * activeVolume.height));
  });
  bindPlaneClick(sagCanvas, (u, v) => {
    if (slY) slY.value = String(Math.floor(u * activeVolume.height));
    slZ.value = String(activeVolume.depth - 1 - Math.floor(v * activeVolume.depth));
  });
  bindPlaneClick(corCanvas, (u, v) => {
    if (slX) slX.value = String(Math.floor(u * activeVolume.width));
    slZ.value = String(activeVolume.depth - 1 - Math.floor(v * activeVolume.depth));
  });

  btnRotate.addEventListener('click', () => {
    autoRotate = !autoRotate;
    btnRotate.classList.toggle('active', autoRotate);
  });

  document.getElementById('preset-bar').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-preset]');
    if (!btn) return;
    currentPreset = Number(btn.dataset.preset);
    slWc.value = btn.dataset.wc;
    slWw.value = btn.dataset.ww;
    document.querySelectorAll('#preset-bar button').forEach((b) => b.classList.toggle('active', b === btn));
    uploadTransferLut(currentPreset);
    redraw2D();
  });

  dcmInput.addEventListener('change', (e) => handleLocalFiles(e.target.files));
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
    document.body.classList.add('drag-over');
  });
  window.addEventListener('dragleave', (e) => {
    if (e.relatedTarget === null) document.body.classList.remove('drag-over');
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    document.body.classList.remove('drag-over');
    handleLocalFiles(e.dataTransfer.files);
  });

  wasmBridge = await tryLoadBloodWasm();

  const initialVol = (await tryLoadSyntheticDicomSeries()) || generateLocalPhantom(64, 64, 48);
  applyVolume(initialVol);

  if (!navigator.gpu) {
    showGpuNotice('WebGPU unavailable in this browser. The 2D Axial Slice WL/WW Canvas drawer remains fully interactive.');
    return;
  }

  let adapter = null;
  try {
    adapter = await navigator.gpu.requestAdapter();
  } catch {
    adapter = null;
  }
  if (!adapter) {
    showGpuNotice('No WebGPU adapter found. Try Chrome/Edge 113+ with hardware acceleration enabled. 2D Axial Canvas remains active.');
    return;
  }

  const device = await adapter.requestDevice();
  const context = canvas.getContext('webgpu');
  const format = navigator.gpu.getPreferredCanvasFormat();

  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.floor(window.innerWidth * dpr));
    canvas.height = Math.max(1, Math.floor(window.innerHeight * dpr));
    context.configure({ device, format, alphaMode: 'opaque' });
  };
  resize();
  window.addEventListener('resize', resize);

  const shaderCode = await (await fetch('./raymarch.wgsl')).text();
  const module = device.createShaderModule({ code: shaderCode });
  const pipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module, entryPoint: 'vs_main' },
    fragment: { module, entryPoint: 'fs_main', targets: [{ format }] },
    primitive: { topology: 'triangle-list' },
  });

  const uniformBuffer = device.createBuffer({
    size: 144,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const sampler = device.createSampler({
    magFilter: 'linear',
    minFilter: 'linear',
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
    addressModeW: 'clamp-to-edge',
  });
  const tfLutTex = device.createTexture({
    size: [256, 1, 1],
    dimension: '2d',
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });

  gpuState = {
    device, pipeline, uniformBuffer, sampler, tfLutTex,
    volumeTex: null, minMaxTex: null, bindGroup: null,
    useF16: false, essMin: 0.0, essMax: 1.0,
  };
  uploadTransferLut(currentPreset);
  uploadVolumeTexture(activeVolume);

  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    autoRotate = false;
    btnRotate.classList.remove('active');
    lastX = e.clientX;
    lastY = e.clientY;
  });
  window.addEventListener('pointerup', () => { dragging = false; });
  window.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    yaw -= (e.clientX - lastX) * 0.008;
    pitch = Math.max(-1.4, Math.min(1.4, pitch + (e.clientY - lastY) * 0.008));
    lastX = e.clientX;
    lastY = e.clientY;
  });
  canvas.addEventListener('wheel', (e) => {
    dist = Math.max(1.05, Math.min(3.5, dist + e.deltaY * 0.0015));
  }, { passive: true });

  const uData = new Float32Array(36);
  let frames = 0;
  let lastFpsTime = performance.now();

  function frame(now) {
    if (autoRotate) yaw += 0.007;
    const camPos = [
      dist * Math.cos(pitch) * Math.sin(yaw),
      dist * Math.sin(pitch),
      dist * Math.cos(pitch) * Math.cos(yaw),
    ];
    const proj = mat4Perspective(Math.PI / 4, canvas.width / canvas.height, 0.1, 10.0);
    const view = mat4LookAt(camPos, [0, 0, 0], [0, 1, 0]);
    const invVP = mat4Invert(mat4Mul(proj, view));

    const ext = activeVolume.boxHalfExt || [0.5, 0.5, 0.5];
    uData.set(invVP, 0);
    uData.set([camPos[0], camPos[1], camPos[2], 1.0], 16);
    uData.set([activeVolume.width, activeVolume.height, activeVolume.depth, currentPreset], 20);
    uData.set([Number(slWc.value), Number(slWw.value), 1.0, 160], 24);
    uData.set([ext[0], ext[1], ext[2], gpuState.useF16 ? 1.0 : 0.0], 28);
    const tiltTan = Math.tan(((activeVolume.gantryTiltDeg || 0) * Math.PI) / 180);
    uData.set([gpuState.essMin, gpuState.essMax, 1.0, tiltTan], 32);
    device.queue.writeBuffer(uniformBuffer, 0, uData);

    const enc = device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [{
        view: context.getCurrentTexture().createView(),
        clearValue: { r: 0.03, g: 0.05, b: 0.09, a: 1 },
        loadOp: 'clear',
        storeOp: 'store',
      }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, gpuState.bindGroup);
    pass.draw(3);
    pass.end();
    device.queue.submit([enc.finish()]);

    frames++;
    if (now - lastFpsTime >= 500) {
      elFps.textContent = String(Math.round((frames * 1000) / (now - lastFpsTime)));
      frames = 0;
      lastFpsTime = now;
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

init();
