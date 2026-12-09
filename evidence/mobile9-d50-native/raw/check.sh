#!/bin/bash
set -eu
source ~/.zshenv
R=~/wt/read14-d50; P=$R/proof; side=$1; export EXACT2=~/Code/exact SEED_EXACT_APP=$R/$side/mobile
cd "$SEED_EXACT_APP"; direnv exec ~/.config/seed-exact bun install --frozen-lockfile
if [ "$side" = before ]; then cp $R/after/mobile/tools/test-server/read-fixture.ts tools/test-server/; fi
awk '/^test "discussion: a listed thread/{show=1}show' "$R/after/mobile/discussion-visits.test.contract" > "$P/offline.test.contract"
seed-exact build >"$P/$side-build.log" 2>&1
xcrun simctl io "$EXACT_SIM" recordVideo --codec=h264 "$P/$side.mp4" >"$P/$side-record.log" 2>&1 & rec=$!
sleep 1
rc=0; seed-exact test "$P/offline.test.contract" >"$P/$side-test.log" 2>&1 || rc=$?
kill -INT $rec || true; wait $rec || true; echo $rc > "$P/$side.exit"
