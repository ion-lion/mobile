#!/bin/bash
set -eu
R=~/wt/read14-d50; P=$R/proof
while [ ! -e "$P/before.exit" ]; do sleep 2; done
bash "$R/check.sh" after
source ~/.zshenv
export EXACT2=~/Code/exact SEED_EXACT_APP=$R/after/mobile
cd "$SEED_EXACT_APP"
awk '/^test /{skip=($0 ~ /post a comment and replies on dev.hyper.media/)}!skip' discuss.test.contract >"$P/discuss-readonly.test.contract"
for s in discussion-visits "$P/discuss-readonly" bookmark-route-parity bookmark-encoded-gateway; do n=$(basename "$s"); rc=0; seed-exact test "$s.test.contract" >"$P/suite-$n.log" 2>&1 || rc=$?; echo $rc >"$P/suite-$n.exit"; done
