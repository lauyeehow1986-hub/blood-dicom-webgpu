# Quantitative benchmark of local R `dicomtk` v0.6.0 on the exact same
# synthetic + strictly unseen open-source DICOM series/files tested in Blood-Wasm.
# Non-diagnostic R&D benchmark only. Zero patient PHI.

suppressPackageStartupMessages({
  library(dicomtk)
  library(jsonlite)
})

root <- normalizePath(".", winslash = "/")
out_json <- file.path(root, "loop", "benchmark_dicomtk.json")

dir_size_mb <- function(path) {
  files <- list.files(path, recursive = TRUE, full.names = TRUE, all.files = TRUE)
  if (!length(files)) return(0)
  sum(file.info(files)$size, na.rm = TRUE) / (1024 * 1024)
}

elapsed_ms <- function(expr) {
  gc(FALSE)
  t0 <- proc.time()[["elapsed"]]
  res <- force(expr)
  dt <- (proc.time()[["elapsed"]] - t0) * 1000
  list(ms = dt, res = res)
}

safe_bench <- function(label, fn) {
  tryCatch({
    out <- fn()
    c(list(label = label, ok = TRUE, error = NULL), out)
  }, error = function(e) {
    list(label = label, ok = FALSE, error = conditionMessage(e))
  })
}

# 1. Disk footprint
pkg_dir <- find.package("dicomtk")
pkg_mb <- dir_size_mb(pkg_dir)

# 2. Synthetic thorax CT (48x 64x64)
synth_dir <- file.path(root, "data", "synthetic_thorax_ct")
synth_vol <- safe_bench("synthetic_48x64x64_volume", function() {
  invisible(read_dicom_volume(synth_dir, warn = FALSE)) # warmup
  times <- numeric(5)
  v <- NULL
  for (i in seq_len(5)) {
    r <- elapsed_ms(read_dicom_volume(synth_dir, warn = FALSE))
    times[i] <- r$ms
    v <- r$res
  }
  dims <- dim(v$data)
  list(
    dims = if (!is.null(dims)) as.integer(dims) else NA,
    median_ms = round(median(times), 2),
    min_ms = round(min(times), 2),
    max_ms = round(max(times), 2),
    n_files = 48L,
    pixel_mb = round((48 * 64 * 64 * 2) / (1024 * 1024), 4)
  )
})

synth_series <- safe_bench("synthetic_48x64x64_series", function() {
  times <- numeric(3)
  for (i in seq_len(3)) {
    r <- elapsed_ms(read_dicom_series(synth_dir, rescale = TRUE))
    times[i] <- r$ms
  }
  list(median_ms = round(median(times), 2), min_ms = round(min(times), 2))
})

# 3. Unseen Philips clinical CT series (31 real 512x512 slices + DIRFILE.dcm)
bench_series <- function(rel_dir, label) {
  d <- file.path(root, rel_dir)
  safe_bench(label, function() {
    warns <- character(0)
    r <- withCallingHandlers(
      elapsed_ms(read_dicom_volume(d, warn = TRUE)),
      warning = function(w) {
        warns <<- c(warns, conditionMessage(w))
        invokeRestart("muffleWarning")
      }
    )
    v <- r$res
    dims <- if (is.list(v) && !is.null(v$data)) as.integer(dim(v$data)) else NULL
    # Also run a second warm measurement
    r2 <- elapsed_ms(read_dicom_volume(d, warn = FALSE))
    px_mb <- if (!is.null(dims) && length(dims) == 3) {
      (prod(dims) * 2) / (1024 * 1024)
    } else NA_real_
    list(
      dims = dims,
      cold_ms = round(r$ms, 2),
      warm_ms = round(r2$ms, 2),
      pixel_mb = round(px_mb, 2),
      throughput_mb_s = if (!is.na(px_mb) && r2$ms > 0) round(px_mb / (r2$ms / 1000), 2) else NA_real_,
      warnings = unique(warns)
    )
  })
}

philips_2020 <- bench_series("data/unseen_ood/series/In_Philips_S21570_S2020", "In_Philips_S21570_S2020")
philips_3010 <- bench_series("data/unseen_ood/series/In_Philips_S21610_S3010", "In_Philips_S21610_S3010")

# 4. Single / multi-frame / compressed / RGB unseen files
single_tests <- list(
  list(name = "dicomParser_CT1_UNC.explicit_little_endian.dcm", fn = "pixels"),
  list(name = "dwv_unseen_gdcm-CR-MONO1-10-chest.dcm", fn = "pixels"),
  list(name = "pydicom_unseen_eCT_Supplemental.dcm", fn = "ect"),
  list(name = "pydicom_unseen_emri_small.dcm", fn = "pixels"),
  list(name = "dwv_unseen_multiframe-test1.dcm", fn = "pixels"),
  list(name = "pydicom_unseen_693_J2KR.dcm", fn = "pixels"),
  list(name = "pydicom_unseen_SC_rgb.dcm", fn = "pixels")
)

single_results <- lapply(single_tests, function(item) {
  p <- file.path(root, "data", "unseen_ood", "single", item$name)
  safe_bench(item$name, function() {
    r <- if (item$fn == "ect") {
      elapsed_ms(read_dicom_ect(p))
    } else {
      elapsed_ms(read_dicom_pixels(p, frame = 0L, rescale = TRUE))
    }
    obj <- r$res
    d <- if (is.list(obj) && !is.null(obj$pixels)) dim(obj$pixels) else if (is.array(obj) || is.matrix(obj)) dim(obj) else NULL
    list(
      method = item$fn,
      ms = round(r$ms, 2),
      dims = if (!is.null(d)) as.integer(d) else NULL,
      class = paste(class(obj), collapse = ","),
      fields = if (is.list(obj)) names(obj) else NULL
    )
  })
})

# 5. 512x512 WL/WW windowing latency via dicom_window()
win_512 <- safe_bench("dicom_window_512x512", function() {
  p <- file.path(root, "data", "unseen_ood", "single", "dicomParser_CT1_UNC.explicit_little_endian.dcm")
  pix <- read_dicom_pixels(p, frame = 0L, rescale = TRUE)
  invisible(dicom_window(pix, center = 400, width = 1800)) # warmup
  times_us <- numeric(50)
  for (i in seq_len(50)) {
    t0 <- proc.time()[["elapsed"]]
    invisible(dicom_window(pix, center = 400, width = 1800))
    times_us[i] <- (proc.time()[["elapsed"]] - t0) * 1e6
  }
  times_us <- sort(times_us)
  list(
    iterations = 50L,
    min_us = round(times_us[1], 1),
    p50_us = round(times_us[25], 1),
    p95_us = round(times_us[48], 1),
    median_ms = round(median(times_us) / 1000, 3)
  )
})

# 6. Process memory snapshot (Windows PowerShell WorkingSet64 fallback)
ws_mb <- tryCatch({
  pid <- Sys.getpid()
  cmd <- sprintf("powershell -NoProfile -Command \"(Get-Process -Id %d).WorkingSet64 / 1MB\"", pid)
  as.numeric(trimws(system(cmd, intern = TRUE)))
}, error = function(e) NA_real_)

report <- list(
  timestamp_utc = format(Sys.time(), "%Y-%m-%dT%H:%M:%SZ", tz = "UTC"),
  r_version = R.version.string,
  dicomtk_version = as.character(packageVersion("dicomtk")),
  dicomtk_exports_count = length(ls("package:dicomtk")),
  dicomtk_disk_mb = round(pkg_mb, 2),
  have_dcmtk = have_dcmtk(),
  r_process_ws_mb = round(ws_mb, 2),
  synthetic_48x64x64_volume = synth_vol,
  synthetic_48x64x64_series = synth_series,
  philips_s2020 = philips_2020,
  philips_s3010_tilt = philips_3010,
  single_and_multiframe = single_results,
  window_512x512 = win_512
)

dir.create(dirname(out_json), recursive = TRUE, showWarnings = FALSE)
write_json(report, out_json, auto_unbox = TRUE, pretty = TRUE)
cat(toJSON(report, auto_unbox = TRUE, pretty = TRUE), "\n")
