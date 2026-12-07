#!/bin/bash
set -u
cd "$HOME/Code/pr9-be10/mobile" || exit 2
source ../env
out=$1; sha=$2
trap 'git rev-parse HEAD >"$out/final-head.txt"; git status --porcelain >"$out/final-worktree-status.txt"; seed-exact release >"$out/release.log" 2>&1; echo $? >"$out/release.exit"; seed-exact status >"$out/post-release-status.log" 2>&1; date -u +%FT%TZ >"$out/finished-at.txt"' EXIT
seed-exact build >"$out/build.log" 2>&1
echo $? >"$out/build.exit"
[[ $(cat "$out/build.exit") = 0 ]] || exit 4
bash "$out/run-qa.sh" "$out" "$sha" >"$out/driver.log" 2>&1
echo $? >"$out/driver.exit"
bash "$out/run-ios-variants.sh" "$out" "$sha" >"$out/variants.log" 2>&1
echo $? >"$out/variants.exit"
for n in open-site legacy; do cmp "$out/native/$n-copied.bin" "$out/native/$n-expected.bin"; echo $?; done >"$out/native-cmp.exit"
