#!/bin/bash
set -eu
source ~/.zshenv
cd ~/work/read14-b52-native/mobile
export EXACT2=$HOME/Code/exact SEED_EXACT_APP=$PWD
r=$(dirname "$PWD"); test "$(git rev-parse HEAD)" = b52cee3383aa8cde6801e01e94b33c5045535794
# Explicit files: Exact accepts multiple files in a single iOS invocation.
files=(bookmark-unicode.test.contract)
for f in bookmark*.test.contract; do if [[ $f != bookmark-unicode.test.contract ]]; then files+=("$f"); fi; done
printf 'Source: %s\n' "$(git rev-parse HEAD)"; printf 'Command: seed-exact test'; printf ' %s' "${files[@]}"; printf '\n'; seed-exact test "${files[@]}"; echo 'Contract run exit: 0'
