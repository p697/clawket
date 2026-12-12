# Desktop and browser

- Use the same React renderer and main-process application API. Keep Electron sandboxed with context isolation, no Node integration, no exposed generic RPC and no renderer access to local credentials. All assets are local. Never fetch URLs from chat content.
- The public page starts untrusted. The desktop session injects owner authorization for its own exact loopback API only. Keep temporary access in memory, bounded by exact connection and conversation. Check both before and after asynchronous reads. Sending never grants approval, file-system, device, credential or re-sharing rights.
- Nearby access must require an explicit action, a private interface, an ephemeral pinned certificate and a single-use invitation. Never expose the owner API over the network. Revoke on quit, expiry or explicit removal. A network timeout is an unknown send outcome.
- The host entry is built from the Bridge CLI's desktop adapter. Preserve existing locks, separate backend identities and all existing mobile QR flows. Bundle the server separately from the UI. The official Claude Agent SDK remains external at runtime.
- Verify affected tests in isolation per root policy. Use a separate HOME and profile for process and browser tests. Real user sessions, codes and local logs do not belong in screenshots or fixtures. See docs/4.0/desktop-web.md.
