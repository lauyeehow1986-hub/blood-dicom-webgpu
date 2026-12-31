#!/usr/bin/env node
/**
 * Live real-Chrome WebGPU stress test + screenshot capture using Node 25 native WebSocket CDP.
 * Tests all 6 unseen open-source workloads against http://127.0.0.1:8080, verifies live HUD
 * readouts, captures high-res viewport PNGs for the LinkedIn HyperFrames video, and measures RAM.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ASSETS_DIR = path.join(ROOT, 'video', 'linkedin-demo', 'assets');
const OUT_JSON = path.join(ROOT, 'loop', 'live_chrome_stress.json');
const CHROME_EXE = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9333;

fs.mkdirSync(ASSETS_DIR, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }
  async open() {
    if (this.ws.readyState === 1) return;
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() {
    this.ws.close();
  }
}

async function waitForEndpoint(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch {}
    await sleep(300);
  }
  throw new Error(`Timed out waiting for CDP endpoint ${url}`);
}

async function main() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blood-chrome-cdp-'));
  const chrome = spawn(CHROME_EXE, [
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1600,900',
    'http://127.0.0.1:8080',
  ], { stdio: 'ignore' });

  let cdp = null;
  const results = [];
  try {
    const list = await waitForEndpoint(`http://127.0.0.1:${PORT}/json/list`);
    const page = list.find((t) => t.type === 'page' && t.url.includes('127.0.0.1:8080')) || list.find((t) => t.type === 'page');
    if (!page) throw new Error('No page target found');

    cdp = new CdpClient(page.webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send('Page.enable');
    await cdp.send('DOM.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });

    const evalText = async (expr) => {
      const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      return r.result?.value;
    };
    const readHud = async () => evalText(`(() => ({
      fps: document.getElementById('m-fps')?.textContent?.trim(),
      parse: document.getElementById('m-parse')?.textContent?.trim(),
      rgba: document.getElementById('m-rgba')?.textContent?.trim(),
      wasm: document.getElementById('m-wasm')?.textContent?.trim(),
      dims: document.getElementById('m-dims')?.textContent?.trim(),
      mode: document.getElementById('m-mode')?.textContent?.trim(),
      source: document.getElementById('m-source')?.textContent?.trim(),
      wc: document.getElementById('v-wc')?.textContent?.trim(),
      ww: document.getElementById('v-ww')?.textContent?.trim(),
      gpuNoticeVisible: document.getElementById('gpu-notice')?.style?.display === 'block',
    }))()`);
    const shot = async (filename) => {
      const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
      const dst = path.join(ASSETS_DIR, filename);
      fs.writeFileSync(dst, Buffer.from(r.data, 'base64'));
      return dst;
    };
    const setFiles = async (absFiles) => {
      const doc = await cdp.send('DOM.getDocument', { depth: -1 });
      const q = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#dcm-input' });
      if (!q.nodeId) throw new Error('#dcm-input not found');
      await cdp.send('DOM.setFileInputFiles', { nodeId: q.nodeId, files: absFiles });
      // Wait for async worker parse + WebGPU upload
      await sleep(1600);
    };
    const listDcm = (relDir) => fs.readdirSync(path.join(ROOT, relDir))
      .filter((f) => f.toLowerCase().endsWith('.dcm'))
      .sort()
      .map((f) => path.join(ROOT, relDir, f));

    // Wait for initial synthetic thorax CT + WebGPU + Wasm
    await sleep(3000);
    const hud0 = await readHud();
    await shot('blood_synthetic_thorax.png');
    results.push({ step: '1_synthetic_thorax_ct', hud: hud0, screenshot: 'video/linkedin-demo/assets/blood_synthetic_thorax.png' });
    console.log('STEP1:', JSON.stringify(hud0));

    // Step 2: Unseen Philips clinical CT S2020 (31 real 512x512 + DIRFILE.dcm)
    const s2020Files = listDcm('data/unseen_ood/series/In_Philips_S21570_S2020');
    const t2 = Date.now();
    await setFiles(s2020Files);
    await sleep(1200);
    const hud2 = await readHud();
    // Click Soft Tissue preset for crisp brain/phantom view too? Bone first shows skull cleanly!
    await shot('blood_philips_s2020.png');
    results.push({ step: '2_philips_s2020_31_slices', file_count: s2020Files.length, wall_ms: Date.now() - t2, hud: hud2, screenshot: 'video/linkedin-demo/assets/blood_philips_s2020.png' });
    console.log('STEP2:', JSON.stringify(hud2));

    // Step 3: Unseen tilted Philips CT S3010 (16.5° tilt + non-uniform Z + DIRFILE)
    const s3010Files = listDcm('data/unseen_ood/series/In_Philips_S21610_S3010');
    const t3 = Date.now();
    await setFiles(s3010Files);
    await sleep(1200);
    const hud3 = await readHud();
    await shot('blood_philips_s3010_tilt.png');
    results.push({ step: '3_philips_s3010_tilted', file_count: s3010Files.length, wall_ms: Date.now() - t3, hud: hud3, screenshot: 'video/linkedin-demo/assets/blood_philips_s3010_tilt.png' });
    console.log('STEP3:', JSON.stringify(hud3));

    // Step 4: Unseen 16-frame MR (multiframe-test1.dcm)
    await setFiles([path.join(ROOT, 'data/unseen_ood/single/dwv_unseen_multiframe-test1.dcm')]);
    await sleep(1000);
    const hud4 = await readHud();
    await shot('blood_multiframe_mr.png');
    results.push({ step: '4_multiframe_mr_16f', hud: hud4, screenshot: 'video/linkedin-demo/assets/blood_multiframe_mr.png' });
    console.log('STEP4:', JSON.stringify(hud4));

    // Step 5: Unseen CR MONOCHROME1 chest X-ray
    await setFiles([path.join(ROOT, 'data/unseen_ood/single/dwv_unseen_gdcm-CR-MONO1-10-chest.dcm')]);
    await sleep(800);
    const hud5 = await readHud();
    await shot('blood_cr_mono1.png');
    results.push({ step: '5_cr_monochrome1', hud: hud5, screenshot: 'video/linkedin-demo/assets/blood_cr_mono1.png' });
    console.log('STEP5:', JSON.stringify(hud5));

    // Step 6: Unseen RGB Ultrasound (must cleanly reject without crash!)
    await setFiles([path.join(ROOT, 'data/unseen_ood/single/pydicom_unseen_SC_rgb.dcm')]);
    await sleep(600);
    const hud6 = await readHud();
    results.push({ step: '6_rgb_clean_reject', hud: hud6 });
    console.log('STEP6:', JSON.stringify(hud6));

    // Measure Chrome total WorkingSet64 across its child processes (best effort)
    let chromeWsMb = null;
    try {
      const out = execSync(`powershell -NoProfile -Command "$p = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${path.basename(userDataDir)}*' }; $ids = $p.ProcessId; if ($ids) { [math]::Round(((Get-Process -Id $ids -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum).Sum / 1MB), 2) }"`, { encoding: 'utf8' }).trim();
      chromeWsMb = Number(out) || null;
    } catch {}

    // Also record a crisp 5s animated sequence of Philips S2020? Wait: do Bone + Soft Tissue frames for video!
    await setFiles(s2020Files);
    await evalText(`document.querySelector('#preset-bar button[data-preset="1"]')?.click()`);
    await sleep(600);
    await shot('blood_philips_s2020_soft.png');

    const report = {
      timestamp_utc: new Date().toISOString(),
      chrome_total_ws_mb: chromeWsMb,
      steps: results,
    };
    fs.writeFileSync(OUT_JSON, JSON.stringify(report, null, 2) + '\n', 'utf8');
    console.log('SAVED_REPORT:', OUT_JSON, 'CHROME_WS_MB:', chromeWsMb);
  } finally {
    if (cdp) cdp.close();
    try { chrome.kill(); } catch {}
    await sleep(400);
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
