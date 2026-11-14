# Rules for any AI building in this repository (OmniGuide)

OmniGuide is an Android app (Kotlin, Jetpack Compose, phone + Android TV). The Claude builder from `someonee12345678-hue/apccs` builds it batch by batch from `plan/QUEUE.md` in apccs. The owner set it up on 2026-11-13 to run with no taps: the auto-merge gate in this repository merges a pull request once its checks pass.

## Hard rules

1. **Never edit, rename or delete** anything in `.github/`, or `AGENTS.md`. The auto-merge gate never merges a pull request that touches them; those wait for the owner.
2. **Never push to `main`.** One branch and one pull request per batch, labelled `apccs-batch`.
3. **Build only what the batch wording in apccs `plan/QUEUE.md` says.** If it's unclear, say so in the pull request instead of guessing.
4. **Tests only grow.** Every batch adds JVM unit tests under `app/src/test/` that check real behaviour: one normal-use test and one bad-input test per instruction. Never remove or weaken a test.
5. **The log rules in `docs/specs/Security.json` are fixed.** Hashes must keep matching `tools/ledger_vectors.py`.
6. **No secrets or personal details**: no keys, tokens, keystores, real names, emails or phone numbers. Made-up data only in tests.
7. **No DRM or sign-in bypass, no ad stripping.** Canadian channels play directly. US-only channels may play through the owner's own US proxy (`proxy/`, batches OG-15 and OG-16; owner's decision 2026-11-13 17:45), only when he turns on "Enable US Content Access". The proxy is locked with a key, only fetches from the services' own hosts, and is never open to the public.
8. **No new dependency** unless the batch wording names it.

## The shared web app (`webapp/`)

Owner's spec v2 (2026-11-13): the app's screens are one shared web app that runs on LG webOS (packaged as an .ipk), in any browser, and inside the Android app.

- Plain JavaScript ES modules, no framework, **no npm dependencies** (package.json stays without `dependencies`). It must run on webOS 22 (Chromium 87): ES2020 is fine; nothing newer.
- Logic goes in pure modules under `webapp/src/` that take their inputs as arguments (fetch, clock, storage are passed in), so `node --test` can test them without a browser. DOM code stays thin.
- Tests: `webapp/test/<module>.test.js` using `node:test` and `node:assert/strict`. Run `cd webapp && node --test` before opening the pull request; it must pass.
- Remote control: arrow keys 37–40, OK 13, Back 461 (LG) and 8/27 (browsers), Play 415, Pause 19. Everything must work with arrow keys alone, and with a mouse or touch.

## Tests

The builder's cloud session can't download Android build tools, so the GitHub check **Build and test** is the test run: it runs `gradle :app:testDebugUnitTest` and `gradle :app:assembleDebug`. Before opening the pull request, run `python3 -I tools/ledger_vectors.py` if the batch touches the ledger. Put the check result in the pull request description once it finishes.

## After merge

Every green build on `main` updates the release **latest** with the APK and its SHA-256, so the owner can install it from the phone.
