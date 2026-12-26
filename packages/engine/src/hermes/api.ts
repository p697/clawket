import { isJson, type Json } from '../store/files';

/** A local endpoint is the only place an existing Hermes login may go. Redirects are never followed. */
export function localBase(value: string): string {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      || url.username || url.password || url.search || url.hash) throw new Error('Hermes must be local');
  return url.href.replace(/\/$/, '');
}

export class Status extends Error {
  constructor(readonly status: number, readonly code?: string) { super('Hermes request failed'); }
}

interface Options { body?: object; method?: string; nonce?: string; signal?: AbortSignal; ms?: number }
type ResponseBody = NonNullable<Response['body']>;

async function* chunks(body: ResponseBody): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      yield decoder.decode(value, { stream: true });
    }
    yield decoder.decode();
  } finally { await reader.cancel().catch(() => {}); }
}

export class HermesApi {
  private readonly base: string;
  constructor(base: string, private readonly key: string, private readonly request: typeof fetch = fetch) {
    this.base = localBase(base);
  }

  private call(path: string, { signal, method, body, nonce }: Options): Promise<Response> {
    return this.request(this.base + path, {
      method: method ?? (body ? 'POST' : 'GET'), redirect: 'error', signal,
      headers: {
        ...(this.key ? { Authorization: 'Bearer ' + this.key } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(nonce ? { 'Idempotency-Key': 'clawket-' + Buffer.from(nonce).toString('base64url') } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }

  async get(path: string, options: Options = {}): Promise<Json> {
    const timeout = AbortSignal.timeout(options.ms ?? 15_000);
    const response = await this.call(path, { ...options, signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout });
    let raw = '';
    if (response.body) for await (const chunk of chunks(response.body)) {
      raw += chunk;
      if (raw.length > 16 * 1024 * 1024) throw new Status(response.status);
    }
    let data: unknown;
    try { data = raw ? JSON.parse(raw) : {}; } catch { throw new Status(response.status); }
    if (!response.ok || !isJson(data)) {
      const code = isJson(data) ? (isJson(data.error) ? data.error.code : data.code) : undefined;
      throw new Status(response.status, typeof code === 'string' ? code : undefined);
    }
    return data;
  }

  async *events(run: string, signal: AbortSignal): AsyncGenerator<Json> {
    const response = await this.call(run + '/events', { signal });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Status(response.status);
    }
    let rest = '';
    for await (const chunk of chunks(response.body)) {
      rest += chunk;
      if (rest.length > 2 * 1024 * 1024) throw new Status(413);
      let end: RegExpExecArray | null;
      while ((end = /\r?\n\r?\n/.exec(rest))) {
        const lines = rest.slice(0, end.index).split(/\r?\n/);
        rest = rest.slice(end.index + end[0].length);
        const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
        if (!data || data === '[DONE]') continue;
        const decoded: unknown = JSON.parse(data);
        if (isJson(decoded)) yield { event: lines.find(line => line.startsWith('event:'))?.slice(6).trim(), ...decoded };
      }
    }
  }
}
