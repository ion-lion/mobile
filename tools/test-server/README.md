# Native publication fixtures

From the repository root:

```sh
bun exact.mjs test ios --sim "$EXACT_SIM" read15-space-directory.test.contract read15-space-directory-retry.test.contract publication-entry.test.contract
bun test tools/test-server/read15.test.ts
```

Exact's combined test server on 4790 starts the two loopback fixtures on 4791/4792 when it boots, so a test can open a
fixture address as its first step (the discuss thread tests do). Contracts send `POST /read15/start` to reset the
read-only baseline (it also starts the fixtures if the boot could not). Under `tools/test-ports.mjs` a run moves the
combined server, both fixtures and the mock agents server's 3068 to its own block of ports. The same synthetic UID and paths exist at both origins; the second serves different paragraph
text. `POST /read15/assert-read-only` checks that the test made at least one fixture read and no writes, unknown
requests or unexpected rejected requests since its start. The retry test deliberately arms one directory-query 503. An
occupied port is a setup failure. The listeners stop when Exact stops the server.

For standalone device evidence, run `bun tools/test-server/read15-serve.ts` instead. Stop it before running Exact.
`GET /_counts` on either fixture returns that origin's method, path, request and response-status counts without
incrementing them. The fixtures serve only local config, account, resource, metadata, query and comment reads, never
proxy, and reject writes. Counts describe traffic to those two origins only; they cannot detect activity elsewhere.
