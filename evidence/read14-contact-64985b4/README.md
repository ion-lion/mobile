# Selected contact revision: mobile `64985b4`

- [Original native simulator MP4](native/contact.mp4), 72.9 s, 22,081,026 bytes. [2× GIF](native/contact.gif), 36.4 s, 1,791,123 bytes, encoded from that recording with ffmpeg.
- On the built iOS head `64985b4f148d451ead7ff8e2b2ea47eb0341c9aa`, open the encoded historical address, tap Share → Copy, then long-press and choose Paste in an empty Search and go field. Continue to the unpinned current contact and then reopen the historical contact with its canonical pin. The fixture confirmed the exact three Resource requests, in order, with no unexpected requests. See [native trace](native/journey.log) and [build identity](native/identity.txt).
- [Expected bytes](native/expected-url.bin) and [pasted field bytes](native/pasted-url.bin) are identical: 155 UTF-8 bytes, no trailing newline, SHA-256 `49aeaa11430f1839c18bd824d737c184999f8716487a42bc4ded6c95788a7c0b`. The pasted value preserves `%76` and the lower-case escape `%2f`. See the [empty field](native/paste-field-before.json), [pasted field value](native/paste-field-after.json) and [native screenshot after Paste](native/paste-field-after.png).
- [iOS contract log](ios-contract.log): parent run of `direct-contact.test.contract` at this head, **3 passed, 0 failed**. It covers historical/latest/historical, stale/missing/mismatched responses and Retry, and the unsupported-gateway refusal. The native recording covers the successful journey, not those failure cases.

## Chromium before and after (not an iOS baseline)

| Before: `422c552` | After: selected-contact implementation at `7fdeb33`, also contained in `64985b4` |
| --- | --- |
| ![Chromium baseline refusing the valid historical response](chromium/before.png) | ![Chromium rendering the historical contact](chromium/after.png) |

These are the previously captured Chromium screenshots. The after image predates the head’s fixture/test-only commit; the exact-head iOS capture is separate: [historical](native/selected-historical.png), [Share sheet](native/share.png), [current](native/selected-current.png), [historical reopened](native/selected-historical-reopened.png).

## Limits

No native baseline was built or recorded. Direct pasteboard seeding/readback was unavailable (`simctl pbcopy` and `pbpaste` segfaulted); the byte comparison uses the actual address field after the system Paste action, not a direct pasteboard dump. This is simulator evidence, not a physical-device run.
