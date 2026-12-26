/** A local gateway can belong to a different installation on a different port.
 * Only bare loopback origins are eligible. Never persist or relay a raw URL. */
export function gatewayOrigin(agent: string, address: string | undefined): string | undefined {
  if (!address) return;
  try {
    const url = new URL(address);
    const protocols = agent === 'openclaw' ? ['ws:', 'wss:'] : agent === 'hermes' ? ['http:', 'https:'] : [];
    if (protocols.includes(url.protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash) return url.origin;
  } catch { /* Keep the saved connection. */ }
}
