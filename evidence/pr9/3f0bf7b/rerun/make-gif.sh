#!/bin/bash
# Usage: bash make-gif.sh INPUT.mp4 OUTPUT.gif [start seconds] [end seconds]
set -eu
in=$1; out=$2; start=${3:-0}; end=${4:-}
trim=""; [[ -z "$end" ]] || trim=":end=$end"
for dims in '400 6' '360 5' '320 4' '280 4'; do
  read -r width fps <<< "$dims"
  ffmpeg -hide_banner -loglevel error -nostdin -filter_complex_threads 1 -y -i "$in" \
    -filter_complex "trim=start=$start$trim,setpts=PTS-STARTPTS,fps=$fps,scale=$width:-2:flags=lanczos,split[a][b];[a]palettegen=max_colors=160:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle" \
    -loop 0 "$out"
  bytes=$(stat -c %s "$out")
  if [[ "$bytes" -lt 10000000 ]]; then
    printf '%s: %s bytes, width=%s fps=%s start=%s end=%s\n' "$out" "$bytes" "$width" "$fps" "$start" "$end"
    ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,width,height,nb_frames:format=duration,size -of compact "$out"
    exit 0
  fi
done
exit 1
