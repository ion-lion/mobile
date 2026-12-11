# PR #66 — iOS before: encoded pinned root

- App source (PR base): `343da615341391e5af2931677fb7f7defa813100`; Exact: `94b8671f70fe2e25b307a40e7fce66dc27c9f802`. Recorded on the Clipper iOS Simulator, slot 1.
- In Search and Go, enter and open the direct pinned root URL from the [head recording](https://raw.githubusercontent.com/ion-lion/mobile/c165b3afd4a741b63ad48c04d40ed24820974c86/evidence/pr66-92e3-native/encoded-root.gif). The app received the identical 154 input bytes, including `%76=%62` (SHA-256 `58c618aa892e8ba42fd6af7290cf55124faf3cf7aa79f48a5eadbf1d8b5cd5aa`). The fixture server and data were run unchanged from head source `92e3c66cdce5c70ac44cf95beab4bbc20692606a`, not from the base tree.
- The supplied fixture gateway returned HTTP 200 with the pinned comment. The base app instead showed **Document**, **Retry**, and **“This document is unavailable (comment).”** The root text (“Can we add the river crossing to the field guide?”) did not render. No fixture writes occurred.

[GIF](encoded-root.gif) (1,042,613 bytes, converted in the dev VM with `fps=10,scale=390:-1`) · [Original MP4](encoded-root.mp4) (3,941,078 bytes)
