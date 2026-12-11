# PR #71 — corrected pinned history on iOS

Product head `d233e52fbe78c418d6454bff6dbb0e2c6b51cd9a`, Exact pin `94b8671f70fe2e25b307a40e7fce66dc27c9f802`, Clipper iOS Simulator slot 1. Both runs used the same clean product checkout and its synthetic loopback gateway fixture. This is not a TestFlight run.

- [Focused iOS contract](contract.log): **2 passed, 0 failed**. It covers uppercase `HTTP://`, the exact history and Page details addresses, Share selecting text instead of URL, and missing-parent Retry without partial history.
- [Native journey](history.mp4) ([GIF](history.gif)): Search and Go opened the submitted history address. “Archived observation” and “First observation” appeared; the later correction did not. [Page details](page-details.png) ([accessibility](page-details.ax.txt)) kept `HTTP://` and `?%76=` as typed.
- From the history toolbar, native Share → Copy → iOS Paste into an empty Search and Go field reproduced all 173 UTF-8 bytes. [Expected](history-expected.bin) and [actual pasted value](history-ui-paste.bin) compare byte-for-byte with SHA-256 `5b5edaa3dbcea23902dc929c794742211add4f9884ffc1dd65915e1d820d9d38`. Direct `xcrun simctl pbcopy` and `pbpaste` each crashed with SIGSEGV (11); the successful check reads the native pasted field, not a direct pasteboard dump. See the [journey log](journey.log).
- The incomplete fixture displayed “The server did not return a complete history for this version.” at the original address both before and [after Retry](after-retry.ax.txt), with no partial history. [Slot release](release.log) returned no sessions.

The MP4 is the full journey played at about 1.67× (41.03 s). The workstation VM generated the 390 × 848 GIF at 10 fps (2,365,213 bytes).
