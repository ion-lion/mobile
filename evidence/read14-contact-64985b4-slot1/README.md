# iOS verification blocked before launch

Requested product head: [`64985b4f148d451ead7ff8e2b2ea47eb0341c9aa`](https://github.com/ion-lion/mobile/commit/64985b4f148d451ead7ff8e2b2ea47eb0341c9aa) (`ion-lion/mobile:read14-contact-view`). The fork ref resolved to that exact commit. Only Clipper slot 1 was addressed, through the Enuc relay and the `seed-exact` helper.

[Relay transcript](clipper-slot-1.log) (simulator UUID redacted): preflight and final release both succeeded with no sessions. Slot 1's default checkout reported `0e6ca52`, not the target. `seed-exact test direct-contact.test.contract` with the isolated app path exited 1 at the helper's `cd` (line 41), before running the contract. The helper's advertised commands do not include checkout provisioning or video recording. The relay file was not executable in the VM; invoking that same script with `sh` worked.

No native product result: no contract cases, field or CID assertions, Retry, older-server refusal, or native Share → Copy → Paste. No screenshot, video or GIF was produced; older evidence is not evidence for this head.

To retry: provision a new slot-1 `~/Code/.../mobile` worktree pinned to the exact target (do not change the default checkout), and authorize or expose slot-1 fixture setup, native Share/Copy/Paste, recording and artifact export. Use the native driver pattern from mobile #71 and the matched baseline/refusal evidence from #72. Release the simulator again after collecting evidence.
