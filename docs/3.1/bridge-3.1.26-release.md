# Bridge 3.1.26

This patch brings the computer side of the [new pairing service](../rules/pairing.md) to installed Bridges. It keeps `CLAWKET_ENGINE=0`, so the 4.0 link and its notifications stay unavailable until the [4.0 release](../4.0/unified-architecture.md#21-switches-and-what-3x-keeps) turns the engine on in a later Bridge. Internal package versions and phone releases are separate. Publishing the package leaves running Bridges alone until their owners update them.

## Since 3.1.25

- Codex, Claude Code, Pi, DeepSeek Harness and Hermes come back after a reboot once they are paired. An explicit `stop` or `reset` keeps them off. See [Automatic start](../rules/cli.md#automatic-start).
- `pair` registers again by itself when the Registry no longer knows a saved pairing. A running Bridge with such a pairing says so once and retries slowly. See [Dead registrations](../rules/pairing.md#dead-registrations).
- Hermes gets a one-time link beside its code. Every Agent prints the same short code, link and expiry, and `--for-chat` prints a message an assistant can hand on.
- Hermes keeps the user's own gateway key and does not replace a gateway that is in use.
- Codex and Hermes read long histories with fewer scans.
- The lowest accepted `ws` is 8.23.4, which fixes [GHSA-8862-65x6-997w](https://github.com/advisories/GHSA-8862-65x6-997w) and [GHSA-25qv-j4h4-x525](https://github.com/advisories/GHSA-25qv-j4h4-x525).

## Release checks

Compare the CLI with its recorded fixtures, run v1 replay and the OpenClaw and Hermes release matrix on the current production Workers, inspect the package contents, audit a clean installation, and check an update from the published 3.1.25 on an isolated home. Record the candidate digest and check it again against the public tarball after publication. After publication, set `PAIRING_CLI_VERSION` in the phone app to this version.

## Verified candidate

The fixed tarball is 1,034,659 bytes with SHA-256 `4089e08dd8378284f036cfd7868bc92c87312da514b4f24b9fee29dec4fbf3bc`. It is larger than 3.1.25 because it now holds `dist/engine.js`, which 3.x commands never load.

- Both 52-case v1 replays, package verification and the publish dry run passed.
- Four OpenClaw and Hermes release-matrix cases passed across seven phases on the current production Workers.
- A clean installation resolved `ws@8.23.4` and its audit found no vulnerabilities. The repository audit still reports advisories in `node-forge`, `parse5`, `domutils` and `js-yaml`, which only the desktop app, the phone app and test tools use.
- An update from the published 3.1.25 with a local Pi pairing replaced the running Bridge, kept the pairing unchanged and left no process after `stop`.

## Publication

npm published `@p697/clawket@3.1.26` to `latest` on 2027-01-01. The public tarball matched the candidate byte for byte, and a fresh install from the registry ran the CLI with no audit findings. The published 3.1.25 updated itself to it with `clawket update` on an isolated home and kept its pairing. The registry listed the version several minutes before it served the tarball, so an install with `@latest` failed in between. The phone app still pins 3.1.25 in `PAIRING_CLI_VERSION`.
