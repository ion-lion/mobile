#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
: "${EXACT_SIM:?Supply the prepared iOS 27 Simulator UDID or platform=iOS Simulator,id=...}"
case "$EXACT_SIM" in platform=iOS\ Simulator,*) dest=$EXACT_SIM;; *=*) echo 'Expected iOS Simulator destination' >&2; exit 2;; *) dest="platform=iOS Simulator,id=$EXACT_SIM";; esac
pinned='http://localhost:4790/hm/z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53/rich-reading?v=bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
# EXACT_OPEN_SITE=1 selects the embedded pinned URL. An explicit URL is also accepted.
export TEST_RUNNER_EXACT_LAUNCH_URL="${EXACT_LAUNCH_URL:-}"
if [[ ${EXACT_OPEN_SITE:-0} == 1 ]]; then export TEST_RUNNER_EXACT_LAUNCH_URL="${EXACT_LAUNCH_URL:-$pinned}"; fi
export TEST_RUNNER_EXACT_STEPS="${EXACT_STEPS:-320}"
export TEST_RUNNER_FOCUS_LABEL="$FOCUS_LABEL"
out=$(mktemp -d "$PWD/run.XXXXXX")
echo "Evidence: $out"
xcodebuild test -project Recorder.xcodeproj -scheme Recorder -configuration Debug -destination "$dest" -parallel-testing-enabled NO -maximum-concurrent-test-simulator-destinations 1 -derivedDataPath "$PWD/DerivedData" -resultBundlePath "$out/Recorder.xcresult" 2>&1 | tee "$out/xcodebuild.log"
