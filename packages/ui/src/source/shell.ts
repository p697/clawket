import {
  Refused, unknownOutcome, type Bytes, type Command, type HostState, type Params, type Result,
  type Source, type SourceEvent, type UiHost,
} from '@clawket/inbox';
import { NoAnswer } from '../host/no-answer';

type Description = HostState['sources'][number];

/** The shell carries the local computer on desktop and saved connections on a phone. */
export class ShellSource implements Source {
  readonly id: string;
  readonly kind: Description['kind'];
  constructor(private readonly host: UiHost, { id, kind }: Description) {
    this.id = id;
    this.kind = kind;
  }
  start() { this.host.send({ t: 'start', source: this.id, on: true }); }
  stop() { this.host.send({ t: 'start', source: this.id, on: false }); }
  front(on: boolean) { this.host.send({ t: 'front', source: this.id, on }); }
  view(key?: string, opened?: boolean) {
    this.host.send({ t: 'view', source: this.id, key, ...(opened && { opened: true }) });
  }
  on(listener: (event: SourceEvent) => void) {
    return this.host.on((m) => {
      if (m.t === 'source' && m.source === this.id) listener(m.event);
    });
  }
  async ask<C extends Command>(name: C, params: Params<C>): Promise<Result<C>> {
    try {
      return await this.host.ask({ t: 'source', source: this.id, name, params }) as Result<C>;
    } catch (error) {
      if (error instanceof NoAnswer) {
        if (error.code === 'refused' && error.why) throw new Refused(error.why);
        if (error.code === 'unsupported') throw new Refused({ say: 'error.unsupported' });
      }
      return unknownOutcome(name);
    }
  }
  async bytes(ref: string, part?: { at: number; n: number } | 'small'): Promise<Bytes> {
    try {
      const { data, ...meta } = await this.host.ask({ t: 'bytes', source: this.id, ref, part });
      return { ...meta, data: Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0)) };
    } catch (error) {
      if (error instanceof NoAnswer && error.why) throw new Refused(error.why);
      throw new Refused({ say: 'file.gone' });
    }
  }
  url(ref: string, small?: boolean): string | undefined {
    if (this.kind !== 'local' || this.host.kind !== 'desktop') return;
    return 'clawket-app://ui/media?ref=' + encodeURIComponent(ref) + (small ? '&small=1' : '');
  }
}

/** Reuse an unchanged source: a registry reorder must not close its open conversation. */
export function shellSources(host: UiHost, before: readonly Source[] = []): Source[] {
  const seen = new Set<string>();
  return host.sources.flatMap((desc) => {
    if (seen.has(desc.id)) return [];
    seen.add(desc.id);
    return before.find(({ id, kind }) => desc.id === id && desc.kind === kind) ?? new ShellSource(host, desc);
  });
}
