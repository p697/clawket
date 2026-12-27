# Bridge 3.1.25

The [4.0 rollout](../4.0/unified-architecture.md#23-order-of-merging) requires the [shared conversation lock](../../packages/bridge-runtime/docs/rules/session-owners.md) to reach installed Bridges before the new engine is enabled. This patch keeps `CLAWKET_ENGINE=0`. Internal package versions, phone releases and Worker deployments are separate. Publishing the package leaves running Bridges alone until their owners update them.

## Since 3.1.24

- Claude Code and Codex share ownership records between Clawket processes. Older Claude Code Bridges can still read them. Windows retains the documented Codex limitation when the native program has no writer lock.
- Codex can continue more compacted conversations and queue text in an externally held conversation when supported. Claude Code starts fewer processes when browsing and keeps replies that precede background work. The first send can take longer on a cold start. See [Claude Code](claude-code.md) and HT-CLAUDE-START-1225.
- DeepSeek Harness can use a signed-in account when no API key is configured. Pi applies changes in thinking level to the next message.

## Release checks

Compare the CLI with the published 3.1.24 fixtures, run v1 replay and the OpenClaw and Hermes release matrix, inspect the package contents, and verify a clean installation and dependency report. Record the candidate digest and check it again against the public tarball after publication.
