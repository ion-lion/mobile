# US-READ-13 mixed trail — PASS, Clipper iOS simulator

Tested the installed `media.hyper.seed` standalone from mobile#10 `54d22967f0189078fa5b34b4aec9ca93131878bb`. Installed bundle matched the fixed worktree build (`diff -qr`); Seed executable SHA-256 `de6668089677413d9d7a38e82f6143cdcaeadfd4dc89b6ee75b94afe5c750876`. No rebuild or product edit. Simulator only, not VoiceOver. IDN not retested.

[Recording](mixed-trail.mp4) · [GIF](mixed-trail.gif) · [Observed trail checkpoints](checkpoints.json) · [Settled web page after relaunch](17-settled.png)

1. In a new tab (92), open Atlas Ledger (Seed A), scroll into the ledger, enter the ordinary HTTP address and choose **Browse as web page**, then enter Birch Station (Seed B) and choose **Open**. A and B use distinct synthetic account UIDs and loopback origins. The guest served Amber Window; the request retained `?way=amber%2Fblue` and the stored/committed URL also retained `#ordinary`.
2. From B press **Back** twice: Amber Window, then Atlas Ledger. **Forward** twice: Amber Window, then Birch Station. Each checkpoint checked rendered content plus full requested and committed URL. The same three entries (93, 95, 97) occupied cursor indices 0, 1, 2 in one tab.
3. Back twice to Atlas; switch to populated Glossary (10) and back. Close Atlas, verify tab 92 absent, then **Reopen closed tab**. The tab ID, cursor and entries returned. Glossary retained its cursor and entries.
4. Terminate the app and launch again: tab 92 selected on Atlas, all tab IDs, cursors and requested/committed entries unchanged. Forward again reached Amber Window. One helper assertion sampled the WebView while loading; without another UI action it settled on the correct page (linked screenshot).
5. Atlas's saved offset stayed `y=497.6666666666667`. Its body pixels matched immediately before leaving, after Back, after switching back, after reopen, and after relaunch: full-width 1400-pixel RGB crop starting at y=420, SHA-256 `527cf1c31b15da40cc4925395a8fcba7e016d2d280f5bd3635481a9e29973eda`. This is not a whole-screen comparison.

Media concatenates the two actual simctl recordings in order, at 2× speed, without reenactment. Original recordings and raw checkpoints were copied to the ion-seed-dev guest. Closed the test tab, restored Glossary, stopped only this run's fixture. Final `seed-exact release`: `closed seed-exact` and `{"sessions":[]}`.
