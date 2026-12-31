// Zero-Server Blood-Wasm + WebGPU 3D Raymarcher + 2D Axial RGBA Canvas (v2)

const canvas = document.getElementById('gpu-canvas');
const sliceCanvas = document.getElementById('slice-canvas');
const ctx2d = sliceCanvas.getContext('2d');

const elFps = document.getElementById('m-fps');
const elParse = document.getElementById('m-parse');
const elRgba = document.getElementById('m-rgba');
const elWasm = document.getElementById('m-wasm');
const elDims = document.getElementById('m-dims');
const slZ = document.getElementById('sl-z');
const slWc = document.getElementById('sl-wc');
const slWw = document.getElementById('sl-ww');
const vZ = document.getElementById('v-z');
const vWc = document.getElementById('v-wc');
const vWw = document.getElementById('v-ww');
const sliceLabel = document.getElementById('slice-label');

let currentPreset = 0;
let yaw = 0.65, pitch = 0.25, dist = 1.95;
let autoRotate = true, dragging = false, lastX = 0, lastY = 0;

function mat4Perspective(fovY, aspect, near, far) {
  const f = 1.0 / Math.tan(fovY / 2), nf = 1 / (near - far);
  return new Float32Array([f / aspect,0,0,0, 0,f,0,0, 0,0,far*nf,-1, 0,0,far*near*nf,0]);
}
function mat4LookAt(eye, target, up) {
  let zx = eye[0]-target[0], zy = eye[1]-target[1], zz = eye[2]-target[2];
  let zl = Math.hypot(zx,zy,zz); zx/=zl; zy/=zl; zz/=zl;
  let xx = up[1]*zz - up[2]*zy, xy = up[2]*zx - up[0]*zz, xz = up[0]*zy - up[1]*zx;
  let xl = Math.hypot(xx,xy,xz); xx/=xl; xy/=xl; xz/=xl;
  const yx = zy*xz - zz*xy, yy = zz*xx - zx*xz, yz = zx*xy - zy*xx;
  return new Float32Array([
    xx,yx,zx,0, xy,yy,zy,0, xz,yz,zz,0,
    -(xx*eye[0]+xy*eye[1]+xz*eye[2]),
    -(yx*eye[0]+yy*eye[1]+yz*eye[2]),
    -(zx*eye[0]+zy*eye[1]+zz*eye[2]), 1
  ]);
}
function mat4Mul(a, b) {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++)
      out[c*4+r] = a[r]*b[c*4] + a[4+r]*b[c*4+1] + a[8+r]*b[c*4+2] + a[12+r]*b[c*4+3];
  return out;
}
function mat4Invert(m) {
  const inv = new Float32Array(16);
  inv[0]  =  m[5]*m[10]*m[15] - m[5]*m[11]*m[14] - m[9]*m[6]*m[15] + m[9]*m[7]*m[14] + m[13]*m[6]*m[11] - m[13]*m[7]*m[10];
  inv[4]  = -m[4]*m[10]*m[15] + m[4]*m[11]*m[14] + m[8]*m[6]*m[15] - m[8]*m[7]*m[14] - m[12]*m[6]*m[11] + m[12]*m[7]*m[10];
  inv[8]  =  m[4]*m[9]*m[15]  - m[4]*m[11]*m[13] - m[8]*m[5]*m[15] + m[8]*m[7]*m[13] + m[12]*m[5]*m[11] - m[12]*m[7]*m[9];
  inv[12] = -m[4]*m[9]*m[14]  + m[4]*m[10]*m[13] + m[8]*m[5]*m[14] - m[8]*m[6]*m[13] - m[12]*m[5]*m[10] + m[12]*m[6]*m[9];
  inv[1]  = -m[1]*m[10]*m[15] + m[1]*m[11]*m[14] + m[9]*m[2]*m[15] - m[9]*m[3]*m[14] - m[13]*m[2]*m[11] + m[13]*m[3]*m[10];
  inv[5]  =  m[0]*m[10]*m[15] - m[0]*m[11]*m[14] - m[8]*m[2]*m[15] + m[8]*m[3]*m[14] + m[12]*m[2]*m[11] - m[12]*m[3]*m[10];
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
  elParse.textContent = `${(performance.now() - t0).toFixed(1)} ms`;
  return { u8, huVol, width: w, height: h, depth: d };
}

// 2D Axial Slice Linear WL/WW -> RGBA mapper (mirrors src/windowing.blood)
function renderAxialSlice2D(vol, sliceIdx, wc, ww) {
  const { width: w, height: h, huVol } = vol;
  const t0 = performance.now();
  const rgba = new Uint8ClampedArray(w * h * 4);
  const low = wc - 0.5 - (ww - 1) / 2;
  const high = wc - 0.5 + (ww - 1) / 2;
  const invSpan = 255 / Math.max(1, ww - 1);
  const base = sliceIdx * w * h;

  for (let i = 0; i < w * h; i++) {
    const hu = huVol[base + i];
    let g;
    if (hu <= low) g = 0;
    else if (hu > high) g = 255;
    else g = Math.max(0, Math.min(255, Math.round((hu - (wc - 0.5)) * invSpan + 127.5)));
    const p = i * 4;
    rgba[p] = g; rgba[p + 1] = g; rgba[p + 2] = g; rgba[p + 3] = 255;
  }
  const imgData = new ImageData(rgba, w, h);
  ctx2d.putImageData(imgData, 0, 0);
  elRgba.textContent = `${Math.round((performance.now() - t0) * 1000)} µs`;
}

async function tryLoadBloodWasm() {
  try {
    const resp = await fetch('./blood_dicom.wasm');
    if (!resp.ok) return null;
    const { instance } = await WebAssembly.instantiateStreaming(resp, {});
    elWasm.textContent = 'Blood Wasm active';
    return instance.exports;
  } catch {
    return null;
  }
}

async function init() {
  const vol = generateLocalPhantom(64, 64, 48);
  elDims.textContent = `${vol.width}×${vol.height}×${vol.depth}`;
  sliceCanvas.width = vol.width;
  sliceCanvas.height = vol.height;
  slZ.max = String(vol.depth - 1);

  const redraw2D = () => {
    const z = Number(slZ.value), wc = Number(slWc.value), ww = Number(slWw.value);
    vZ.textContent = z; vWc.textContent = wc; vWw.textContent = ww;
    sliceLabel.textContent = `Z: ${z}/${vol.depth - 1}`;
    renderAxialSlice2D(vol, z, wc, ww);
  };
  slZ.addEventListener('input', redraw2D);
  slWc.addEventListener('input', redraw2D);
  slWw.addEventListener('input', redraw2D);
  redraw2D();

  await tryLoadBloodWasm();

  if (!navigator.gpu) {
    elFps.textContent = 'No WebGPU';
    return;
  }
  const adapter = await navigator.gpu.requestAdapter();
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

  const uniformBuffer = device.createBuffer({ size: 112, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const sampler = device.createSampler({
    magFilter: 'linear', minFilter: 'linear',
    addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', addressModeW: 'clamp-to-edge',
  });

  const volumeTex = device.createTexture({
    size: [vol.width, vol.height, vol.depth],
    dimension: '3d',
    format: 'r8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture(
    { texture: volumeTex },
    vol.u8,
    { bytesPerRow: vol.width, rowsPerImage: vol.height },
    [vol.width, vol.height, vol.depth]
  );

  const bindGroup = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: uniformBuffer } },
      { binding: 1, resource: volumeTex.createView() },
      { binding: 2, resource: sampler },
    ],
  });

  document.getElementById('preset-bar').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-preset]');
    if (!btn) return;
    currentPreset = Number(btn.dataset.preset);
    slWc.value = btn.dataset.wc;
    slWw.value = btn.dataset.ww;
    document.querySelectorAll('#preset-bar button').forEach((b) => b.classList.toggle('active', b === btn));
    redraw2D();
  });

  canvas.addEventListener('pointerdown', (e) => { dragging = true; autoRotate = false; lastX = e.clientX; lastY = e.clientY; });
  window.addEventListener('pointerup', () => { dragging = false; });
  window.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    yaw -= (e.clientX - lastX) * 0.008;
    pitch = Math.max(-1.4, Math.min(1.4, pitch + (e.clientY - lastY) * 0.008));
    lastX = e.clientX; lastY = e.clientY;
  });
  canvas.addEventListener('wheel', (e) => {
    dist = Math.max(1.05, Math.min(3.5, dist + e.deltaY * 0.0015));
  }, { passive: true });

  const uData = new Float32Array(28);
  let frames = 0, lastFpsTime = performance.now();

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

    uData.set(invVP, 0);
    uData.set([camPos[0], camPos[1], camPos[2], 1.0], 16);
    uData.set([vol.width, vol.height, vol.depth, currentPreset], 20);
    uData.set([Number(slWc.value), Number(slWw.value), 1.0, 160], 24);
    device.queue.writeBuffer(uniformBuffer, 0, uData);

    const enc = device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [{
        view: context.getCurrentTexture().createView(),
        clearValue: { r: 0.03, g: 0.05, b: 0.09, a: 1 },
        loadOp: 'clear', storeOp: 'store',
      }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(3);
    pass.end();
    device.queue.submit([enc.finish()]);

    frames++;
    if (now - lastFpsTime >= 500) {
      elFps.textContent = Math.round((frames * 1000) / (now - lastFpsTime));
      frames = 0;
      lastFpsTime = now;
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

init();
