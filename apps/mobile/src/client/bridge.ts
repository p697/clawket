import { mayCross, parseUp, type Echo, type FromHost, type HostState, type Up } from '@clawket/inbox';

/** A file page has an opaque origin in Android WebView. Require a known main-frame load as well. */
export function fromPage(expected: string, loaded: string | null, sender: string, android: boolean): boolean {
  return loaded === expected && (sender === expected || (android && sender === 'null'));
}

function literal(json: string): string {
  return JSON.stringify(json).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

const size = 80 * 1024;
const capacity = 128 * size;

/** Transport chunks are JSON strings, never executable pieces of the page. */
export function inject(injectScript: (js: string) => void, json: string, id: string): void {
  if (mayCross(json)) {
    injectScript(`window.__clawket(${literal(json)});true;`);
    return;
  }
  if (json.length > capacity) return;
  const count = Math.ceil(json.length / size);
  for (let i = 0; i < count; i++) {
    const part = json.slice(i * size, (i + 1) * size);
    injectScript(`window.__clawketPart(${literal(id)},${i},${count},${literal(part)});true;`);
  }
}

/** One bridge per web process. A late answer or load event can never reach its replacement. */
export class PhoneBridge {
  private loaded: string | null = null;
  private sequence = 0;
  private stopped = false;
  private ready = false;

  constructor(
    private readonly uri: string,
    private readonly android: boolean,
    private readonly run: string,
    private readonly write: (js: string) => void,
  ) {}

  load(url: string): boolean {
    if (this.stopped) return false;
    if (this.uri !== url) {
      this.stop();
      return false;
    }
    this.loaded = url;
    return true;
  }

  stop(): void {
    this.stopped = true;
    this.loaded = null;
  }

  send = (m: FromHost): void => {
    if (this.stopped || !this.ready) return;
    const json = JSON.stringify({ ...m, v: 1, run: this.run });
    if (json.length > capacity && m.t === 'answer' && m.ok) {
      this.send({ t: 'answer', ask: m.ask, ok: false, code: 'failed' });
      return;
    }
    inject(this.write, json, this.run + ':' + ++this.sequence);
  };

  receive(url: string, data: string, boot: () => (HostState & { pending?: Echo[] }) | undefined, onMessage: (m: Up) => void): void {
    if (this.stopped || !fromPage(this.uri, this.loaded, url, this.android)) return;
    const message = parseUp(data, this.run);
    if (!message) return;
    if ('unsupported' in message) {
      this.send({ t: 'answer', ask: message.unsupported, ok: false, code: 'unsupported' });
    } else if (message.t === 'hello') {
      const state = boot();
      if (!state) return; // The page repeats hello until native boot is ready.
      this.ready = true;
      const { pending, ...initial } = state;
      const outboxId = pending && String(++this.sequence);
      if (pending && outboxId) this.send({ t: 'boot/outbox', id: outboxId, outbox: pending });
      this.send({ ...initial, t: 'boot', run: this.run, outboxId });
    } else if (this.ready) onMessage(message);
  }
}
