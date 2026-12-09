# Mobile #9: native evidence

Head: `d50b7b62d6a511140c3919523f712fd3b394f5fe`.

The MP4s, logs, clipboard bytes and scripts under `raw/` are unchanged from Clipper.
The GIFs are presentation excerpts, not substitutes for the original evidence.

| Recording | Full MP4 | GIF | Source window (s) | GIF bytes |
| --- | --- | --- | --- | ---: |
| before | [MP4](raw/proof/before.mp4) | [GIF](before.gif) | 7.75–8.58 | 154306 |
| after | [MP4](raw/proof/after.mp4) | [GIF](after.gif) | 7.65–8.5 | 175216 |
| bare-star | [MP4](raw/proof/bare-star/bare-star.mp4) | [GIF](bare-star.gif) | 0.0–76.111667 | 5501997 |
| https-details | [MP4](raw/proof/https-details/https-details.mp4) | [GIF](https-details.gif) | 0.0–81.416667 | 5761777 |

Before: `ea66cec4af34697e816ce02e98828c4bb3efc3b7`; after: `d50b7b62d6a511140c3919523f712fd3b394f5fe`. Both builds ran the final listed-thread Contract and used the head's loopback fixture. Before, the expected root was missing. After, the offline root and reply were read-only; restoring fetch and tapping Retry removed Retry without losing the root. The offline GIFs are slowed 5× to show the tap; the full MP4s use original timing.

Both native Copy actions were measured by using iOS Paste into an empty field and writing its actual UTF-8 value without a newline. Bare/star: 207 → 195 bytes, selected `Mobile` twice. HTTPS/details: 215 → 195 bytes, selected `obile` twice. The second sample for each route followed process relaunch and shelf reopen. Direct `simctl pbcopy`/`pbpaste` crashed during harness calibration; no claim is made about other pasteboard representations. Neither the app nor the expected addresses changed for the successful runs.
