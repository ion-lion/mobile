# Seed Mobile

Seed Mobile (Seed Exact) is the native iOS client for [Seed Hypermedia](https://hyper.media), built with Expo's Exact
framework. It is a browser for the Hypermedia network with your identity built in: a toolbar with who you are and where
you are, tabs, bookmarks for any Seed or web address, and tabs for activity, agents and identities. The bundle ID is
`media.hyper.seed`.

The protocol, daemon, desktop and web apps, vault and documentation live in
[seed-hypermedia/seed](https://github.com/seed-hypermedia/seed). This app moved out of that repository's
`frontend/apps/mobile-exact` on 2026-12-06 with its history.

## Development

Use Bun 1.4.2 and clone [Expo Exact](https://github.com/expo/exact) beside this repository (`../exact`). `./dev install`
does that at the pinned revision and installs everything. Keep the checkout in a directory named `mobile` (a worktree
too: `git worktree add ../wt/<task>/mobile`, with `EXACT2` pointing at Exact): Exact names the app's native crates after its directory; `./dev <args>` runs Bun with the app's own version. Or by
hand, from the repository root:

```sh
export EXACT2="$(cd ../exact && pwd)"
git -C "$EXACT2" checkout --detach "$(cat exact.rev)"
(cd "$EXACT2" && bun install --frozen-lockfile)
bun install --frozen-lockfile
bun run test
bun exact.mjs ios --sim 'iPhone 18 Pro' --run
```

Xcode and an installed iOS runtime are required for native builds. Set `EXACT_SIM` to a simulator UUID for repeatable
test runs. `bun exact.mjs test ios` runs the Contract tests on that simulator. Set `EXACT2` explicitly for a different
checkout layout.

## Internal TestFlight

GitHub Actions (`.github/workflows/test.yml`) runs the Bun tests and the remote vault compatibility check against
Seed's `main` vault for every pull request and every push to `main`, and daily so a vault change in the Seed repository
is caught. Clipper polls for successful `push` runs from this repository's `main`. It
builds passing pushes in order, including pushes that arrived while Clipper was offline. Each commit must be on remote
main and have the production bundle ID. A push that leaves the app as it was in the last build on TestFlight is
not built and gets no **TestFlight / Clipper** status.

Using Clipper with the Mintter Technologies S.L. App Store Connect key in
`~/.config/secrets/appstoreconnect-mintter-seed/key.json`, set `BUN` to the pinned Bun executable and run
`tools/install-clipper-ci.sh`. The installer creates private working checkouts and a login LaunchAgent. Run it again
after changing the worker or its installation settings. The Apple signing identity and App Store Connect API key stay on
the Mac. Xcode signs with the Mintter Apple Distribution identity in the dedicated Seed keychain and the
`Seed Clipper App Store` provisioning profile. Renew the certificate and profile together before expiry.

The commit status **TestFlight / Clipper** turns green after App Store Connect reports internal beta testing. For a
failed delivery, inspect `~/Library/Logs/SeedExact/delivery.err` and the build logs in the worker checkout's
`target/testflight/<build>`. Re-run the latest failed Test run to request another attempt before a
later push is delivered. PRs can exercise the simulator and the Bun suite independently. The signing job starts after
merge.
