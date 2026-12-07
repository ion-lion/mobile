# Mobile #9 — exact-head native iOS evidence

Product head [`3f0bf7beae93e15d06cb4cfee4f9f0c7740a5b01`](https://github.com/ion-lion/mobile/commit/3f0bf7beae93e15d06cb4cfee4f9f0c7740a5b01); Exact `94b8671f70fe2e25b307a40e7fce66dc27c9f802`. Standalone native app on Clipper’s **Ion Seed Exact** iOS simulator, not the web host. [Build and executable identity](logs/identity.txt). Evidence only; no changes to product or tests in the product checkout.

## Bare addresses — before and after

The fixture waits for the rendered public page, replaces the clipboard with a unique sentinel, opens the real system share sheet, taps **Copy** (actual screen coordinates found with OCR), and pastes into **Open site**. The assertion is the pasted field's UTF-8 bytes, not the title on the system share sheet. `.bin` files do not have a trailing newline.

| Build and entry | Address pasted after Copy | Result |
| --- | --- | --- |
| Previous PR head `6a2fe9650f215171a6bdc53aa4f8d601dbdefd01`, legacy `@site:` → URLs | `https://hyper.media/protocol/urls` (33 bytes) | Changed spelling; [archived native paste](baseline/legacy-paste.ax.json), [bytes](baseline/legacy-copied.bin) |
| `3f0bf7b`, Open Site → Documents | `hyper.media/protocol/documents` (30 bytes) | Byte-identical; [input](bytes/open-site-expected.bin), [paste](bytes/open-site-copied.bin) |
| `3f0bf7b`, legacy `@site:` → URLs | `hyper.media/protocol/urls` (25 bytes) | Byte-identical; [input](bytes/legacy-expected.bin), [paste](bytes/legacy-copied.bin) |

- **Before (legacy):** [GIF](baseline-legacy-share.gif) · [MP4 excerpt](baseline-legacy-share.mp4). The old recording shows the URLs page and link share sheet (including “Open in Safari”). It does **not** show the post-Copy pasted string; that is in the separate native accessibility capture linked above. The excerpt removes unrelated warm-up and idle footage from the archived original (`sha256:5732104d6852f39a30143de9b93604867fd550424b560c74d8236f2fb1918461`); the exploratory recording with a different, rejected address is not a comparable baseline and was not published. This is an earlier PR head, not a fresh upstream-main comparison.
- **After (both routes):** [GIF](head-bare-native-copy.gif) · [MP4, original](head-bare-native-copy.mp4). Documents via Open Site first, then URLs via the legacy app route `/d/%40site%3Ahyper.media%2Fprotocol%2Furls`. The recording shows each native sheet and the corresponding bare address pasted afterwards (in the full MP4, ~29s and ~51s). GIF removes 2s of initial warm-up only. [Both byte checks and native action log](logs/native.log).

## Exact-head test results

- Standalone iOS build: **exit 0**. Clipper Bun unit suite: **425 passed, 0 failed** across 34 files (2,736 assertions). [Build](logs/build.log) · [unit](logs/unit.log).
- Native iOS contracts: **25 passed, 0 failed**: Read **13/13**, Open Site **4/4**, Open Site → Activity **1/1**, bookmark-route parity **2/2**, read-only discussion **5/5**. [Per-suite JSON](logs/ios/contracts.log), fixture port `48709`.
- Four native implementation drivers: **4/4 passed**. [Visit / reload](logs/ios/read-visit-reload-native.log): explicit gateway, held Retry, suppression while covered, same-address visit isolation. [Discussion origin](logs/ios/read-discussion-origin-native.log): equal refs/IDs on two gateways, scoped compose/thread, Back, direct thread entry. [Share](logs/ios/read-share.log): rendered pinned range and verified exact held payload for `hm://`, literal HTTPS brackets, and escaped HTTPS brackets. [Scoped read](logs/ios/read-scoped.log): content tap and Retry fetched the pin on its original gateway, and Share kept the exact URL spelling. The checked-in web-only entry points for Visit/Reload and Discussion Origin both exited 1 at web build-receipt validation, before assertions; only their outside-checkout iOS-adapted copies count as passes here.
- The product checkout ended at the specified SHA, clean. [Post-release status](logs/post-release-status.log).

## US-READ-14 — pinned range on the public test document

[GIF](head-read14-native-story.gif) · [MP4, original](head-read14-native-story.mp4). On the exact head, the actual Open Site field received the HTTPS address ending in `?v=bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su#Qrxw_QGI[0:6]`. The native reader showed the selected passage **“Mobile”**. **Share → system Copy → Open Site → Paste** preserved all **175 bytes** (`SHA-256 156fdb848958cc4beea1640344692422ac04cd70a5de4a2a0114222b5af56d49`). Opening the copied address showed the same title, gateway and passage. This covers the pinned-range/open/share slice, not bookmark reopen or the entire user story.

The standalone recording helper `bash "$out/run-story.sh" "$out" "$sha"` (after `run-full.sh`) exited 1 after recording the successful byte assertion. It compared whole visible-text snapshots on reopen, including volatile AX roles and reference numbers. The original snapshots show that iOS labeled the same visible passage `text` before and `other` on reopen. The focused rerun of the **assertion** (`python3 rerun/verify-story.py /tmp/pr9-native-3f0bf7b/story`) verifies the exact address in the real field both times, title, gateway and passage, and passed without another simulator run. See [focused verification](logs/story-verification.log) and the [before](logs/range-reader.ax.txt) and [reopened](logs/range-reopened.ax.txt) output. The initial capture attempt failed before opening the document when the simulator Paste menu was unavailable; it is not the take published here. The published take fills the initial field, then uses real native Copy and Paste for the round trip. [Final release status](logs/story-post-release-status.log).

## Reproduce

1. From Enuc, `ssh clipper-seed-exact seed-exact release` before and after the run. Relay commands through `bash bin/enuc-ssh`; follow the existing exclusive simulator reservation/lease procedure. Do not change unrelated listeners on port `48709`.
2. On Clipper, `cd ~/Code/pr9-be10/mobile; source ../env`. Verify clean detached source at the SHA above, `git -C "$EXACT2" rev-parse HEAD` matching `cat exact.rev`, and `EXACT_SIM=032E400E-A0D2-479F-9D3F-A3ABB3B5991F`. Copy [rerun files](rerun/) to a fresh outside-checkout output directory, preserving the `ios/` layout.
3. `bash "$out/run-full.sh" "$out" "$sha"` calls `seed-exact build`, then `bash "$out/run-qa.sh" "$out" "$sha"` (`/usr/bin/python3 "$out/native-copy.py" "$sha" "$out/native" --expect literal`, `bun run test`, two iOS drivers and two web entry points, then the five iOS contracts), then `bash "$out/run-ios-variants.sh" "$out" "$sha"` (the two native-adapted drivers). The two native-only byte comparisons are `cmp "$out/native/$case-copied.bin" "$out/native/$case-expected.bin"`, `case=open-site` and `case=legacy`.
4. Review `*.exit` **and** the per-contract JSON counts: the isolated iOS runner can exit 0 even with assertion failures. `run-full.sh` saves the source SHA, empty porcelain and post-release status. See [the original setup](rerun/RERUN.md) for fixture notes.
5. In the guest VM (after transfer): `bash make-gif.sh head-bare-native-copy.mp4 head-bare-native-copy.gif 2` and `bash make-gif.sh baseline-legacy-share.mp4 baseline-legacy-share.gif`. The baseline MP4 is an excerpt made in the guest with `ffmpeg -nostdin -loglevel error -y -ss 6.5 -i baseline/native-copy.mp4 -t 8 -c:v libx264 -preset fast -crf 20 -pix_fmt yuv420p -movflags +faststart baseline-legacy-share.mp4`. Each GIF loops, has multiple frames, and is under 10,000,000 bytes.

The story GIF was produced in the guest with `bash make-gif.sh head-read14-native-story.mp4 head-read14-native-story.gif 1`.
