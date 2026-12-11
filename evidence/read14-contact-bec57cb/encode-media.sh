#!/bin/sh
set -eu
cd "$1"
export LC_ALL=C
ffmpeg -version | sed -n '1p'
ffmpeg -hide_banner -loglevel error -y -i native-original.mp4 -map 0:v:0 -an -vf 'fps=24,scale=540:-2:flags=lanczos' -c:v libx264 -preset medium -crf 23 -pix_fmt yuv420p -movflags +faststart contact.mp4
ffmpeg -hide_banner -loglevel error -y -i native-original.mp4 -an -filter_complex_threads 1 -filter_complex '[0:v]setpts=PTS/2,fps=7,scale=376:-2:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle' -loop 0 contact.gif
for f in contact.mp4 contact.gif; do
  bytes=$(stat -c '%s' "$f")
  test "$bytes" -gt 0 && test "$bytes" -lt 10000000
  printf '%s: %s bytes\n' "$f" "$bytes"
  ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,width,height:format=duration -of compact "$f"
  ffmpeg -hide_banner -loglevel error -xerror -i "$f" -f null -
done
sha256sum native-original.mp4 contact.mp4 contact.gif
