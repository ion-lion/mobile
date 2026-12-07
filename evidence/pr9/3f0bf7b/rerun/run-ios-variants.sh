#!/bin/bash
set -u
cd "$HOME/Code/pr9-be10/mobile" || exit 2
source ../env
out=$1; sha=$2
[[ "$EXACT_SIM" = 032E400E-A0D2-479F-9D3F-A3ABB3B5991F && $(git rev-parse HEAD) = "$sha" && -z $(git status --porcelain) ]] || exit 2
for i in {1..90}; do
  [[ ! -f "$out/driver.pid" ]] || ! kill -0 "$(cat "$out/driver.pid")" 2>/dev/null || { sleep 5; continue; }
  break
done
[[ ! -f "$out/driver.pid" ]] || ! kill -0 "$(cat "$out/driver.pid")" 2>/dev/null || exit 3
[[ -f "$out/ios/contracts.exit" ]] || exit 3
for n in read-visit-reload read-discussion-origin; do
  timeout 100 direnv exec ~/.config/seed-exact bun "$out/ios/$n.mjs" >"$out/ios/$n-native.log" 2>&1
  echo $? >"$out/ios/$n-native.exit"
done
git status --porcelain=v1 >"$out/final-worktree-status.txt"
echo complete
