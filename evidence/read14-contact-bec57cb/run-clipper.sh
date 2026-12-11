#!/bin/bash
set -euo pipefail
export SEED_EXACT_SLOT=1 SEED_EXACT_APP="$HOME/Code/r14-selected-slot1/mobile"
root="${SEED_EXACT_APP%/mobile}"
out="$root/evidence-bec57cb-final"
mkdir -p "$out"
finish() { rc=$?; trap - EXIT; seed-exact release | tee "$out/release.log" || { test "$rc" != 0 || rc=1; }; exit "$rc"; }
trap finish EXIT
cd "$SEED_EXACT_APP"
sha=bec57cbffc2a0a06920f8016c56e0c879bbfbb1e
test "$(git rev-parse HEAD)" = "$sha"
test -z "$(git status --porcelain)"
{
  printf 'Product commit: %s\n' "$(git rev-parse HEAD)"
  printf 'Exact pin: '; cat exact.rev
  printf 'Command: seed-exact build (standalone iOS app)\n'
  seed-exact build
  printf 'Product commit after build: %s\n' "$(git rev-parse HEAD)"
  find target/clients -name Seed.app -type d
} 2>&1 | tee "$out/ios-build.log"
cp .exact/ios-build.log "$out/ios-build-detail.log"
{
  printf 'Product commit: %s\n' "$(git rev-parse HEAD)"
  printf 'Exact pin: '; cat exact.rev
  printf 'Bun: '; bun --version
  printf 'Contract: '; shasum -a 256 direct-contact.test.contract
  printf 'Command: seed-exact test direct-contact.test.contract (iOS)\n'
  seed-exact test direct-contact.test.contract
  printf 'Product commit after contract: %s\n' "$(git rev-parse HEAD)"
} 2>&1 | tee "$out/ios-contract.log"
grep -q '^3 passed, 0 failed' "$out/ios-contract.log"
python3 "$root/r14cap-bec57cb-final.py" 2>&1 | tee "$out/journey.log"
cmp "$out/native/expected-url.bin" "$out/native/pasted-url.bin"
test "$(git rev-parse HEAD)" = "$sha"
test -z "$(git status --porcelain)"
