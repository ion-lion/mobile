# US-APPS-09 — Run or stop an app

The Contract and iOS walkthrough are authored, not runtime- or simulator-validated. This checkout has no shared story runner; the `.story.mjs` has no runner imports. The Contract can run independently once the parent integration is ready.

## Prerequisites

- In a checkout named `mobile`, use the revision of Exact in `exact.rev` (`EXACT2` if it is not at `../exact`). Use fresh app storage and the combined local test server on `http://localhost:4790` with the parent's Hosting UI and signed fixture wired in. The server must advertise the eligible loopback destination and preselect it for the linear Contract and walkthrough.
- Connect **Me → Server → `http://localhost:4790`** before importing the public zero-entropy BIP39 test vector from #29. A pasted gateway URL alone does not change the trusted server. The signed fixture is **Hosting fixture app**, at `/hosting-fixture` under the same fixture owner (`z6MkqqiSjqcT9NasDUXiymyB8kpgz6h3CNQaghGAoXsaYJ2f`). Its required `region` starts unset; `apiKey` and `token` are both required private keys.
- The loopback-only control endpoint is `POST /hosting-fixture/control`. Send `{ "reset": true }` or `{ "expect": { ... } }`; HTTP 200 means the requested fields match, and a mismatch must fail. Its snapshot fields are `running`, `privateConfigKeys` (sorted key names only), `runs` (starts), `updates` (writes on existing runs), `stops`, `checks`, and `publishes`. Reset must zero all counters, clear both keys, restore the original publication, and leave the app stopped. `checks` is asserted at reset only: discovery and refresh can also check the host. The scenario explicitly presses **Check** before **Run App**.
- The vector and all private inputs are disposable test data. Do not use a real account, server, API key or token. The tests configure an HTTPS fetch fault and use only fixed loopback control URLs. Control requests never contain private values. Keep dummy inputs masked on screen; inspect any future recording before sharing it.

## Walkthrough

1. Open **Hosting fixture app → Settings** from the reader. Confirm the app is stopped and **Run App** is disabled while `region` is missing. Publish `north`. The fixture records one publish and no runtime mutations.
2. Open **Run App**, choose the advertised server if needed, and press **Check**. Enter `apiKey` alone and confirm **Run App** remains disabled; enter `token` too. Both inputs must render only masking glyphs. Confirm **Run App**. The app is running on `localhost:4790`; the fixture records one run and both private key names.
3. Open **Private config**. Neither existing value is returned. Change only `apiKey`, leaving `token` blank, and save. The fixture still reports both key names, one run, no stops and one publish: this is a partial update, a signed `RunApp` merge, not a fresh start or public publish. The key-presence snapshot alone does not prove the replacement value was applied; the update counter separately confirms the signed write.
4. Open **Stop**. Before confirmation the app is still running. Confirm **Stop** and wait for **App not yet running**. The fixture records one stop and no stored private keys; public `north` remains. No `hosting-error` is expected on the happy path.

## Validation after integration

The parent can run `./dev exact.mjs test web hosting.test.contract` once the UI and fixture are available. Run the iOS walkthrough only after the shared runner is integrated and a simulator is reserved. Syntax checks do not validate selectors, fixture wiring, timing, native masking or app-switcher privacy.
