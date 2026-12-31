# Public CT Datasets & Clinical Hounsfield Unit Presets

## Free Public Datasets (Zero PHI Risk)
- **Built-in Synthetic Thorax CT Phantom:** Generated in <1s via MCP `generate_synthetic_dicom_phantom` (`1.2.840.10008.1.2.1` Explicit VR LE).
- **NCI Imaging Data Commons (IDC):** `https://datacommons.cancer.gov/repository/imaging-data-commons` (>95% CC-BY, no registration).
- **The Cancer Imaging Archive (TCIA):** `https://www.cancerimagingarchive.net/`.
- **Open SciVis Datasets:** `http://klacansky.com/open-scivis-datasets/`.
- **OsiriX Sample Library:** `https://www.osirix-viewer.com/resources/dicom-image-library/` (JPEG 2000 compressed — run MCP `decompress_dicom_series` or optional local FFI OpenJPEG wrapper).

## Standard Clinical CT Window Presets
| Preset | Window Center (WL) | Window Width (WW) | Focus |
|---|---|---|---|
| **Cortical Bone** | `+400 HU` | `1800 HU` | Ribs, spine, sternum, skull |
| **Soft Tissue** | `+50 HU` | `350 HU` | Mediastinum, muscle, organs |
| **Lung Parenchyma** | `-600 HU` | `1500 HU` | Airways, parenchyma |
| **Angio / Contrast** | `+300 HU` | `600 HU` | Heart chambers, aorta |
