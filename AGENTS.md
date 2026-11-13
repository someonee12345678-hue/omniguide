# Rules for any AI building in this repository (OmniGuide)

OmniGuide is an Android app (Kotlin, Jetpack Compose, phone + Android TV). The Claude builder from `someonee12345678-hue/apccs` builds it batch by batch from `plan/QUEUE.md` in apccs. The owner set it up on 2026-11-13 to run with no taps: the auto-merge gate in this repository merges a pull request once its checks pass.

## Hard rules

1. **Never edit, rename or delete** anything in `.github/`, or `AGENTS.md`. The auto-merge gate never merges a pull request that touches them; those wait for the owner.
2. **Never push to `main`.** One branch and one pull request per batch, labelled `apccs-batch`.
3. **Build only what the batch wording in apccs `plan/QUEUE.md` says.** If it's unclear, say so in the pull request instead of guessing.
4. **Tests only grow.** Every batch adds JVM unit tests under `app/src/test/` that check real behaviour: one normal-use test and one bad-input test per instruction. Never remove or weaken a test.
5. **The log rules in `docs/specs/Security.json` are fixed.** Hashes must keep matching `tools/ledger_vectors.py`.
6. **No secrets or personal details**: no keys, tokens, keystores, real names, emails or phone numbers. Made-up data only in tests.
7. **No region-lock workarounds, no proxies, no DRM or sign-in bypass.** Only channels and titles a service offers in Canada through feeds it publishes.
8. **No new dependency** unless the batch wording names it.

## Tests

The builder's cloud session can't download Android build tools, so the GitHub check **Build and test** is the test run: it runs `gradle :app:testDebugUnitTest` and `gradle :app:assembleDebug`. Before opening the pull request, run `python3 -I tools/ledger_vectors.py` if the batch touches the ledger. Put the check result in the pull request description once it finishes.

## After merge

Every green build on `main` updates the release **latest** with the APK and its SHA-256, so the owner can install it from the phone.
