# Direct public comment — browser before/after

- Scope: Chromium visible web app running pinned Exact `94b8671f70fe2e25b307a40e7fce66dc27c9f802` on Linux workstation; app opened **Open Site** and navigated to the exact same direct comment plain URL in both runs.
- URL: `http://127.0.0.1:4962/hm/z6MkpjsgA1Dy1iAAgJ3wdthseA2iWdiryFW3FKAY4JemirkW/z6ABmKhdwALusN?%76=%62afyreibaioatetxhyzrrjvhfln4f7ryzksfug3kz7xmhdfnxfugepadvoq`
- Transport: both runs used the same read-only `tools/test-server/read15-fixtures.json` supplied-site fixture on 4962, primary fixture on 4961, app on 4964, built with `SEED_TEST_SERVER=http://127.0.0.1:4960`, `SEED_AGENTS_MOCK=http://127.0.0.1:4963`.
- Before: detached clean checkout of base `343da615341391e5af2931677fb7f7defa813100`, compiled independently; shows `This document is unavailable (comment).` No direct-comment-selected control existed.
- After: uncommitted `ion/read14-direct-comment` at same base; `direct-comment-selected` visible and body reads `Can we add the river crossing to the field guide?`.
- Each PNG is a 420×860 real Chromium screenshot. Each MP4 is a 2.5 s segment captured as browser video and encoded H.264; each GIF derives from its MP4 with `fps=10,scale=390:-1` (palette quantized). No UI mockups or simulations. The after video ends at selected comment; before ends at the unavailable screen.
- Limits: synthetic local public-comment fixture rather than an externally hosted Seed site; Chromium/web not iOS; after code is uncommitted and may change. Baseline fixture module sourced from the after checkout because the base lacks direct-comment fixture data; both runs used that identical module and fixture body.
