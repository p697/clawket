# Pairing, invitations, Preview and official domains

Read this before changing the area it covers. Paths in backticks are relative to the repository root; links are relative to this file.

## Preview Service Environment Rule

1. Preview is a service environment, not a backend or transport kind. Preserve the chosen backend identity and `transportKind=relay`; the local-model extension uses dedicated resources that are offered in every app environment and never gated by Debug Mode (see `docs/3.0/15-local-model.md`).
2. Production and Preview must use isolated Registry, Relay, KV, Durable Object, pairing credentials, and local pairing files. A Preview deploy must never target Production bindings.
3. Official QR codes are environment-checked by mobile. Custom/self-hosted Registry URLs remain supported and must not be misclassified as an official environment.
4. The Bridge service may connect Production and Preview simultaneously, but failure in one environment must not stop the other runtime.
5. Preview is a pre-release OpenClaw surface. Hermes infrastructure and pairing remain isolated and are not implicitly enrolled into Preview.

## Secure Pairing Invitation Compatibility Rule

1. One-tap links and human pairing codes are additive wrappers around the existing single-use Relay claim payload. Keep the legacy QR output usable by old Apps.
2. Registry may store only encrypted invitation payloads. URL decryption keys stay in the fragment; pairing codes are high-entropy, rate-limited, and never stored or transmitted in plaintext.
3. Claim, access-code refresh, and expiry must invalidate the matching invitation. If invitation creation fails against an older Registry, Bridge pairing must continue with the legacy QR flow.
4. Pairing links and codes must converge on the existing backend-aware QR parser and claim path so connection behavior does not fork.
5. Codes and links live 20 minutes, never more than 30, and are used once.
6. Hermes creates its links with the same `POST /v1/pair/session`, sending `bridgeId`, `relaySecret` and `linkPayload` only. Its answer never advertises six-digit pairing: the code to show, and to put in the link's `#c=`, is the six-character access code, claimed through `/v1/hermes/pair/claim-code`.

## Why a code failed

A failed resolve, read or claim keeps its status, `code` and `message`, and may add `error.reason`: `not_found`, `expired`, `used`, or `other_backend` with `error.backend`. No `reason` means the Registry cannot tell; clients then say what they said before.

1. A Registry remembers for a day after a code ends that it was used or expired (a replaced code counts as expired). The record is one word or a time under the lookup it already stored, never the payload, and cannot be claimed.
2. `other_backend` comes from the optional `PAIR_CODE_INDEX`, the only store Registries share: a code's HMAC under `PAIR_CODE_INDEX_SECRET` → the backend's name, for the life of the code. Never add a computer, session or payload to it, never share it between Production and Preview, and never answer from it before the ordinary attempt limit. It also counts attempts per source itself, so asking every Registry does not multiply the guesses. Index the code the computer shows, which for an earlier Bridge is the longer one. Without it, or when it fails, pairing works and unknown codes carry no `reason`.
3. `PAIR_COUNTS` writes `created`, `claimed`, `replaced` or `failed`, the backend and the reason: fixed words, no identifier. Unclaimed codes are `created - claimed - replaced`; the query is in `docs/relay/CONFIGURATION.md`.

## The page behind a link

`apps/relay-registry/src/landing-page.ts` serves `/pair/:sessionId` for every backend: open Clawket, the code, the two stores, and after the end what to say to the assistant again. It is one response with inline CSS and script and loads nothing. The secret and code are read from the fragment on the phone and must never enter a request, log or storage. Clawket opens by its custom scheme; hosts listed in the App's associated domains open it directly. An Android 11 or older phone verifies those hosts together, so add one to the App only after it serves every fingerprint.

## Pair Command Product Rule

1. Treat `clawket pair` as the product-facing multi-backend pairing entrypoint, not as an OpenClaw-only legacy shortcut.
2. When `clawket pair` detects multiple installed pairable backends on the same machine, it should emit one pairing result per detected backend in a single run so the user can scan either QR code.
3. OpenClaw pairing emitted from `clawket pair` remains Relay-backed and must preserve its existing service-install behavior.
4. Hermes pairing emitted from `clawket pair` must prefer Hermes Relay, not Hermes Local, unless the user explicitly chooses `local`.
5. If Hermes Relay pairing succeeds from `clawket pair`, the CLI should also try to bring up the Hermes local bridge and Hermes relay runtime automatically so the scanned QR is usable immediately.
6. `clawket pair local` remains the explicit escape hatch for local-only QR flows, and when multiple local-capable backends are installed it should emit one local pairing result per detected backend.
7. Output ends with `Pairing code:`, `Pairing link:` and `Expires:`, then the QR image and only the notes that need attention; prompts in shipped Apps look for the line that starts with `Pairing code:`. `apps/bridge-cli/src/pairing-text.ts` words it for every backend.
8. `--for-chat` is for an assistant that runs the command for its user: stdout holds only a message to hand on unchanged (`--lang zh` or `en`, otherwise the system language), and everything else goes to stderr. A pairing without a link or code fails instead of printing a partial message.
9. Six-digit Relay pairing is an additive negotiated protocol. Preserve the encrypted 12-character code and compact QR internally for old clients, and never shorten the legacy code-derived encryption key in place.

## Dead registrations

1. A saved registration is replaced only after the Registry answers `404` with `GATEWAY_NOT_FOUND` or `BRIDGE_NOT_FOUND` twice, two seconds apart (`packages/bridge-core/src/confirm-gone.ts`). Every other failure keeps it and is reported, because a new registration disconnects every paired phone. `pair` then registers again by itself, for all backends.
2. A running Bridge whose Relay upgrade answers `404` at least five times over ten minutes logs one line that names the command to pair again, then retries after 10, 20, 40 and 60 minutes (`packages/bridge-runtime/src/relay-identity.ts`). It never deletes the pairing; one successful connection restores the normal pace.

## Official Connection Domain Rule

Official Registry/Relay URLs and saved-alias normalization use the pure `packages/bridge-core/src/official-relay.ts` map. New traffic uses `clawket.ai`; custom/self-hosted URLs remain supported. Keep old Workers routes during the compatibility stage and preserve backend/environment resource isolation. Domain retirement and distribution remain separate owner-authorized operations; see `docs/3.1/connection-domains.md`.
