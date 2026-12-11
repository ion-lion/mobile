# Pinned revision history — paired iOS evidence

Base `b334470c9d574882dd78335c2385e558962df958` and head `59e9646ae6eb20510726110c61bb80396ecbbb82`, Clipper's Ion Seed Exact iOS Simulator (slot 1), Exact pin `94b8671f70fe2e25b307a40e7fce66dc27c9f802`. Both standalone builds came from pristine product checkouts and used the same loopback gateway fixture from head. The fixture's Resource and ListChanges response transcripts compare byte-for-byte across the two runs. The fixture is synthetic and has no real user data.

| Check | Base | Head |
|---|---|---|
| Search and Go to the exact pinned history URL | `Document` / “This reader cannot display the requested view.” | `Revision history` shows “Archived observation” and “First observation”, with the selected pin and `http://localhost:4790`; no later correction or document body. |
| Native Share → iOS Copy → Paste into fresh Search and Go field | 173 UTF-8 bytes; exact match | 173 UTF-8 bytes; exact match |
| Open the missing-parent URL and tap Retry | Same generic unsupported-view error at the exact URL, including after tap | “The server did not return a complete history for this version.” at the exact URL, including after tap; no partial history row. The fixture stays incomplete. |
| `seed-exact test direct-history.test.contract` | 0 passed, 2 failed (exit 1) | 2 passed, 0 failed (exit 0) |
| Focused `revision-history.test.ts` | Not present | 15 passed, 0 failed (108 assertions) |

The copied value was read from the iOS text field after using the native Paste menu, not from the share preview or a direct pasteboard read. The expected and actual files on both runs have SHA-256 `3ca343326c1d4a8dcd31312d77e9a703602c11439a5b6cf45338d3095d58faa0`; all four are byte-identical, including the literal `?%76=` query spelling. There was no VoiceOver activation check.

| Side | Full simulator MP4 | GIF (390 px wide, 10 fps) | Inline still |
|---|---:|---:|---:|
| [Base](base/journey.log) | [19,144,120 bytes](base/history.mp4) | [2,322,282 bytes](base/history.gif) | [56,754 bytes](base/inline.png) |
| [Head](head/journey.log) | [20,154,466 bytes](head/history.mp4) | [2,303,110 bytes](head/history.gif) | [138,130 bytes](head/inline.png) |

The [same head contract](https://github.com/ion-lion/mobile/blob/59e9646ae6eb20510726110c61bb80396ecbbb82/direct-history.test.contract) ran on both sides. To give Exact's managed server the head fixture for the base contract run, only the base **test-server entry point** temporarily delegated to the unmodified head fixture. This was done after the standalone recordings; it did not change the base data app or any product source, and was [restored](checkout-verification.txt) after testing. See the [adapter transcript](base/contract-fixture-adapter.log), [base contract](base/contract.log), [head contract](head/contract.log), and [focused unit transcript](head/unit.log).

Setup failures retained in `setup/`: the first base build was missing dependencies (fixed with `bun install --frozen-lockfile`); the historical driver's “Open site” toolbar label and exact “Open” result label no longer matched this app. The rerun drove the current Search and Go toolbar and the full exact “Open <URL>” row on both commits. Native AX used XCTest fallback for some snapshots. The optional inline-still conversion was retried with `ffmpeg -nostdin` after the initial invocation read from the shell script's input. Neither setup issue is a contract result. [Slot release transcript](release-capture.log).
