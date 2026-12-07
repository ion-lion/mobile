# mobile#10 · iOS reader link recordings

Both simulator recordings start on the local Glossary document. The native tap is on the same “Open international site” fixture button (`block-button-2`), targeting `https://bücher.example/catalog`.

| Recording | App revision | Result |
|---|---|---|
| before | `b8ccffdb86ed1c28d34ebd74446893765ece5ff2` plus only the candidate reader-web-link contract and read fixture | Unsupported web address; fallback Back button, no WebView. |
| after | `54d22967f0189078fa5b34b4aec9ca93131878bb` | Native WebView mounts in the selected tab. The reserved host does not load; browser Back restores Glossary with Forward enabled. |

On fixed head, Exact's native iOS contract driver ran the unchanged reader-web-link (2/2) and browser-trails (3/3) files. It was invoked with an independently managed `bun tools/test-server/index.ts` listening on IPv6 localhost because another user owned IPv4 port 4790. The runner asserted the encoded frame source `https://xn--bcher-kva.example/catalog`; the requested entry retained the original `https://bücher.example/catalog`.

Separate from the recordings, terminating and relaunching the app preserved both tabs’ IDs, cursors, and requested/committed entries. The selected tab returned to Glossary; Forward reopened the IDN WebView and Back restored Glossary. No claim of a successful guest load, manual VoiceOver testing, or physical-device coverage.

MP4s are native simulator recordings. GIFs are derived in ion-seed-dev using `ffmpeg -i in.mp4 -vf 'fps=10,scale=390:-1' out.gif`.
