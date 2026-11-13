# OmniGuide

One app for free TV channels on phone and Android TV, with a hash-chained, recoverable log of everything that happens.

## How this repo runs itself

1. Gemini writes module specs (Drive › Claude 2 › GEMINI_INBOX → GEMINI_WORDING_ docs).
2. Claude writes code and opens a pull request.
3. GitHub Actions (`.github/workflows/build.yml`) runs the unit tests and builds the APK; the APK and its SHA-256 are attached to the run.
4. Muse audits (MUSE_INBOX → MUSE_REPLY_ docs in Builder Reports).
5. The owner taps **Merge**. A tag `v*` publishes a release the phone can download.

## Layout

| Path | What |
| --- | --- |
| `app/src/main/java/app/omniguide/ledger` | Ledger: canonical JSON, SHA-256 chain, encrypted Room storage |
| `app/src/main/java/app/omniguide/cast` | Casting for live channels and on-demand |
| `docs/specs` | Security.json, universal library schema |
| `tools/ledger_vectors.py` | Reference hash rules; any agent can seal/verify entries with it |

Plan and spec: https://claude.ai/artifact/KTECiWoBFKnpZTdi5SEnHN
