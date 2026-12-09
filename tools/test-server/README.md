# Native publication fixtures

From the repository root:

```sh
bun exact.mjs test ios --sim "$EXACT_SIM" read15-space-directory.test.contract read15-space-directory-retry.test.contract publication-entry.test.contract
bun test tools/test-server/read15.test.ts
```

The contracts send `POST /read15/start` to Exact's combined test server on 4790. Only these tests start the two loopback
fixtures on 4791/4792. The same synthetic UID and paths exist at both origins; the second serves different paragraph
text. `POST /read15/assert-read-only` checks that the test made at least one fixture read and no writes, unknown
requests or unexpected rejected requests since its start. The retry test deliberately arms one directory-query 503. An
occupied port is a setup failure. The listeners stop when Exact stops the server.

For standalone device evidence, run `bun tools/test-server/read15-serve.ts` instead. Stop it before running Exact.
`GET /_counts` on either fixture returns that origin's method, path, request and response-status counts without
incrementing them. The fixtures serve only local config, account, resource, metadata, query and comment reads, never
proxy, and reject writes. Counts describe traffic to those two origins only; they cannot detect activity elsewhere.

## READ22 collection fixture

The three `read22-collection-*.test.contract` files use `POST /read22/start` on the combined server to start/reset a
closed-world reader on `127.0.0.1:4793`. Open `/hm/z6MkpjsgA1Dy1iAAgJ3wdthseA2iWdiryFW3FKAY4JemirkW/atlas`
there. `atlas` has a published Card default, `register` a List default, `ledger` and `empty` Table defaults. Defaults
are synthetic published **self-query block attributes**; the fixture has no signing key or write endpoint.

`atlas` serves all 60 direct children in one `Query` response. Its signed limit is 75, not the reader's 50-row
window. `register` limits its three candidates to two visible rows; searching can still find Sample 03. Dates tie across the boundary, query order differs from address order, and only Sample 60's summary contains
“Moonflower”. `Status` and numeric `Rank` may be absent. Each child has one or both of the Blue and Gold tags.
`POST /read22/fail-atlas-once` fails precisely the next Children query for `atlas`, not its signed header or another
collection. `/read22/assert-index-only` checks local window/search/sort activity **before** a result is opened;
`GET /_counts` on 4793 inspects all fixture requests. No second-page network outage is simulated for a local window.

Run the server fixture units without Exact or a simulator: `./dev test tools/test-server/read22.test.ts tools/test-server/read15.test.ts`.
