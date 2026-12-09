#!/bin/bash
set -eu
source ~/.zshenv
R=~/wt/read14-d50; P=$R/proof; export EXACT2=$HOME/Code/exact SEED_EXACT_APP=$R/after/mobile
cd "$SEED_EXACT_APP"; app=$(find target/clients -path '*/embedded/development/standalone/Seed.app' | head -1); test -d "$app"; test -n "$app"
for c in "${@:-bare-star}"; do
  xcrun simctl uninstall "$EXACT_SIM" media.hyper.seed || :
  xcrun simctl install "$EXACT_SIM" "$app"
  rc=0; "$P/record-native-copy.sh" "$c" || rc=$?; echo "$rc" >"$P/copy-$c.exit"
done
