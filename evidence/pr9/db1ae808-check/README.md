# Fresh iOS check for mobile #9 (`db1ae808`)

Prepared on Linux; **no native pass or recording is claimed**. Use only while holding the Clipper simulator. In the mobile checkout, build and install `db1ae808159781c4a0529e30252b996cf3710bf3` with the Exact revision in `exact.rev`. Use the dedicated test shelf, empty of these two exact rows (do not reset unrelated user data). Clone this evidence branch separately; keep its directory structure. From the product checkout, with `D` set to this evidence directory on Clipper, run:

```sh
bash "$D/run.sh" bare-star /tmp/pr9-db1-bare-01
bash "$D/run.sh" https-details /tmp/pr9-db1-https-01
```

These use the prior recording harness and its Clipper environment. The inputs now distinguish literal `tag=a'b` from `tag=a%27b`. Both read a pinned passage, check the original native paste, save through the indicated control, relaunch the app, reopen from All bookmarks, and compare the native paste to the expected `hm://` address. The title is shared by both fixtures: the passage (`Mobile` versus `obile`) and byte check identify the reopened row. Preserve `exit`, `identity.txt`, clipboard bytes, AX trees and MP4. Convert successful recordings to inline GIFs and link the originals. Run the new `bookmark-encoded-gateway.test.contract` via the iOS Contract runner separately; these manual-journey drivers do not replace that assertion.
