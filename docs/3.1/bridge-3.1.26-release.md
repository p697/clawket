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
