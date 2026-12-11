# Two spellings, one document: iOS bookmark persistence

| Clean build | Star literal `/café`, then escaped `/caf%C3%A9` | After process relaunch | Share → Copy → Paste into an empty search field |
|---|---|---|---|
| Base `2bcb284c7759f7565eccfd5da37eefa3f89e919d` | 1 fixture row → 0: the second star removes the first bookmark. Re-star the encoded address to leave a row to reopen. | 1 fixture row | Encoded: **63 bytes**; no independent literal row exists. |
| Head `49bf31667c65fb03194cd8bc2fb7cad2d01dd6da` | 1 → 2 | 2 fixture rows | Newest row: encoded, **63 bytes**. Second row: literal, **59 bytes**. Both read “Same Unicode passage”. |

Each `*-actual.bin` is the text-field value after a native Paste, not a pasteboard dump. Both builds verify the field starts empty, a fresh pasteboard write follows Share → Copy, and the pasted UTF-8 matches the expected bytes exactly. Built-in example rows are excluded. Same iOS simulator, pinned Exact runtime and loopback document; an app reinstall starts each build clean, but the tested relaunch does not reinstall. No HTTPS or installed TestFlight case was exercised here.

- [Before GIF (5×)](base/base.gif) · [original MP4](base/base.mp4) · [shelf after the second tap](base/12-base-collision-shelf.png) · [baseline results](base/result.json)
- [After GIF (5×)](head/head.gif) · [original MP4](head/head.mp4) · [shelf after relaunch](head/17-after-relaunch-shelf.png) · [head results](head/result.json)
- [Focused iOS shelf Contract](contract.log) passed on the head. It checks the two displayed addresses. The recordings separately check persistence and native Paste.

To repeat on assigned Clipper slot 1, build each clean checkout at the commit above. Give `python3 base-driver.py base` or `python3 paired.py head` the flags `--source /path/to/mobile --app /path/to/Seed.app --out /new/output/dir`. Each driver verifies the installed executable against that build, starts its local fixture, and records its input and output. The head driver also recognizes XCTest's alternate shelf-row identifiers; expected addresses, byte comparisons and fixture are unchanged. Source and executable identities are in each side’s `identity.txt`.
