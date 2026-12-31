# Dual-Loop Convergence Architecture (v2)

1. **Inner Deterministic Stop-Hook Loop (`.agents/hooks/stop_verification_loop.py`):**
   Armed by `python3 loop/neon_orchestrator_loop.py --init`, runs `verify_bundle.py --json` on Stop events, and continues automatically (capped at 5 iterations) until all 5 gates (`dicom_dataset`, `webgpu_and_2d_bundle`, `blood_source`, `metrics_ledger`, `linkedin_assets`) pass.
2. **Outer Metric-Ratchet Loop (`loop/neon_orchestrator_loop.py`):**
   Tracks `gzip_bytes`, `parse_ms`, and `rgba_map_us` in `loop/metrics_ledger.json` and flags >10% Wasm bloat or >20% latency regressions.
