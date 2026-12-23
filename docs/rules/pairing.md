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

## Pair Command Product Rule

1. Treat `clawket pair` as the product-facing multi-backend pairing entrypoint, not as an OpenClaw-only legacy shortcut.
2. When `clawket pair` detects multiple installed pairable backends on the same machine, it should emit one pairing result per detected backend in a single run so the user can scan either QR code.
3. OpenClaw pairing emitted from `clawket pair` remains Relay-backed and must preserve its existing service-install behavior.
4. Hermes pairing emitted from `clawket pair` must prefer Hermes Relay, not Hermes Local, unless the user explicitly chooses `local`.
5. If Hermes Relay pairing succeeds from `clawket pair`, the CLI should also try to bring up the Hermes local bridge and Hermes relay runtime automatically so the scanned QR is usable immediately.
6. `clawket pair local` remains the explicit escape hatch for local-only QR flows, and when multiple local-capable backends are installed it should emit one local pairing result per detected backend.
7. Six-digit Relay pairing is an additive negotiated protocol. Preserve the encrypted 12-character code and compact QR internally for old clients, and never shorten the legacy code-derived encryption key in place.

## Official Connection Domain Rule

Official Registry/Relay URLs and saved-alias normalization use the pure `packages/bridge-core/src/official-relay.ts` map. New traffic uses `clawket.ai`; custom/self-hosted URLs remain supported. Keep old Workers routes during the compatibility stage and preserve backend/environment resource isolation. Domain retirement and distribution remain separate owner-authorized operations; see `docs/3.1/connection-domains.md`.
