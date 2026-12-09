#!/bin/bash
# Run only when you own the Clipper UI. Requires the exact app already installed;
# use fresh app data for each case as in the successful ea66cec evidence.
set -euo pipefail
umask 077
case ${1:-} in
  bare-star|https-details) ;;
  *) echo "Usage: $0 bare-star|https-details" >&2; exit 2;;
esac
[[ $# = 1 ]] || exit 2
root="$HOME/wt/read14-d50"
app="$root/after/mobile"
proof="$root/proof"
head=d50b7b62d6a511140c3919523f712fd3b394f5fe
export EXACT_SIM=032E400E-A0D2-479F-9D3F-A3ABB3B5991F
export EXACT2="$HOME/Code/exact"
export CASE="$1"
unset PYTHONOPTIMIZE
for tool in python3 agent-device tesseract xcrun; do command -v "$tool" >/dev/null || { echo "Missing: $tool" >&2; exit 1; }; done
cd "$app"
[[ $(git rev-parse HEAD) = "$head" && -z $(git status --porcelain) ]] || { echo 'Wrong or dirty mobile checkout' >&2; exit 1; }
[[ $(git -C "$EXACT2" rev-parse HEAD) = $(cat exact.rev) ]] || { echo 'Exact checkout does not match exact.rev' >&2; exit 1; }
mkdir "$proof/$CASE" || { echo "Use a fresh output directory: $proof/$CASE" >&2; exit 1; }
PYTHONUNBUFFERED=1 python3 "$proof/copy-journey-d50.py" "$head" "$proof/$CASE" --expect literal 2>&1 | tee "$proof/$CASE/driver.log"
