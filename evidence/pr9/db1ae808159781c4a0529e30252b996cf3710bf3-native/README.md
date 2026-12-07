# Mobile #9: encoded gateway Copy before save and after relaunch

Product `db1ae808159781c4a0529e30252b996cf3710bf3`, Exact `94b8671f70fe2e25b307a40e7fce66dc27c9f802`, Clipper / iOS 27.0. Both recordings contain the native Share → Copy → paste interaction twice. The `*-actual.bin` files are the values pasted into Open Site, not a serialization of the app’s share payload. `cmp` matched each expected file; no trailing newline. The shelf key uses `hm://` instead of the submitted gateway, while the literal apostrophe and `%27` remain distinct.

| Journey | Before | Reopened | Pinned passage |
| --- | ---: | ---: | --- |
| Bare encoded gateway, header star | 207 bytes | 195 bytes | Mobile |
| HTTPS encoded account, Page Details | 215 bytes | 195 bytes | obile |

The HTTPS driver is the prepared `../db1ae808-check` driver. For bare, place `settled-journey.py` and `settled.sh` beside that driver. They wait for tab restoration and use Back to reach Start when the simulator already has eight tabs. Neither changes fixture bytes or assertions. `exit` is the actual driver exit status. Earlier attempts that overlapped another process, tapped the transient Start during restore, or tapped a disabled New tab are not used. Only this bare test bookmark was removed before replaying it.

Initial iOS command: `seed-exact test bookmark-encoded-gateway.test.contract bookmark-route-parity.test.contract bookmark-trails.test.contract open-site.test.contract open-site-activity.test.contract read.test.contract ~/Code/pr9-be10/qa/discuss-readonly.test.contract`. The first six files passed all 22 cases. The last file could not start its simulator FIFO in that invocation. See PR for rerun disposition. The two videos do not establish full story coverage.
