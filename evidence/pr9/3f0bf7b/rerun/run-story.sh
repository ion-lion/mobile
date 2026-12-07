#!/bin/bash
set -eu
cd "$HOME/Code/pr9-be10/mobile"
source ../env
out=$1; sha=$2
for i in {1..240}; do
  [[ ! -f "$out/finished-at.txt" ]] || break
  sleep 3
done
[[ -f "$out/finished-at.txt" && $(cat "$out/build.exit") = 0 && $(git rev-parse HEAD) = "$sha" && -z $(git status --porcelain) ]]
trap 'set +e; seed-exact release >"$out/story-release.log" 2>&1; echo $? >"$out/story-release.exit"; seed-exact status >"$out/story-post-release-status.log" 2>&1; date -u +%FT%TZ >"$out/story-finished-at.txt"' EXIT
seed-exact release >"$out/story-pre-release.log" 2>&1
set +e
/usr/bin/python3 "$out/native-story.py" "$sha" "$out/story" --expect literal >"$out/story.log" 2>&1
echo $? >"$out/story.exit"
