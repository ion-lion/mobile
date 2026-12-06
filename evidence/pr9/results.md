# Native results at 6a2fe965

Base `735d0a0` and the first PR head `be10c767` both armed `trailIncoming` for clock 4 after tapping the historical link at clock 3. Base settled at 4 and issued the historical read. The earlier head returned `settled:false, reason:busy` at 3; the same trail token stayed visible in state, `trailLeaving` was false, and the covered document held an inactive, hidden “Loading comments” progress indicator. The new head mounts loading indicators only on active surfaces. No clock padding or assertion changes.

- iOS Read 13/13, Open Site 4/4, Activity reply route 1/1, bookmark route parity 2/2, read-only discussion 5/5. Loopback fixture port 48709. Dev-server post not included.
- Unmodified scoped driver: content tap and Retry requested the pinned version on the original gateway. Both Share assertions retained the original address.
- Held Retry, covered fetch suppression, same-address visit isolation, two-gateway discussion and native Share drivers passed. Literal and escaped HTTPS ranges copied byte-for-byte from the actual share sheet (195 and 201 bytes). See README and recording.
