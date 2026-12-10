# Native pinned-address checks

App `60740c515a595c97ae2bfd62c91770a4088a005b`, pinned Exact `94b8671f70fe2e25b307a40e7fce66dc27c9f802`, iOS 27.0. Clean build, unchanged local fixture, exclusive fixture lock. The 10 Contract cases passed: read-fidelity 6, bookmark-unicode 1, discussion-visits 3.

In two separate Open Site visits, the reader showed the archived name, fixture site and pin. Tapped Share, tapped the iOS Copy action, opened a new Open Site field and used its Paste menu. Compared UTF-8 from the pasted field to the exact submitted `read-fidelity.test.contract` literals. `cmp` succeeded for both (182 bytes attributes, 180 metadata). The web Share driver uses different literals; its byte counts are not the native expectations. `copy.gif` / `copy.mp4` show the attributes screen through Paste, trimmed from the simulator recording. No claim about other share receivers.

## What the rich page sounded like

Pinned `/rich-reading`, iPhone 18 Pro simulator, iOS 27.0, Xcode 27.2, maximum content size (`accessibility-extra-extra-extra-large`, read back before launch). `XCUIVoiceOverService.enable/currentSpeech/moveForward` captured actual focus utterances in sequence. The walkthrough reached Discussion and the tab bar. The recorder's successful exit means it collected the transcript, not that the page passed. This was not an SE-width phone or a physical gesture/audio test. The service returned some strings ending mid-target; this traversal cannot prove the targets themselves were shortened.

| Fixture | Observed on PR head |
|---|---|
| B1 order | Field notes, 1., First observation, 2., Second observation, `x < 2`, `x² + y²`, in order. Page title announced as Heading; Field notes was not. |
| B2 table | One utterance containing Markdown pipes, dashes and both rows. No cell-by-cell focus or header association in forward traversal. |
| B3 missing media | Image caption, then `Wind on the ridge Video Link`, then `observations.csv File Link`. No missing-image state or recovery action announced. Following the file/video link or restoring the asset wasn't tested. |
| B4 targets | Historical note was labelled Unsupported block: Link; utterance for its target ended at `/future-blo`. Open note and Future block fixture were links. Ridge map included its web target. Nostr exposed its label, text and target. This is not proof that following a link preserves its pin. |
| B5 query and future block | Query explicitly said “Couldn't load this list.” FutureWidget exposed its type, text and start of target; no successful query result claimed. |
| B6 overlap | Emoji survived, but the overlapping marks were read as literal Markdown punctuation; the link was read as `/d/%40read…` syntax rather than as its own focusable link. Visual contrast, fonts and color not established by speech. |

To repeat, use the fixture from the tested PR head under the shared fixture lock. Open the pinned URL from `read-fidelity.test.contract` in the app, set maximum text size and reopen. From scratch run `bash make-vo.sh`, then `EXACT_SIM=<assigned UDID> SeedVO/run.sh`. Inspect the `SEED_VO` records, not just XCTest's pass count. Restore prior content size and release the simulator after the run.

**Main comparison.** Built `c35b2fa547aa0575a7b273007fff75214f17586c` with its matching Exact pin and ran the same XCTest traversal on the same simulator at maximum text size, still serving the unchanged PR fixture. Both main and the PR read the table as a Markdown string and spoke formatting and route syntax in the final paragraph. See `voiceover-main.jsonl` and `voiceover-head.jsonl`. These are existing read-fidelity defects, not regressions introduced by the attributes view.
