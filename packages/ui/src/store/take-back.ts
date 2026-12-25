// What the user does with a message that did not arrive for certain, or still waits. Its source gives it up first,
// so that never two of it go out.
import type { Img, Queued, Unsure } from '@clawket/inbox';
import { newNonce } from './bytes';
import type { Conversations } from './conversations';
import { type Drafts, NEW } from './drafts';
import { sourceOfEcho } from './echoes';
import { type Outbox, type OutboxParts, whyOf } from './outbox';

export class TakeBack {
  /** Being taken back. A second tap must not make a second message. */
  private readonly leaving = new Set<string>();

  constructor(
    private readonly outbox: Outbox, private readonly conversations: Conversations, private readonly drafts: Drafts,
    private readonly parts: Pick<OutboxParts, 'ask' | 'toast'> & { batch(work: () => void): void },
  ) {}

  /**
   * Sends a message again that may not have arrived. The source forgets the old one first, so that not both go
   * out. Returns files that only the source has: with such the message goes back to the composer instead.
   */
  async again(key: string, nonce: string): Promise<Img[] | undefined> {
    const entry = this.entry(key, nonce);
    if (entry?.files?.length) return this.edit(key, nonce);
    const echo = this.outbox.echoes.find(nonce);
    if (echo?.state === 'failed') return void this.outbox.retry(nonce);
    const text = echo?.text ?? entry?.text;
    if (text === undefined || !(await this.release(key, nonce))) return undefined;
    this.outbox.remove([nonce]);
    if (echo?.create && echo.key === undefined) {
      const fresh = newNonce();
      void this.outbox.begin({ ...echo, nonce: fresh, create: { ...echo.create, nonce: fresh }, at: Date.now(), state: 'sending', to: undefined });
    } else void this.outbox.begin({ nonce: newNonce(), key, text, pics: echo?.pics ?? [], at: Date.now(), state: 'sending' });
    return undefined;
  }

  /** Puts a message back into the composer: one that waits, did not go out, or may not have arrived. Returns its files. */
  async edit(key: string, nonce: string): Promise<Img[] | undefined> {
    const echo = this.outbox.echoes.find(nonce);
    const entry = this.entry(key, nonce);
    if (!echo && !entry) return undefined;
    const back = echo?.state === 'failed' ? {} : await this.release(key, nonce);
    if (!back) return undefined;
    this.drafts.add(echo && echo.key === undefined ? NEW : key, { text: back.text ?? echo?.text ?? entry?.text ?? '', pics: echo?.pics });
    this.outbox.remove([nonce]);
    return back.files ?? entry?.files;
  }

  /** The user does not want it any more. */
  async discard(key: string, nonce: string): Promise<void> {
    if (this.outbox.echoes.find(nonce)?.state === 'failed' || await this.release(key, nonce)) this.outbox.remove([nonce]);
  }

  isLeaving = (nonce: string): boolean => this.leaving.has(nonce);

  private entry(key: string, nonce: string): Queued | Unsure | undefined {
    const conv = this.conversations.get(key);
    return conv && [...conv.queued, ...conv.unsure].find((one) => one.nonce === nonce);
  }

  /**
   * The source lets go of a message. Only then it may become another one. The text is in the outbox before that: the
   * source may give it up, and the page ends or the connection breaks before anybody hears of it.
   */
  private async release(key: string, nonce: string): Promise<{ text?: string; files?: Img[] } | undefined> {
    if (this.leaving.has(nonce)) return undefined;
    this.leaving.add(nonce);
    const { ask, batch } = this.parts;
    const { echoes } = this.outbox;
    const isQueued = this.conversations.get(key)?.queued.some((one) => one.nonce === nonce) === true;
    const { text } = this.entry(key, nonce) ?? {};
    batch(() => {
      if (text !== undefined && !echoes.find(nonce)) {
        echoes.add({ nonce, key, text, pics: [], at: Date.now(), ...(isQueued ? { state: 'sent', to: 'waiting' } : { state: 'unsure', to: 'unsure' }) });
      }
      this.conversations.without(key, nonce);
    });
    const echo = echoes.find(nonce);
    const source = echo && sourceOfEcho(echo);
    if (!echo || source === undefined) return void this.leaving.delete(nonce);
    try {
      let back = {};
      if (echo.to === 'waiting') back = await ask(source, 'unqueue', { key, nonce });
      else await ask(source, 'forget', { nonce, ...(echo.key !== undefined && { key }) });
      this.leaving.delete(nonce);
      // Its source was asked about it meanwhile, and the text is in the composer already.
      return echoes.find(nonce) ? back : undefined;
    } catch (error) {
      this.leaving.delete(nonce);
      this.parts.toast(whyOf(error));
      this.outbox.inquire(nonce);
      this.conversations.look(key);
      return undefined;
    }
  }
}
