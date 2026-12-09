# READ-14 — Unicode bookmark, native iOS baseline

On main `bf0e2fc369c696932e0ae581da1f4bd423cc28fc` the native reader opened the same synthetic document both ways. Copy preserved both submitted addresses **before** saving. Only literal `café` lost its spelling on the trip through the bookmark shelf. The expected behavior in this comparison is preservation of the submitted UTF-8 bytes, not just an equivalent lookup.

| Submitted suffix | Before save: native Copy → Paste | After relaunch and All bookmarks → reopen: native Copy → Paste |
|---|---|---|
| `/café` | `/café` (59 B, exact) | `/caf%C3%A9` (63 B, expected 59) |
| `/caf%C3%A9` | `/caf%C3%A9` (63 B, exact) | `/caf%C3%A9` (63 B, exact) |

Common prefix: `hm://z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53`. No query/fragment. Each case starts with freshly installed app data on the dedicated Ion Seed Exact simulator. A read-only synthetic server on a distinct loopback port serves the same document, title and paragraph; the two cases differ only in path spelling. This is a spelling failure, not a different-document failure. It does not isolate which product function first rewrote the URL, cover HTTPS gateway input, named views or rich blocks, or verify TestFlight delivery.

### Recordings and bytes

[Literal MP4](literal/literal.mp4) · [literal expected](literal/after-expected.bin) · [literal actual](literal/after-actual.bin)

![Literal path journey](literal/literal.gif)

[Encoded MP4](encoded/encoded.mp4) · [encoded expected](encoded/after-expected.bin) · [encoded actual](encoded/after-actual.bin)

![Encoded control journey](encoded/encoded.gif)

Both recordings show Open site, native Share → Copy, Paste into an empty field, bookmark star, process termination/relaunch, shelf reopen and another Share → Copy → Paste. The `.bin` files contain the UTF-8 bytes of the text read from the native pasted field (no trailing newline), not a direct dump of every pasteboard representation. Each Copy has a newly written pasteboard manifest. See the AX records, read-only fixture request logs and `verify.py`.

### Reproduce on exclusive Clipper slot 1

With the slot allocated, run the required initial `seed-exact release`. Place these scripts under `~/work/read14-unicode-native-bf0/` beside a clean clone named `mobile`. Check out the source SHA above, ensure `~/Code/exact` matches `mobile/exact.rev`, run `bun install --frozen-lockfile`, then `EXACT2=$HOME/Code/exact SEED_EXACT_APP=$PWD seed-exact build` from `mobile`. Run `bash run.sh literal` and then `bash run.sh encoded` from the scripts directory. The driver intentionally records mismatches rather than aborting after a byte difference. Release the slot at the end. To verify this published baseline, run `python3 verify.py` from this directory. GIFs were converted in the VM with `ffmpeg -i in.mp4 -vf 'fps=10,scale=390:-1' out.gif`; MP4s are the full simulator recordings.
