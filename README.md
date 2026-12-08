# mobile #9 — iOS evidence at ea66cec4 (cc worker, Clipper slot 1, 2026-12-08)

Product commit `ea66cec4af34697e816ce02e98828c4bb3efc3b7` (ion-lion:read14-trail), Exact `94b8671f` (matches `exact.rev`).
Simulator: own `cc-read14` (iPhone 18 Pro, iOS 27.0), each driver run on a freshly installed app.

- `ios-contracts-ea66cec.log`: `bun exact.mjs test ios` on 8 affected files, 33/33 cases passed.
- `bare-star/`, `https-details/`: Ion's standalone Copy journey driver (`copy-journey.py`) with expected/actual clipboard bytes.
  bare-star 207 → 195 bytes (passage `Mobile`); https-details 215 → 195 bytes (passage `obile`); all four byte comparisons identical.
  Driver changes vs. Ion's IPFS copy: simulator UDID check points at cc-read14; Share waits up to 10 s for the sheet; the
  shelf row falls back to tapping its OCR-located title, because agent-device reports the row button covered by its own
  subtitle element. Assertions are unchanged.
- `discussion-visits*.mp4/gif`: the PR's `discussion-visits.test.contract` on iOS. ea66cec: 2/2 passed. main `1b64ac8`
  (same Contract copied in): 0/2: compose-post and reply-send enabled on a different gateway with no destination notice,
  and a fresh nested bookmark restored a stale "Replying to". The `--touch platform` attempt lost one long-press touch
  (Exact's own timing note); without real touches the run passed.
- MP4s re-encoded to 590 px wide for size.
