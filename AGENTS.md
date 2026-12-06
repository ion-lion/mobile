<!-- exact:begin (exact new writes this block; bun exact.mjs update rewrites it) -->

# mobile: an Exact app

`app.contract` is the view, `app.ts` its data module, `app.test.contract` its tests, `app.json` the manifest: set its
`app.name` and `app.id` before the first build. The app uses the exact2 checkout at `../exact` by path
(`EXACT2` overrides it).

This file is already in your instructions. Start from the nearest pattern: `bun exact.mjs pattern` lists them and
`pattern <name>` writes one, tested. ../exact/docs/start-here-site.md (a site) or
../exact/docs/start-here.md is the only required reading. `bun exact.mjs contract vocab <name>` answers a name
(none: the card); `bun exact.mjs docs <heading words>` a guide's section. Run `bun exact.mjs verify` when the features
work, and `verify ios|android` at the end for a phone app. When an iPhone app is ready for the person to try, run
`bun exact.mjs share` and give them the link it prints; run it again after each change they should see.
`bun exact.mjs help` lists the verbs, and your own in app.json `"commands"`. `bun exact.mjs update` refreshes files. A
native verb (`ios`, `mac`, `linux`, `android`, `windows`) names its platform in app.json the first time it runs and
builds it in a generated workspace; `update --without <platform>` stops it.
`bun ../exact/scripts/exact.mjs setup --check` names what a native build lacks. Shared data:
`exact new <path> --snapback`, or `bun exact.mjs snapback` here. Install `snapback4@0.4.33` above;
../exact/snapback4/README.md has setup and server commands.

Generated, so don't edit: `exact.mjs` and this block.

## Feedback (required)

When a doc was wrong or missing, a workaround was needed, something took several tries or a command confused you, record
it: `bun exact.mjs feedback note "<what happened>"`. It attaches exact2's commit and the last exit code, never output or
code. `bun exact.mjs feedback status` says whether notes are sent and whether to keep a diary; under `never`, skip all
of this.

<!-- exact:end -->

## This repository

Seed Mobile, the iOS app of [Seed Hypermedia](https://github.com/seed-hypermedia/seed). The Seed repository holds the
protocol, daemon, vault, desktop and web apps and the documentation (`hypermedia/software/mobile.md` describes this app;
update it there when behaviour changes).

- Exact names the app and its native crates after the checkout's directory, which must be named `mobile` (as
  `exact.mjs` says). Put a worktree at `<somewhere>/<task>/mobile`, never `<somewhere>/<task>`.
- Bun 1.4.2 (`packageManager`); `./dev <args>` runs it through mise. Exact lives at `../exact`, pinned by `exact.rev`.
- Before a pull request: `bun run test`, and `bun exact.mjs test web` for the Contract tests (iOS: `test ios`). A
  pull request that changes what a person sees embeds before and after screenshots from the running app under
  `## How it looks`.
- Commit messages explain why the change was made.
- `main` deploys to TestFlight from Clipper (README, Internal TestFlight).
- Merging: read `REVIEW.md`. Pull requests merge without a person by default: Ion reviews the head and posts a
  verdict comment, and `merge-when-green` puts approved, green, not-high-risk pull requests in GitHub's merge queue.
  Only the few high-risk paths listed there wait for a maintainer; everything else ships on its own. Add the `hold` label to keep a pull request out.
