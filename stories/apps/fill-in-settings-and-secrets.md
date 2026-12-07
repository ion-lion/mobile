# US-APPS-10 — Fill in settings and secrets

The iOS walkthrough is authored, **not simulator-validated**. The lane exercises the production form against the signed loopback fixture via `./dev exact.mjs test web settings.test.contract`. It does not run or record the `.story.mjs`; this base checkout does not yet include the shared story runner.

## Actor and setup

A person who owns the fixture app/agent configures public settings and private provider credentials without confusing the two destinations. Only the public BIP39 zero-entropy test vector is imported, under **Settings fixture owner**. It is deliberately compromised test material, never a real identity. The only entered secret is `dummy-not-a-credential`; the public region is `north`.

Use a fresh story installation and the combined `tools/test-server/index.ts` with `settings-fixture.ts`, on loopback ports 4790/3068. Before opening either reader fixture, explicitly choose **Me → Server → http://localhost:4790 → Connect**, confirm `localhost:4790`, then import the vector. Opening a gateway link does **not** change the trusted document server: this setup is required by signed-control hardening. Do not substitute the default server or a real app, agent, identity, provider key or runtime.

The story blocks HTTPS fetches via the Exact session, resets the two local fixtures, and opens the loopback gateway address through the normal reader route (`/d/<encoded address>`), then **Settings**. It uses no helper import from the unlanded story branch. Fixture control requests originate in the runner process on the same host; they are loopback-only, refuse redirects, and contain only reset flags or expected counters, never credentials.

## Walkthrough and automated assertions

1. **Choose the trusted local server and dummy identity.** Confirm the selected server and imported identity name before opening a document.
2. **Open Forecast settings app → Settings.** See **App settings**, required `region` under **Public config** and `apiKey` under **Private config**. Both save buttons begin disabled.
3. **Fill both sections; save only public config.** Enter `north` and the dummy private value. Check secure masking. Public success removes the public missing warning while the private draft stays masked and editable. Fixture audit: one signed publish, zero private attempts/writes, zero unexpected runtime actions.
4. **Save private config into a deliberate refusal.** The fixture rejects the first signed private update with HTTP 409. The entry stays masked; the missing warning remains, the error explains uncertainty/checking, and **Retry private save** is enabled. Audit: one publish, one private attempt, zero private writes.
5. **Retry without retyping.** See **Private config updated**, then **Set on the server**. The input clears, the missing warning disappears, and its save button disables. Audit: still one publish, two private attempts, one private write, zero unexpected actions (including `RunApp`).
6. **Done, reopen Settings.** `north` persists; only private key-presence status returns, not a value. Private input is empty and audit counts remain unchanged.
7. **Open Forecast settings agent.** Its embedded Forecast tool supplies `region` under **Tool settings** and `apiKey` under **Tool secrets**. Fill both, press **Done**, choose **Keep editing**, and confirm enabled save controls and retained masking.
8. **Discard, reopen.** Press **Done → Discard edits**. Reopening shows both missing fields, empty controls and disabled save buttons. The agent audit remains zero publishes, private attempts, private writes and unexpected actions.

The fixture verifies real signed Change/Ref blobs, exact public leaf patch `publicConfig.region = north`, version ancestry, and the vector signer. Runtime reads/updates use signed protocol-4 `AgentsAction` messages. `UpdateAppPrivateConfig` patches top-level keys without returning values; the fixture retains only key presence and counters. It rejects `RunApp` rather than accepting a restart fallback. The unrelated public `untouched` setting is preserved by the fixture's accepted leaf-only operation.

## Future validation — parent owns Clipper

**Do not run these now.** Reserve Clipper and use the shared runner once integrated. The focused iOS Contract test does not require the story runner. Use a checkout named `mobile`, pinned Exact (`EXACT2` if not `../exact`), the dummy fixture, and an exclusively reserved simulator. Never reuse a personal simulator installation. No preview is required.

```sh
# Future parent validation, in the integrated mobile checkout:
./dev test
./dev exact.mjs test web
# On the parent's reserved Clipper simulator, after setting its actual UDID:
export EXACT_SIM='<reserved-simulator-udid>'
./dev exact.mjs test ios settings.test.contract
./dev tools/stories/run.mjs --sim "$EXACT_SIM" \
  --only fill-in-settings-and-secrets \
  --out target/stories/settings-and-secrets
```

The inspected runner filters **file paths**, not story IDs; the slug above selects this script. Its default run builds the native app and starts/stops the combined fixture. Do not start a competing fixture on 4790/3068. Only use `--no-build` on a subsequent run when the exact native build is already confirmed. Inspect the resulting `results.json`, MP4 and JPEG, recording exact app/Exact commits and device/OS. Do not invoke the publisher as part of this local verification.

### Required native inspection (not covered by the script)

- **VoiceOver:** inspect public/private section headings, field name, required state, description and agent tool provenance; secure text-field semantics must not speak the dummy value. Traverse both save buttons, error/status announcements, Done, Keep editing and Discard. Check focus after refusal, reopening and modal dismissal. Do not dump an unredacted accessibility tree from a real account.
- **Dynamic Type:** repeat at the largest accessibility text size on the reserved device. Scroll to every field/action with the keyboard open; ensure labels, provenance, errors and destructive confirmation remain readable and reachable without clipping or overlap. Reset device text size afterwards.
- **Background snapshot:** with the dummy private entry focused and unsaved, background the app, inspect the app-switcher snapshot, then foreground. Repeat during a private save/refusal and after success. Inspect masking/redaction and verify whether drafts are cleared by lifecycle handling; never claim secure snapshot behavior from a Contract tree. Capture only dummy data.
- **Media review:** inspect all frames, captions, poster and diagnostic output before sharing. The recovery phrase shown here is the public test vector, and any visible entry must be the dummy string. No real key, token, account session, clipboard content or provider credential may enter media.

## Security scope and limitations

This demonstrates the actual UI against a bounded local signed fixture, not a production runtime or P2P durability test. HTTP is permitted solely for loopback; it demonstrates neither production TLS nor authorization for real collaborators. The known vector grants no useful real security. The permissive fixture control endpoint is a test-only reset/audit mechanism, not an authenticated production endpoint.

The script checks masking and clearing through Exact's text interface, not memory erasure, OS keyboard caches, clipboard, background snapshots or VoiceOver privacy. Refusal is a one-shot 409 followed by success; it does not simulate an older server, every transport failure, concurrency race or app restart. Reopen means closing/reopening Settings in the same app session, not cold-launch persistence. Agent coverage here is declaration rendering and discard, not a second signed agent save. The HTTPS fault is defense in depth, not a general network firewall; all authored mutation targets are fixed loopback URLs and the owned fixture account is reserved without upstream fallback.

## Local checks available without the runner

```sh
./dev -e 'const p="stories/apps/fill-in-settings-and-secrets.story.mjs"; new Bun.Transpiler({loader:"js"}).transformSync(await Bun.file(p).text()); const s=(await import("./"+p)).default; if(s.id!=="US-APPS-10" || typeof s.run!=="function") throw Error("Invalid story export"); console.log("syntax/import OK; run not invoked")'
```

This checks syntax and the export only. It cannot establish target visibility, timing, simulator behavior, accessibility or a passing story result.

The live private update needs the signed `UpdateAppPrivateConfig` action in [Seed PR #1575](https://github.com/seed-hypermedia/seed/pull/1575). An older runtime may report the running host and key names but reject the update. The mobile client must not fall back to `RunApp`. The form edits owner-held live app and agent documents only; standalone tool editing, delegated signing, and Add existing tool handoff are not part of this implementation.
