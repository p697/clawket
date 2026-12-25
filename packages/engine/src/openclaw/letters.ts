import { createHash } from 'node:crypto';
import { mapGatewayHistoryMessages, Refused } from '@clawket/inbox';
import type { Attachment, Evidence, Outbound } from '../backend';
import type { Json } from '../store/files';
import { activityOf, isReset } from './history';
import { json, list, text } from './read';
import type { GatewayRuns } from './runs';
import { GatewayError, NotSent, type Wire } from './wire';

const SEND_LIMIT = 100_000;
/** How far back a message is looked for. */
const PAGE = 200;
const MOST_PAGES = 5;
const MOST_STEERED = 200;

/** The key of a conversation made for a message, in the form that OpenClaw gives its own. It says later whether it was made. */
export function keyFor(person: string, nonce: string): string {
  const id = createHash('sha256').update(nonce).digest('hex');
  return `agent:${person}:dashboard:${id.slice(0, 8)}-${id.slice(8, 12)}-4${id.slice(13, 16)}-8${id.slice(17, 20)}-${id.slice(20, 32)}`;
}

const attached = ({ data, mime, name }: Attachment): Json => ({
  type: mime.startsWith('image/') ? 'image' : 'file', mimeType: mime, fileName: name, content: Buffer.from(data).toString('base64'),
});

/** For an answer that proves that nothing was done. */
export function refusal(error: unknown): Refused | undefined {
  if (error instanceof NotSent) return new Refused({ say: error.why === 'size' ? 'error.tooLarge' : 'error.offline' });
  if (!(error instanceof GatewayError) || error.code === 'UNAVAILABLE') return undefined;
  return new Refused({ say: 'error.other' });
}

interface LettersParts {
  wire: Pick<Wire, 'request'>;
  runs: GatewayRuns;
  /** `chat.history`, tried again while the Gateway is busy with its files. */
  ask(params: object): Promise<Json>;
}

/** What goes to a conversation, and whether it is there. */
export class Letters {
  /** Told by nobody else: in the history a guidance looks like a message. */
  private readonly steered = new Set<string>();
  /** The Gateway tells the nonces of messages. An older one does not, and then a missing one proves nothing. */
  private tellsNonces = false;

  constructor(private readonly parts: LettersParts) {}

  /** Another Gateway may answer now. */
  reset(): void {
    this.tellsNonces = false;
  }

  async send(session: string, message: Outbound): Promise<{ runId?: string }> {
    const { nonce } = message;
    const { runs } = this.parts;
    // Its first words can come before the answer.
    runs.expect(nonce);
    try {
      const { runId, status } = await this.hand(session, message);
      const id = text(runId) ?? nonce;
      // Sent before, and answered by now.
      if (status === 'ok') return {};
      runs.begin(id, session);
      return { runId: id };
    } catch (error) {
      runs.unexpect(nonce);
      throw error;
    }
  }

  async steer(session: string, runId: string, message: Outbound): Promise<void> {
    if (!this.parts.runs.has(session, runId)) throw new Refused({ say: 'error.justFinished' });
    this.steered.add(message.nonce);
    if (this.steered.size > MOST_STEERED) this.steered.delete(this.steered.values().next().value!);
    await this.hand(session, message, { queueMode: 'steer' });
  }

  private async hand(session: string, { files, nonce, skill, text: words }: Outbound, more: Json = {}): Promise<Json> {
    if (skill) throw new Refused({ say: 'error.unsupported' });
    const began = Date.now();
    try {
      const answer = await this.parts.wire.request('chat.send', {
        sessionKey: session,
        message: words,
        // The answer stays in the conversation. It never goes out to the channel that the conversation came from.
        deliver: false,
        idempotencyKey: nonce,
        ...(files.length > 0 ? { attachments: files.map(attached) } : {}),
        ...more,
      }, SEND_LIMIT);
      if (answer.status !== 'error') return answer;
      throw new GatewayError('UNAVAILABLE');
    } catch (error) {
      const refused = refusal(error);
      if (refused) throw refused;
      // It failed somewhere on the way, which its records tell better than its error.
      if (!(error instanceof GatewayError)) throw error;
      const found = await this.evidence(nonce, session, began).catch(() => 'unknown' as const);
      if (found === 'unknown') throw error;
      if (!found) throw new Refused({ say: 'error.other' });
      return { status: 'ok' };
    }
  }

  /** Undefined when the history would show the message and does not. Rejects when it cannot tell. `since`: not sent before. */
  async evidence(nonce: string, session: string, since = 0): Promise<Evidence | undefined> {
    const found: Evidence = { session, to: this.steered.has(nonce) ? 'steered' : 'sent' };
    if (this.parts.runs.has(session, nonce)) return found;
    let place: Json | undefined = {};
    let hasPrompts = false;
    let isFree = true;
    for (let page = 0; place && page < MOST_PAGES; page += 1) {
      const answer: Json = await this.parts.ask({ sessionKey: session, limit: PAGE, ...place });
      const rows = list(answer.messages);
      const { isActive, runs } = activityOf(answer);
      // What waits for the run before it is in no history yet.
      const waiting = list(json(answer.pendingInputs).items).map((input) => json(input).runId);
      if (runs.includes(nonce) || waiting.includes(nonce)) return found;
      // Not all of them fit into the answer.
      isFree &&= isActive === false && json(answer.pendingInputs).nextBefore === undefined;
      const prompts = mapGatewayHistoryMessages(session, rows).filter(({ role }) => role === 'user');
      if (prompts.some(({ idempotencyKey }) => idempotencyKey === nonce)) return found;
      hasPrompts ||= prompts.length > 0;
      this.tellsNonces ||= prompts.some(({ idempotencyKey }) => idempotencyKey !== undefined);
      // A reset puts what was before out of sight.
      if (rows.some((row) => isReset(row) && !(Number(json(row).timestamp) < since))) throw new Error('a reset');
      place = answer.hasMore === true ? { sessionId: answer.sessionId, offset: answer.nextOffset } : undefined;
    }
    // It may wait behind a run that goes on, and is written down when its turn comes. An older Gateway does not say.
    if (!isFree || this.parts.runs.isRunning(session)) throw new Error('a run goes on');
    if (hasPrompts && !this.tellsNonces) throw new Error('no nonces');
    if (place) throw new Error('too far back');
    return undefined;
  }
}
