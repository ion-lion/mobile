#!/bin/bash
set -euo pipefail
cd ~/work/read14-unicode-native-bf0
export CASE=$1 EXACT_SIM=032E400E-A0D2-479F-9D3F-A3ABB3B5991F EXACT2=$HOME/Code/exact AGENT_DEVICE_HEADLESS=1
out=$PWD/${2:-$1}; mkdir "$out"; cd mobile
app=$(find "$PWD/target/clients" -name Seed.app -type d|head -1); test -f "$app/Info.plist"; xcrun simctl uninstall "$EXACT_SIM" media.hyper.seed; xcrun simctl install "$EXACT_SIM" "$app"
python3 -u ../fixture.py > "$out/fixture.log" 2>&1 & f=$!; trap 'kill "$f" 2>/dev/null || true' EXIT; sleep .3; kill -0 "$f"
python3 -u ../journey.py bf0e2fc369c696932e0ae581da1f4bd423cc28fc "$out" --expect literal 2>&1|tee "$out/driver.log"
