# US-READ-14 · retained branch, not shipped

App `00b590aa77bef341874e6a58ed117920a6e720a1`; Exact `94b8671f70fe2e25b307a40e7fce66dc27c9f802`; iOS Simulator. The three affected Contracts passed (8 read fidelity, 1 bookmark Unicode, 3 discussion visits). The unchanged story script passed its five implemented steps; the sixth is pending. The story runner and driver library were supplied externally because this branch predates them.

In a separate standalone app run, Open site took the history URL from the pinned-history Contract. The view showed “Archived observation” and “First observation”. Share → iOS Copy → Paste into a new Open site field preserved the exact URL, including `?%76=`. The expected and actual files are 173 UTF-8 bytes each (SHA-256 `3ca343326c1d4a8dcd31312d77e9a703602c11439a5b6cf45338d3095d58faa0`). The actual value was read from the field after Paste, not from the share preview or a direct pasteboard dump. No VoiceOver activation probe in this run.

Separate next-gap check: `MOBILE=/absolute/path/to/mobile bun direct-comment-check.ts` on main `929679e1ff9731decef22a39c41b0e250f600603` returned the exact gateway address but “This document is unavailable (comment).” The same public gateway's Resource response contains the known comment text and target document. This is a loader result, not an iOS test of comments opened by direct address.
