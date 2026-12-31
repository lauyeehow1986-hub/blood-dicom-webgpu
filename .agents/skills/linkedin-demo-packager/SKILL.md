---
name: linkedin-demo-packager
description: Package the Blood-Wasm + WebGPU 3D & 2D DICOM prototype (plus optional native pkg/ui split-screen) for a high-engagement LinkedIn launch, including live telemetry HUD polish, Cloudflare Pages / GitHub Pages deployment, OBS + FFmpeg video encoding commands, and developer-authentic post copy with non-diagnostic disclaimers.
---

# LinkedIn Demo Packager Skill (v2)

## Deliverables
1. **Verify Dual-View Telemetry HUD:** Confirm `web/index.html` cleanly shows `FPS`, `Parse ms`, `2D WL/WW µs`, `Wasm gzip KB`, `Volume dims`, active 3D HU preset, and the interactive 2D Axial Slice + WL/WW drawer.
2. **Verify Static Hosting Headers:** Ensure `web/_headers` sets COOP/COEP for Cloudflare Pages (or document `coi-serviceworker` for GitHub Pages).
3. **Generate Video Encoding Commands:** Read [references/linkedin_video_specs.md](references/linkedin_video_specs.md) or call MCP `export_linkedin_video_command` for `16:9` and `4:5` MP4 exports.
4. **Draft `docs/LINKEDIN_POST_FINAL.md`:** Use ONLY real measured numbers from `loop/metrics_ledger.json` and include the explicit non-diagnostic / pre-alpha disclaimer.
