# Native bare-address Share → Copy → Paste (Clipper)

This reruns the existing public-page fixture: Open Site enters `hyper.media/protocol/documents`; legacy enters `/d/%40site%3Ahyper.media%2Fprotocol%2Furls`. Each case waits for the document, writes a unique clipboard sentinel, opens the system share sheet, taps Copy using screenshot OCR (AX coordinates can be sheet-local), and pastes into the actual Open Site field. Expected and observed UTF-8 are written with no trailing newline. `--expect https-prefix` is only for reproducing the old 6a2fe96 behavior.

From the execute sandbox, use `bash bin/enuc-ssh 'ssh clipper-seed-exact bash -s'` with the Clipper commands on stdin. Follow the parent's mandatory Enuc release-then-status and bundle preparation before starting. Never target another simulator or worktree.

```bash
cd ~/Code/pr9-be10/mobile
source ../env
sha='<full fetched head SHA>'
prev="$HOME/Code/pr9-be10/pr9-bare-native/c6dc3c4"
out="$HOME/Code/pr9-be10/pr9-bare-native/${sha:0:7}-$(date -u +%Y%m%dT%H%M%SZ)"
test -z "$(git status --porcelain)" || exit 2
git checkout --detach "$sha" || exit 2
test "$(git rev-parse HEAD)" = "$sha" || exit 2
test "$(cat exact.rev)" = "$(git -C "$EXACT2" rev-parse HEAD)" || exit 2
mkdir "$out" && mkdir "$out/ios" || exit 2
cp "$prev"/{native-copy.py,CopyPosition.swift,run-qa.sh,run-ios-variants.sh} "$out/"
cp "$prev"/ios/{isolated.mjs,discuss-readonly.test.contract,read-visit-reload.mjs,read-discussion-origin.mjs} "$out/ios/"
seed-exact build >"$out/build.log" 2>&1; echo $? >"$out/build.exit"
# Minimal acceptance fixture only:
/usr/bin/python3 "$out/native-copy.py" "$sha" "$out/native" --expect literal >"$out/native.log" 2>&1
# OR run the acceptance fixture plus tests in one serial driver (use a fresh output dir):
bash "$out/run-qa.sh" "$out" "$sha"
bash "$out/run-ios-variants.sh" "$out" "$sha"
# Inspect native.exit, unit.exit, ios/*.exit, and each JSON count in ios/contracts.log.
# The isolated driver exit alone does not propagate assertion failures in its JSON.
for n in open-site legacy; do cmp "$out/native/$n-copied.bin" "$out/native/$n-expected.bin"; done
seed-exact release
```

The checked-in `read-visit-reload` and `read-discussion-origin` drivers open a web host, not iOS. The existing iOS-adapted copies live beside the isolated runner; their logs are suffixed `-native` here. The iOS contract runner uses the local fixture on port 48709; confirm it is free before a new run and never stop an unrelated listener.

From Enuc, move the completed output with `set -o pipefail; ssh clipper-seed-exact 'tar -C "$HOME/Code/pr9-be10/pr9-bare-native" -cf - <new-run-dir>' | tar -C /home/ion/dev/artifacts/pr9-bare-native -xf -` (run through `bash bin/enuc-ssh`). Verify in `limactl shell --workdir /tmp ion-seed-dev -- ls -l /home/ion/dev/artifacts/pr9-bare-native/<new-run-dir>/native`.
