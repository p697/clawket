# Bridge 3.1.24

The owner authorized publication of the Bridge patch on 2026-12-03. It includes the Codex session speed changes from PR #335. The Bridge offers Ultrafast when the selected OpenAI model advertises the native tier and clears the tier when switching to an ineligible model. Existing clients can continue to use the Fast switch. The three-way picker and shorter composer labels require an updated mobile app.

The previous public release is `@p697/clawket@3.1.23`. Release evidence for 3.1.24 is kept in the external `clawket-release-evidence/bridge-3.1.24-20261203` directory.

## Verified publication

npm published `@p697/clawket@3.1.24` to `latest` at 2026-12-03T12:51:01.350Z. The package built from the same source tree as merged commit `5fa4efaf`. The public tarball matched the fixed candidate byte for byte. A fresh install from the public registry resolved 3.1.24, matched the candidate bundle, and ran the CLI help command.

The fixed tarball is 330,932 bytes with SHA-256 `dee243c21836ee8a7624bd844328750af1a8f02ee1be2c2653392e3c416b5d3e`. The [release PR's 11 checks](https://github.com/p697/clawket/actions/runs/47105780713), two 44-case v1 replays, package verification and publish dry run passed. Four OpenClaw and Hermes release-matrix cases passed across seven phases using the production Worker exports from the previous release, with all seven export digests verified.

The fresh-install audit resolved `cross-spawn@7.1.2` and `ws@8.23.1`. Its two moderate entries were the same owner-accepted `@stablelib/ed25519` webhook verification advisory and its `standardwebhooks` dependency entry from 3.1.23. The Bridge does not call webhook signature verification.
