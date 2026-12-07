#!/bin/bash
set -u
cd "$HOME/Code/pr9-be10/mobile" || exit 2
source ../env
out=$1; sha=$2
[[ "$EXACT_SIM" = 032E400E-A0D2-479F-9D3F-A3ABB3B5991F ]] || exit 2
[[ $(git rev-parse HEAD) = "$sha" && -z $(git status --porcelain) && $(cat "$out/build.exit") = 0 ]] || exit 2
umask 022
/usr/bin/python3 "$out/native-copy.py" "$sha" "$out/native" --expect literal >"$out/native.log" 2>&1
echo $? >"$out/native.exit"
if [ -f "$out/native/native-copy.mp4" ]; then
  ffprobe -v error -show_entries stream=codec_name,width,height:format=duration,size -of json "$out/native/native-copy.mp4" >"$out/native/video-probe.json" 2>&1
fi
bun run test >"$out/unit.log" 2>&1
echo $? >"$out/unit.exit"
for name in read-visit-reload read-discussion-origin read-share read-scoped; do
  timeout 100 direnv exec ~/.config/seed-exact bun ".tests/$name.mjs" >"$out/ios/$name.log" 2>&1
  echo $? >"$out/ios/$name.exit"
done
timeout 420 direnv exec ~/.config/seed-exact bun "$out/ios/isolated.mjs" read.test.contract open-site.test.contract open-site-activity.test.contract bookmark-route-parity.test.contract "$out/ios/discuss-readonly.test.contract" >"$out/ios/contracts.log" 2>&1
echo $? >"$out/ios/contracts.exit"
git status --porcelain=v1 >"$out/final-worktree-status.txt"
echo complete
