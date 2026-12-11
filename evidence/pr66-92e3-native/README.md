# PR #66 — iOS direct-comment evidence

Source `92e3c66cdce5c70ac44cf95beab4bbc20692606a`, Exact `94b8671f70fe2e25b307a40e7fce66dc27c9f802`, Clipper slot 1 (Ion Seed Exact). This commit contains evidence only.

| Case | Native result | Video |
|---|---|---|
| Encoded pinned root | Historical root rendered; Search and Go pasted all 154 original UTF-8 bytes, including `%76` and `%62`. | [GIF](encoded-root.gif) · [MP4](encoded-root.mp4) |
| Unicode pinned reply | Historical reply and cited historical root rendered; Search and Go pasted all 172 original UTF-8 bytes, including `café%20雪`. | [GIF](unicode-reply.gif) · [MP4](unicode-reply.mp4) |
| Live public comment from PR description | Opened read-only, at the supplied site/address; selected text starts “Starting US-READ-14”. | [Reader](public-reader.png) |

The recordings show the toolbar Share, system Copy, and system edit-menu Paste into the empty Search and Go field. A unique sentinel was written before each Copy. The field's observed UTF-8 bytes match the expected files (`cmp`, no trailing newline or normalization). The iOS Remote Share Sheet sometimes withholds Copy from accessibility or reports sheet-local bounds. The driver taps the real visible Copy control located by screenshot OCR: Vision for the successful root capture, Tesseract for the reply. GIFs use ffmpeg `fps=10,scale=390:-1` on `ion-seed-dev`; MP4s are the original simulator recordings. These are simulator results, not a physical-device test.

- Native Exact Contracts: 57 passed, 0 failed, 1 web-only skip across 12 checked-in suites. A supplemental native live-public Contract passed 1/1, for **58 passed, 0 failed, 1 skipped** total. The pinned-root Contract also opened the target document at the supplied site, and the two pin Contracts checked the fixtures for writes.
- Bun: 635 passed, 0 failed. The existing public loader check passed unchanged. The live link also rendered in the native UI.
- Slot 1 released; no remaining automation sessions. The PR head checkout remained clean, and no PR or preview state was changed.

## Rerun

From the execute sandbox through Enuc, on an assigned slot 1. Before simulator commands, release the slot. In the staged Clipper checkout, verify HEAD and Exact pin, link sibling `exact` to `/Users/ionexact/Code/exact` if absent, and run `bun install --frozen-lockfile`. Place the evidence drivers in `../evidence` (not the app source tree).

```sh
bash bin/enuc-ssh 'ssh clipper-seed-exact SEED_EXACT_SLOT=1 seed-exact release'
bash bin/enuc-ssh '~/bin/job start pr66-build-rerun -- ssh clipper-seed-exact SEED_EXACT_SLOT=1 SEED_EXACT_APP=/Users/ionexact/wt/ion-us-read14-pr66-92e3/mobile seed-exact build'
bash bin/enuc-ssh '~/bin/job wait pr66-build-rerun 45'
bash bin/enuc-ssh '~/bin/job start pr66-tests-rerun -- ssh clipper-seed-exact SEED_EXACT_SLOT=1 SEED_EXACT_APP=/Users/ionexact/wt/ion-us-read14-pr66-92e3/mobile seed-exact test direct-comment.test.contract read.test.contract open-site.test.contract open-site-activity.test.contract page-details.test.contract browser-trails.test.contract discussion-visits.test.contract bookmark-route-parity.test.contract bookmark-encoded-gateway.test.contract reader-web-link.test.contract reading-polish.test.contract scoped-activity.test.contract /Users/ionexact/wt/ion-us-read14-pr66-92e3/evidence/public-direct-comment.test.contract'
bash bin/enuc-ssh 'ssh clipper-seed-exact mkdir -p /Users/ionexact/wt/ion-us-read14-pr66-92e3/evidence/rerun; ~/bin/job start pr66-copy-rerun -- ssh clipper-seed-exact bash /Users/ionexact/wt/ion-us-read14-pr66-92e3/evidence/run-native.sh rerun encoded-root unicode-reply public'
# Read individual .exit files after completion; use a fresh directory for each rerun.
bash bin/enuc-ssh 'ssh clipper-seed-exact SEED_EXACT_SLOT=1 seed-exact release'
```
