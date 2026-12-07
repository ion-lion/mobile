# Mobile PR #10: iOS simulator accessibility geometry

Acceptance source: [mobile#7 comment 7479367067](https://github.com/seed-hypermedia/mobile/pull/7#issuecomment-7479367067). Measured [PR #10](https://github.com/seed-hypermedia/mobile/pull/10) head `a68ace4e8c3320a86c0a96b4f8edfd27f0bcda1c` on the dedicated **Ion Seed Exact** iPhone 18 Pro simulator, iOS 27.0, 402×874 pt, 7 Dec 2026. Bundle `media.hyper.seed`, version `0.1.0`; installed `Seed` executable SHA-256 `11c987b93aa51370186670dab45a27d43e953fc9c3ac8443b361fe269c6073a7` matched the local clean head's built executable. No rebuild, reinstall or URL regression retest.

## What the simulator showed

These are native accessibility rectangles from the simulator's `agent-device snapshot -i --json`, not a map of the actual touch response at every point. Sizes are width × height, in points, rounded to two decimals here. Light and dark matched for the controls below. Default is `large`; max is `accessibility-extra-extra-extra-large`. Each setting was read back from the simulator.

| Ax control | Default | Largest accessibility text | Result |
| --- | ---: | ---: | --- |
| Start-page Inbox bell | 36×36 | 36×36 | Below 44×44 in both axes; center activation routed to Activity. |
| Open site (start and Documents reader) | 98.67×36 | 114×36 | Below 44 pt tall. |
| Browser identity chip; Tabs button | 44×44 each | 44×44 each | Meets frame minimum. |
| Start address; Documents reader address | 282×52 each | 282×194; 282×116 | Meets minimum. The start prompt wraps over three lines without visible loss; Documents and its `Seed · hyper.media` origin fit in the sampled reader. |
| Browser Back; Forward | 44×44 each | 84.67×91.67; 84.33×91.67 | Meets minimum. |
| Share; Ask an agent | 48.67×44; 49×44 | 109.33×91.67; 107.67×91.67 | Meets minimum. |
| Picker row Close (`Close tab: …`) | 67.33×44 | 173.33×77.33 fully visible | Meets minimum. The button wraps underneath the title, not off the right edge; scroll to reveal it. |
| Picker Done (dismisses the whole picker; not Close tab) | 65.33×36 | 74×36 | Below 44 pt tall. |
| Read / Activity / Agents / Me strip AX buttons | 98×54 each | 98×54 each | Meets frame minimum. |
| Signed-in Activity: Email notifications; Refresh activity | 41.33×36; 37×36 | 47.33×36; 42.33×36 | Below 44 pt tall. |
| Signed-in Activity: empty-state Refresh | 83×34.33 | 217×77.33 | Below 44 pt tall at default only. |
| Signed-out Activity: Open Me | Not measured | Not measured | No Open Me on this signed-in installation. |

At max, the picker initially has no visible Close AX node: the first rows consume the viewport. After scrolling, the Close labels are fully readable. Long tab titles are visually ellipsized at two lines (e.g. `Mobile: full / Seed UR…` in the bottom still); the Close AX label still includes the full title. At the bottom, `Close tab: New tab` has a 173.33×69.33 visible AX frame (`y=742.67…812`, ending at the collection's bottom edge), still above the minimum, and the visible Close lettering is intact. No existing tab was closed. These results do **not** reproduce the historical draft's modal Inbox/Identity Close or clipped 43-point identity row.

## Navigation and remaining acceptance

This simulator had an existing selected identity. Inbox displayed Activity → **Nothing yet**, not the signed-out **No identity selected / Open Me** page; no Inbox/Me modal Close exists on the exercised route. In all four combinations the bell selected Activity, the strip's **Me** selected Me, and **Read** returned to the same start tab. The entire saved Read trail file was byte-identical immediately before and after each of those three-step transitions. Existing identity, Keychain and vault were left alone. The original light / `large` settings and the prior trail file were restored byte-for-byte after the whole session.

The AX tree exposed `Address: Documents, Seed · hyper.media`; Read, Activity and Me reported selected on their respective screens; start Back and Share were disabled, start Forward enabled; Documents had Back and Share enabled and Forward disabled. Those are AX states, not observed speech. VoiceOver was not turned on or listened to; no claim about announcements, focus order/restoration, or double-tap activation, and no physical-device, signing or distribution claim.

Next: give the Inbox bell and picker Done native AX frames at least 44×44 (also review Open site and signed-in Activity actions), then remeasure. For signed-out acceptance, use this exact bundle on an explicitly approved empty-account simulator/profile or a signed-out physical test device, not removal of an existing identity; capture Inbox → Open Me → Me → Read at both text sizes and appearances. On physical hardware separately run the comment's VoiceOver-on pass: spoken origin and selected/disabled states, order and double-tap, focus restoration to the originating link after Back, and other-trail preservation when switching tabs.

## Evidence index

- [AX geometry JSON](ax-geometry.json): filtered native records for all 28 screen/setting captures, including the Read returns (identity and unrelated example URL redacted).
- Default light: [start](screenshots/default-light-start.png) · [reader](screenshots/default-light-reader.png) · [picker](screenshots/default-light-picker.png) · [Inbox](screenshots/default-light-inbox.png) · [Me strip](screenshots/default-light-me.png).
- Default dark: [start](screenshots/default-dark-start.png) · [reader](screenshots/default-dark-reader.png) · [picker](screenshots/default-dark-picker.png) · [Inbox](screenshots/default-dark-inbox.png) · [Me strip](screenshots/default-dark-me.png).
- Max light: [start](screenshots/max-light-start.png) · [reader](screenshots/max-light-reader.png) · [picker before scroll](screenshots/max-light-picker.png) · [picker scrolled](screenshots/max-light-picker-scrolled.png) · [picker bottom](screenshots/max-light-picker-bottom.png) · [Inbox](screenshots/max-light-inbox.png) · [Me strip](screenshots/max-light-me.png).
- Max dark: [start](screenshots/max-dark-start.png) · [reader](screenshots/max-dark-reader.png) · [picker before scroll](screenshots/max-dark-picker.png) · [picker scrolled](screenshots/max-dark-picker-scrolled.png) · [picker bottom](screenshots/max-dark-picker-bottom.png) · [Inbox](screenshots/max-dark-inbox.png) · [Me strip](screenshots/max-dark-me.png).

Gray overlays hide unrelated reader/start-page content, the identity-chip glyph, the signed-in Me body, and the test query in the default picker. Screenshots preserve the screen dimensions and control positions; AX rectangles are from the original captures. Stills only.
