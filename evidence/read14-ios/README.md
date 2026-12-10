# Native pinned-address checks

App `60740c515a595c97ae2bfd62c91770a4088a005b`, pinned Exact `94b8671f70fe2e25b307a40e7fce66dc27c9f802`, iOS 27.0. Clean build, unchanged local fixture, exclusive fixture lock. The 10 Contract cases passed: read-fidelity 6, bookmark-unicode 1, discussion-visits 3.

In two separate Open Site visits, the reader showed the archived name, fixture site and pin. Tapped Share, tapped the iOS Copy action, opened a new Open Site field and used its Paste menu. Compared UTF-8 from the pasted field to the exact submitted `read-fidelity.test.contract` literals. `cmp` succeeded for both (182 bytes attributes, 180 metadata). The web Share driver uses different literals; its byte counts are not the native expectations. `copy.gif` / `copy.mp4` show the attributes screen through Paste, trimmed from the simulator recording. No claim about other share receivers.
