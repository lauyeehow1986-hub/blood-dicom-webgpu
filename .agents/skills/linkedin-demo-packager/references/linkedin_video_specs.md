# LinkedIn Demo Recording & FFmpeg Encoding Specs

## OBS Studio Capture
- Container: `MKV` (crash-safe) with **Settings → Advanced → Automatically remux to mp4**.
- Rate control: CQP `18` (`16–23`), 60 fps capture; browser zoom `110%–125%`, Do Not Disturb enabled.

## FFmpeg Transcode (16:9 — Best for 3D + 2D Axial Drawer or Split-Screen Native + Web)
```bash
ffmpeg -i raw_demo.mkv   -vf "scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,fps=30"   -c:v libx264 -profile:v high -level 4.1 -pix_fmt yuv420p   -b:v 7500k -maxrate 8500k -bufsize 15000k   -c:a aac -b:a 160k -ar 48000 -movflags +faststart   linkedin_blood_dicom_16x9.mp4
```

## FFmpeg Transcode (4:5 — Best for Vertical Mobile Feed)
```bash
ffmpeg -i raw_demo.mkv   -vf "crop=ih*4/5:ih,scale=1080:1350,fps=30"   -c:v libx264 -profile:v high -level 4.1 -pix_fmt yuv420p   -b:v 6500k -maxrate 7500k -bufsize 13000k   -c:a aac -b:a 160k -ar 48000 -movflags +faststart   linkedin_blood_dicom_4x5.mp4
```
