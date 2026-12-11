# Native selected-contact evidence for `bec57cb`

- **Product head:** [`bec57cbffc2a0a06920f8016c56e0c879bbfbb1e`](https://github.com/ion-lion/mobile/commit/bec57cbffc2a0a06920f8016c56e0c879bbfbb1e), verified before build, after build and after the iOS Contract run. **Exact:** `94b8671f70fe2e25b307a40e7fce66dc27c9f802`; **Bun:** `1.4.2`. [Standalone build log](ios-build.log) · [Installed simulator app identity](native/identity.txt).
- **iOS Simulator:** `direct-contact.test.contract` passed **3/3** against the existing dedicated loopback fixture: historical/latest/historical, stale or invalid responses and Retry, and the unsupported-gateway refusal. [iOS Contract log](ios-contract.log).
- **Native UI:** encoded historical address → native Share → Copy → system Paste into the address field → latest → historical again. The fixture recorded exactly the three expected Resource requests in order, with no unexpected requests. [Journey log](journey.log) · [Capture driver](capture-driver.py), reused from the prior Clipper run with only the head and evidence paths/label updated.
- **Exact bytes:** [expected](native/expected-url.bin) and [pasted](native/pasted-url.bin) are identical, **155 UTF-8 bytes**, including literal `%76` and lower-case `%2f`. SHA-256: `49aeaa11430f1839c18bd824d737c184999f8716487a42bc4ded6c95788a7c0b`. [Field before Paste](native/paste-field-before.json) · [Field after Paste](native/paste-field-after.json) · [Screenshot after Paste](native/paste-field-after.png).
- **Recordings:** [MP4](native/contact.mp4) (1,635,580 bytes, normal speed) · [GIF](native/contact.gif) (2,045,938 bytes, 2× speed). Both were encoded from the same Clipper simulator movie in the Enuc VM and decoded successfully. [Encoding log](media-encode.log) · [Encoding commands](encode-media.sh) · [Checksums](SHA256SUMS).

[Historical](native/selected-historical.png) · [Share sheet](native/share.png) · [Latest](native/selected-current.png) · [Historical reopened](native/selected-historical-reopened.png)

## Limits

This is a source-built iOS Simulator run using a local fixture. No physical device, installed TestFlight beta, deployed gateway, or native baseline was tested. `simctl pbcopy` and `simctl pbpaste` crashed; byte comparison used the actual address field after system Paste, not a direct pasteboard dump. The recording covers the successful journey; the Contracts cover refusal and Retry.
