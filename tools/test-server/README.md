# Contact naming fixture (US-PEOPLE-03)

`contact-name.test.contract` uses the existing reader's synthetic Hypermedia profile at `http://localhost:4794`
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

## Direct contact revisions (READ-14)

`read14-contact-fixtures.json` transcribes the selected version (GetResourceResponse field 4) and contact
(field 3) from Seed [#1610’s pinned `old.pb` and `latest.pb` captures][read14]. The signed inputs’ `fixture.json`
independently checks their contact identity, selected CIDs, names, UTC timestamps and flags. `read14-contact.ts`
adds only the gateway’s request envelope; the app consumes the normal `/api/Resource` JSON. The control endpoints
queue one-shot invalid responses and assert the order of the Resource selectors; no production gateway is needed.
The original old-gateway refusal is separate and still served by `contacts-fixture.ts`.

```sh
./dev exact.mjs test web direct-contact.test.contract
./dev tools/test-direct-contact-share.ts  # real Chromium Share payloads and PNGs in .exact/read14-contact/
./dev exact.mjs test ios --sim "$EXACT_SIM" direct-contact.test.contract
```

Set `CHROME` to the Chromium executable if Playwright’s default is not installed. For a web build made with
`tools/test-ports.mjs`, pass its chosen base as `PORT` to the Share driver. `READ14_EVIDENCE` overrides the
PNG destination. The Share driver’s last boundary is `navigator.share`; it does not test the system share sheet.

[read14]: https://github.com/ion-lion/seed/tree/4447f8f4363213fc48eadcb572064bf4d360852c/evidence/read14-contact/wire

## Profile list Share (PEOPLE-02)

```sh
./dev tools/test-ports.mjs web profile-lists.test.contract
./dev tools/test-profile-list-share.ts
```

The Chromium check uses an ephemeral fixture port and two distinct origins (`127.0.0.1` and `localhost`). It
opens a document at the supplied gateway, follows its profile link, switches from Followers to Following and
clicks Share. It compares the complete `navigator.share` payload; it does not drive the OS share sheet. Set
`CHROME` only if Playwright’s default Chromium executable is unavailable.
