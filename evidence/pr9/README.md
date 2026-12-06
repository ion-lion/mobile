# iOS simulator, mobile PR 9

Native standalone app built at `be10c767f16295326e40ce1296c83b1926333e41`, Exact `94b8671f70fe2e25b307a40e7fce66dc27c9f802`. The uninterrupted MP4 (13.88 s) starts in Open site with a literal historical range address, opens the rendered document, presents the iOS activity sheet, and taps Copy. GIF from this MP4, not screenshots. No post or account write. The escaped range was also exercised in a separate simulator launch.

Verified the fresh general pasteboard manifest written by `media.hyper.seed` after each Copy. Compared the first declared pasteboard type against the input file with `cmp`:

| Fragment suffix | Primary representation | Bytes | SHA-256 (input and copied value) |
| --- | --- | ---: | --- |
| `#Qrxw_QGI[0:6]` | `public.utf8-plain-text` | 195 | `2be9959beb93b55e8fc388f3331ccd019d110dfd3612fc8342dd62bdcf37b022` |
| `#Qrxw_QGI%5b0%3a6%5D` | `public.url` | 201 | `3d4539c1f1af13a7c983d712b3d8db0ef82a2d175bf808e687b04f6df79abe46` |

Inputs also include `%76=…&tag=a%2fb&tag=a+b`. iOS supplied an additional normalized URL representation for the literal case; the primary text preserved its brackets.
