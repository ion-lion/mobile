#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
for side in "$@"; do (
  cd "$side"
  for colors in 96 64 32 16; do
    ffmpeg -hide_banner -loglevel error -y -threads 2 -filter_complex_threads 2 -i history.mp4 -filter_complex "fps=10,scale=390:-1:flags=lanczos,split[v0][v1];[v0]palettegen=max_colors=$colors:stats_mode=diff[p];[v1][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle" -loop 0 history.gif
    bytes=$(wc -c < history.gif | tr -d ' ')
    if [ "$bytes" -lt 10000000 ]; then break; fi
  done
  test "$bytes" -lt 10000000
  { for f in history.gif history.mp4; do echo "== $f =="; wc -c "$f"; shasum -a 256 "$f"; ffprobe -v error -select_streams v:0 -show_entries stream=width,height,avg_frame_rate,r_frame_rate,codec_name:format=duration -of default=noprint_wrappers=1 "$f"; done; } > media.txt
  cat media.txt
); done
