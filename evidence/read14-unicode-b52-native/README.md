# READ-14: native iOS bookmark spelling on b52cee3

The fix preserved both submitted addresses through the reader star, process termination/relaunch, and All bookmarks → reopen. Full address prefix: `hm://z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53`. Counts are UTF-8 bytes of the entire native pasted value, with no trailing newline.

| Submitted path | Copy → Paste before save | Copy → Paste after shelf reopen | Recording |
|---|---|---|---|
| `/café` | [59 B, exact](literal/before-actual.bin) | [59 B, exact](literal/after-actual.bin) | [MP4](literal/literal.mp4) · [GIF](literal/literal.gif) |
| `/caf%C3%A9` | [63 B, exact](encoded/before-actual.bin) | [63 B, exact](encoded/after-actual.bin) | [MP4](encoded/encoded.mp4) · [GIF](encoded/encoded.gif) |

Against the [baseline](https://github.com/ion-lion/mobile/tree/118190de8f63c00b5c52aad4548f1ce3a1c03a06/evidence/read14-unicode-native), only the literal post-reopen capture changed: it used to be the 63-byte encoded spelling. The fixture and input bytes are unchanged. Both cases opened the same document and passage. Only the checkout path and source-SHA guard changed in the baseline scripts. See [verification](verification.txt), the [build log](build.log), and each journey’s `identity.txt`, AX snapshots, `driver.log`, and fixture log.

**iOS Contracts: blocked before assertions.** [Invocation and diagnostic](contracts.log). The exact-head suite requested 13 `bookmark*.test.contract` files (25 test declarations), including `bookmark-unicode.test.contract`. Another checkout’s test server held fixed port 4790; the pinned checkout lacks `tools/test-ports.mjs`. Only this run’s waiter was stopped. No Contract pass or failure is established. When the port owner is finished and Clipper is allocated again, run `bash contracts.sh` from this evidence setup; no need to repeat the recordings.

Each recording used a separate fresh install. The recordings establish byte preservation individually, **not** same-install coexistence on two rows; the blocked Unicode Contract covers that distinction. The bytes are from the AX value after native Share → Copy and native Paste into an empty Open site field, not a dump of every pasteboard representation. No HTTPS gateway, named view, rich block, physical device, or TestFlight claim.

### Reproduce

1. With exclusive Clipper slot 1, first run `bash bin/enuc-ssh 'ssh clipper-seed-exact seed-exact release'`. Place `fixture.py`, `journey.py`, `run.sh` and `contracts.sh` in `~/work/read14-b52-native/` on Clipper. Use a clean clone named `mobile` beneath it; check out `b52cee3383aa8cde6801e01e94b33c5045535794` detached. Verify `~/Code/exact` matches `mobile/exact.rev`.
2. From `mobile`, `bun install --frozen-lockfile` and `EXACT2=$HOME/Code/exact SEED_EXACT_APP=$PWD seed-exact build`. From its parent, run `bash run.sh literal`, then `bash run.sh encoded`. Each output directory must not already exist. Run `bash contracts.sh` when the fixed fixture ports are free. Release Clipper using the first command again.
3. Copy the finished case directories to the VM. For each `c` of `literal encoded`, use `ffmpeg -i "$c/$c.mp4" -vf 'fps=10,scale=390:-1' "$c/$c.gif"`. Run `python3 verify.py` here; it checks both actual values against AX and expected bytes, fresh pasteboard manifests, recording metadata, GIF width and decimal 10 MB limit.
