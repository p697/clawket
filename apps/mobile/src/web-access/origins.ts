// Both addresses belong to one deployment and one set of encrypted rooms.
// Device clients need a WebSocket API, not an interactive browser page.
// Never read either origin from a pairing code or an incoming packet.
export const webOrigin = 'https://web.clawket.ai';
export const deviceOrigin = 'https://clawket-browser.clawket.workers.dev';
