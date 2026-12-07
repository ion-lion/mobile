# Mobile #9 — native encoded-gateway bookmarks

Product head: [`0064491a04efd7ababc1b82793908ebd17333d3c`](https://github.com/ion-lion/mobile/commit/0064491a04efd7ababc1b82793908ebd17333d3c), with Exact `94b8671f70fe2e25b307a40e7fce66dc27c9f802` on the iOS 27.0 simulator. Both recordings passed.

| Open Site input → save control | Recording | Native Share → Copy → Paste before save | After reopening from All bookmarks | Passage before and after |
| --- | --- | --- | --- | --- |
| Bare gateway with `%68m` → header star | [GIF](bare-star/bare-star.gif) · [Original MP4](bare-star/bare-star.mp4) | [Original, 189 bytes](bare-star/before-actual.bin) | [Canonical `hm://`, 177 bytes](bare-star/after-actual.bin) | `[0:6]` → `Mobile` |
| HTTPS gateway with `%7A`-encoded UID → Page Details | [GIF](https-details/https-details.gif) · [Original MP4](https-details/https-details.mp4) | [Original, 197 bytes](https-details/before-actual.bin) | [Canonical `hm://`, 177 bytes](https-details/after-actual.bin) | `[1:6]` → `obile` |

All four actual clipboard pastes match their `*-expected.bin` files byte for byte (UTF-8, no trailing newline). The canonical addresses retain the pin, repeated query `&tag=a%2Fb&tag=c%26d`, block ID, and the respective range. The iOS Share sheet preview is not the byte oracle; the driver wipes the old clipboard value with a sentinel, then copies and pastes through native controls.

The [driver](driver/journey.py), [bare-star log excerpt](bare-star/journey.log), and [HTTPS Page Details log excerpt](https-details/journey.log) show the checkpoints. The original MP4s are untouched; the separate GIFs are palette-optimized at `fps=10,scale=390:-1` (390 × 848). Verify the bundle with `sha256sum -c SHA256SUMS` from this directory and check each `*-actual.bin` against its corresponding `*-expected.bin` with `cmp`.

**Limits:** Two earlier attempts stopped before save: Swift Vision failed when locating native Copy on the bare route; the HTTPS harness expected a button but XCTest exposed Page Details’ Bookmark action as a cell. Neither attempt is acceptance evidence. The passing reruns used OCR for Copy and accepted the native cell. These are two Open Site journeys on one simulator, reopening from the local shelf in the same run—not legacy ingress, a post-relaunch persistence check, a physical-device run, or the full address/read matrix. Incidental `example.org` and loopback entries are simulator fixtures, not targets of these recordings.
