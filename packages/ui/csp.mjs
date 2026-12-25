// What each target's page may load. The contract is "Web page and Agent-written content" in
// docs/4.0/unified-architecture.md.

/** Directives a `<meta>` cannot carry are in the headers of desktop and web only. */
const HOSTED = (own, connect, media) => [
  "default-src 'none'",
  `script-src ${own}`,
  `style-src ${own} 'unsafe-inline'`,
  `img-src ${own} data: blob:`,
  `media-src ${media}`,
  `font-src ${own}`,
  `connect-src ${connect}`,
  `manifest-src ${own}`,
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "require-trusted-types-for 'script'",
];

/** `relay` is the host of the link Worker the web page talks to. */
export function policyOf(target, relay) {
  if (target === 'phone') {
    return [
      "default-src 'none'", 'script-src file:', "style-src file: 'unsafe-inline'", 'img-src file: data: blob:',
      'media-src blob: data:', 'connect-src ws: wss:', "frame-src 'none'", "object-src 'none'", "base-uri 'none'",
      "form-action 'none'",
    ].join('; ');
  }
  if (target === 'desktop') return HOSTED('clawket-app:', 'ws: wss:', 'clawket-app: blob:').join('; ');
  if (target !== 'web') throw new Error(`Unknown target ${target}`);
  if (!/^[a-z0-9.-]+(?::\d+)?$/.test(relay ?? '')) throw new Error('The web page needs the host of its relay');
  return HOSTED("'self'", `wss://${relay}`, 'blob:').join('; ');
}
