# Contact naming fixture (US-PEOPLE-03)

`contact-name.test.contract` uses the existing reader's synthetic Hypermedia profile at `http://localhost:4790`
and public BIP39 vector identities. It covers signed-out browsing, both editor entry points, trimmed save, rename,
failed publish/retry, cancel, switching to an independent signer and back, and confirmed removal.

`POST /contact-fixture/reset` clears only contact state; `fail-once` rejects the next valid Contact publish;
`assert` accepts `{writes, owner?, name?}` and returns 409 on a mismatch (`name: null` means no record).
`GET /api/AccountContacts?__value=OWNER` returns the owner-scoped rows. Contact publishes are decoded with strict
DAG-CBOR and verify the actual signature, authority, synthetic subject, stable record ID and preservation of following.
Successful replies acknowledge the exact blob CID. Other Contact authorities cannot publish through this fixture.
The following-preservation and wire validation cases run in `bun test tools/test-server/contact-fixture.test.ts`.

The UI contract still requires execution on an Exact carrier; fixture unit tests and contract parsing are not UI proof.
No standalone `stories/` or `tools/stories` runner exists on mobile main as inspected at
`1b64ac80fcfa3bc28489a1a1ff151ef1a6fd92c2`. Use this named Exact contract as the practical executable story,
then record its flow with the existing Exact driver. Do not introduce a parallel runner just for this story.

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
