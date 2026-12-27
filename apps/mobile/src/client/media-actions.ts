import { Refused, type FromHost, type Up } from '@clawket/inbox';
import { part, paste, pick, PickerClosed, transfers } from './media';

type Action = Extract<Up, { t: 'pick' | 'paste' | 'file' | 'pic' }>;

/** A request may outlive its page, in particular while the system picker or share sheet is visible. */
export class MediaActions {
  private readonly pending = new Map<string, Action>();
  private readonly files = transfers();
  private picking = false;

  reset() {
    this.pending.clear();
    this.files.reset();
  }

  receive(message: Up, send: (m: FromHost) => void): boolean {
    if (message.t === 'drop') {
      if (this.pending.get(message.ask)?.t === 'file') this.files.reset();
      return this.pending.delete(message.ask);
    }
    if (message.t !== 'pick' && message.t !== 'pic' && message.t !== 'paste' && message.t !== 'file') return false;
    const ask = message.ask;
    if (!ask || this.pending.has(ask)) return true;
    this.pending.set(ask, message);
    const answer = (response: FromHost) => {
      if (this.pending.get(ask) !== message) return;
      this.pending.delete(ask);
      send(response);
    };
    void this.run(message).then(
      (r) => answer({ t: 'answer', ask, ok: true, r }),
      (e: unknown) => answer(e instanceof Refused
        ? { t: 'answer', ask, ok: false, code: 'refused', why: e.why }
        : { t: 'answer', ask, ok: false, code: e instanceof PickerClosed ? e.code : 'failed' }),
    );
    return true;
  }

  private async run(m: Action) {
    if (m.t === 'pic') return part(m.id, m.at, m.n);
    if (m.t === 'file') return this.files.put(m);
    if (this.picking) throw new PickerClosed('busy');
    this.picking = true;
    try { return m.t === 'pick' ? await pick(m) : await paste(); }
    finally { this.picking = false; }
  }
}
