suppressPackageStartupMessages({
  library(dicomtk)
  library(jsonlite)
})
v <- read_dicom_volume("data/unseen_ood/series/In_Philips_S21570_S2020", warn = FALSE)
cat("VOL_CLASS:", paste(class(v), collapse=","), "\n")
cat("VOL_NAMES:", paste(names(v), collapse=","), "\n")
if (!is.null(v$pixels)) cat("VOL_DIM_PIXELS:", dim(v$pixels), "\n")
if (!is.null(v$array)) cat("VOL_DIM_ARRAY:", dim(v$array), "\n")
if (!is.null(v$volume)) cat("VOL_DIM_VOLUME:", dim(v$volume), "\n")
if (!is.null(v$voxels)) cat("VOL_DIM_VOXELS:", dim(v$voxels), "\n")
if (!is.null(v$spacing)) cat("VOL_SPACING:", v$spacing, "\n")

p <- read_dicom_pixels("data/unseen_ood/single/dicomParser_CT1_UNC.explicit_little_endian.dcm", frame = 0L, rescale = TRUE)
invisible(dicom_window(p, center = 400, width = 1800))
t0 <- as.numeric(Sys.time())
for (i in seq_len(200)) invisible(dicom_window(p, center = 400, width = 1800))
win_avg_us <- ((as.numeric(Sys.time()) - t0) / 200) * 1e6

t1 <- as.numeric(Sys.time())
for (i in seq_len(20)) invisible(read_dicom_pixels("data/unseen_ood/single/dicomParser_CT1_UNC.explicit_little_endian.dcm", frame = 0L, rescale = TRUE))
px_avg_ms <- ((as.numeric(Sys.time()) - t1) / 20) * 1000

out_j2k <- tempfile(fileext = ".dcm")
t2 <- as.numeric(Sys.time())
ok_dec <- tryCatch({
  dicom_decompress("data/unseen_ood/single/pydicom_unseen_693_J2KR.dcm", out_j2k)
  TRUE
}, error = function(e) {
  cat("DEC_ERR:", conditionMessage(e), "\n")
  FALSE
})
j2k_ms <- (as.numeric(Sys.time()) - t2) * 1000
j2k_dims <- if (ok_dec && file.exists(out_j2k)) {
  pj <- read_dicom_pixels(out_j2k)
  unlink(out_j2k)
  dim(pj)
} else NULL

res <- list(
  dicom_window_512_avg_us = round(win_avg_us, 1),
  dicom_window_512_avg_ms = round(win_avg_us / 1000, 3),
  read_pixels_512_avg_ms = round(px_avg_ms, 2),
  j2k_decompress_ok = ok_dec,
  j2k_decompress_ms = round(j2k_ms, 2),
  j2k_dims = j2k_dims,
  microdicom_disk_mb = 16.93,
  philips_s2020_bits_stored = 12
)
write_json(res, "loop/benchmark_dicomtk_detail.json", auto_unbox = TRUE, pretty = TRUE)
cat(toJSON(res, auto_unbox = TRUE, pretty = TRUE), "\n")
