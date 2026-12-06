# Reviewing a pull request

Pull requests here merge without a person by default. **Ion's review is the gate**: a pull request enters the merge
queue when Test passes and Ion has approved its current head, unless it is high risk. This file is how Ion reviews,
and what anyone reviewing should look for.

## How a pull request merges

1. Someone opens a pull request (Ion from `ion-lion/mobile`, the cc worker as `ericvicenti-agent[bot]`, or a
   maintainer). It is queued by default. A `hold` label, or a `/merge-cancel` comment, keeps it out; `/merge-when-green`
   puts it back.
2. **Test** runs on the pull request.
3. **Ion reviews** the head commit in a fresh session and posts one verdict comment (format below).
4. `merge-when-green` checks: not a draft, no conflicts, Test green, no person requesting changes, Ion approved this
   exact head, and the risk is not high. Then it adds the pull request to GitHub's **merge queue**, which runs Test again
   on the pull request combined with the latest `main`, and squash-merges it.
5. Clipper builds `main` and ships it to TestFlight.

The factory is autonomous (Eric, 2026-12-06): a change to a story flows to design, design flows to code, and code
merges and ships to TestFlight with no person in the loop. **Only high risk waits for a maintainer.** A pull request is
high risk when it touches a path in the list below, changes more than 20,000 lines, or Ion's review says so. It merges after a maintainer approves its current head on GitHub; Ion's
approval alone is not enough. A maintainer's approval also merges any other pull request, from anyone.

A new push to the pull request starts over: Ion must review the new head.

## High-risk paths (decided by `.github/scripts/merge-when-green.cjs`, not by the review)

| Paths | Why |
| --- | --- |
| `.github/**`, `REVIEW.md` | They change this gate |
| `tools/clipper-deploy.py`, `tools/install-clipper-ci.sh`, `tools/testflight*` | They sign and ship builds |
| `package.json`, `bun.lock` | New third-party code in an app that holds keys |
| `src/crypto/**` | Key derivation, signing and encryption |

Identity, vault and agent screens, `AGENTS.md`, `app.json` and the Exact pin merge on Ion's review like any other change.

## What the review checks

Read the diff, the pull request's description, and the code around each change. Then check out the head and run
`bun run test` and `bun exact.mjs test web` (the Contract tests; `test ios` on the simulator for UI changes). Report
every command you ran and its result.

1. **It does what it says.** The change matches its description and its linked story, task or issue. Nothing
   unrelated is in it.
2. **It works.** Tests pass. New behaviour has a test (`*.test.contract` for UI, `src/**/__tests__` for data). A bug
   fix has a test that failed before it.
3. **People can see it.** A change to what a person sees has before and after screenshots from the simulator in the
   description, light and dark when it styles both.
4. **Keys and privacy.** No key, phrase, token or credential is logged, stored in plain text, sent anywhere new, or
   shown. Web content never reaches the signer or the Seed API. Signing still names who signs.
5. **Exact addresses survive.** Versions, blocks, ranges and views are kept on open, retry, share and bookmark.
6. **No regressions.** Nothing that worked on `main` stops working. Look for removed tests, skipped tests and loosened
   assertions.
7. **Code quality.** It follows `DESIGN.md` and nearby patterns. No dead code, debug output or commented-out blocks.
   Contracts stay readable.

Rate the risk:

- **low**: copy, styling, a contained screen change, tests, documentation.
- **medium**: new behaviour, navigation, data loading, caching, storage formats that existing data still reads.
- **high**: only what could leak or lose a person's keys, lose their data with no way back, or stop builds from
  shipping. High stops the factory until a person looks, so use it for that and nothing else. A change you could not
  test is not high: request changes and say what is missing.

Approve only when every check above holds and you ran the tests on this head. Otherwise request changes and say
exactly what must change.

## The verdict comment

Ion posts exactly one comment per reviewed head, from `ion-lion`, starting with the marker line:

```
<!-- ion-review -->
**Ion review: approve**
Head: <full 40-character head commit>
Risk: low

<what you checked, the commands you ran and their results, and any findings>
```

`approve` or `changes`, and `low`, `medium` or `high`. `merge-when-green` reads only the newest such comment from
`ion-lion`, and only if its `Head` is the pull request's current head.
