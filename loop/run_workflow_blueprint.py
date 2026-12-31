"""Antigravity Dynamic Workflow (/run-workflow) Blueprint (v2)."""

WORKFLOW_SPEC = {
    "name": "blood-dicom-webgpu-2d-native-linkedin-build",
    "phases": [
        {
            "phase": "1_bootstrap_and_baseline",
            "mode": "sequential",
            "tasks": [
                "Run `python3 loop/neon_orchestrator_loop.py --init`.",
                "Call MCP `check_blood_toolchain`, `generate_synthetic_dicom_phantom`, and `benchmark_windowing_rgba`.",
                "Inspect `blood --version` and read `skills/blood/SKILL.md` if Blood is installed.",
            ],
        },
        {
            "phase": "2_parallel_build",
            "mode": "parallel",
            "workers": [
                {
                    "role": "@blood-core",
                    "scope": "src/parser.blood + src/windowing.blood (Explicit VR LE parser + MemFs tests + refinement types + WL/WW RGBA & u8 volume mappers + Wasm exports)",
                    "verify": "blood check && blood test && compile .wasm + log via MCP measure_wasm_and_benchmark",
                },
                {
                    "role": "@web-dual-viewer",
                    "scope": "web/ (promote starter/web/: WebGPU 3D CT raymarcher + synchronized 2D Axial Canvas WL/WW drawer + zero-copy Wasm views + HUD)",
                    "verify": "MCP validate_wgsl_and_web_bundle passes cleanly",
                },
                {
                    "role": "@optional-native-and-linkedin",
                    "scope": "docs/LINKEDIN_POST_FINAL.md + optional Path B native pkg/ui slider app + FFmpeg video export commands",
                    "verify": "Real metrics populated, non-diagnostic disclaimer present",
                },
            ],
        },
        {
            "phase": "3_audit_and_ratchet",
            "mode": "sequential",
            "tasks": [
                "Run `python3 loop/neon_orchestrator_loop.py --verify --strict`.",
                "Confirm zero .bl files, zero std.Unsafe in pure parser/windowing modules, WGSL uniformity, and live 2D+3D rendering.",
            ],
        },
    ],
}

if __name__ == "__main__":
    import json
    print(json.dumps(WORKFLOW_SPEC, indent=2))
