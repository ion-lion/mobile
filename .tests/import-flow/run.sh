#!/usr/bin/env bash
set -euo pipefail
repo=$(cd -- "$(dirname -- "$0")/../.." && pwd)
exact=$(cd -- "${EXACT2:-$repo/../exact}" && pwd)
work=$(mktemp -d "$repo/.tests/.import-flow.XXXXXX")
trap 'rm -rf -- "$work"' EXIT
app="$work/mobile"
mkdir -p "$app/src/read" "$app/src/crypto"
cp "$repo"/.tests/import-flow/app.{contract,json,ts} "$repo/.tests/import-flow/app.test.contract" "$repo/import-document.contract" "$repo/exact.mjs" "$app/"
cp "$repo"/src/read/import-{session,plan}.ts "$app/src/read/"
cp "$repo/src/crypto/types.ts" "$app/src/crypto/"
cd "$app"
EXACT2="$exact" bun exact.mjs test web app.test.contract "$@"
