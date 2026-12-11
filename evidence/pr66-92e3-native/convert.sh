#!/bin/bash
set -euo pipefail
cd /home/ion/dev/artifacts/pr66-92e3-native
indir="$1"; outdir="$2"; shift 2
mkdir -p "$outdir"
for case in "$@"; do
  cp "$indir/$case/$case.mp4" "$outdir/$case.mp4"
  for colors in 128 64 32 16 8; do
    ffmpeg -hide_banner -loglevel error -y -threads 2 -filter_complex_threads 1 -i "$outdir/$case.mp4" \
      -filter_complex "fps=10,scale=390:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=$colors:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle" \
      -loop 0 "$outdir/$case.gif"
    [ "$(stat -c%s "$outdir/$case.gif")" -lt 10000000 ] && break
  done
  [ "$(stat -c%s "$outdir/$case.gif")" -lt 10000000 ]
  for ext in mp4 gif; do
    ffprobe -v error -show_entries stream=codec_name,width,height:format=duration,size -of json "$outdir/$case.$ext"
  done
done
