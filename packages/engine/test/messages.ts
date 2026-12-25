import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Queue, Settled } from '../src/store/queue';
import type { Call } from '../src/store/receipts';

export const KEY = 'codex:a';
export const id = (text: string) => ({ device: 'phone', nonce: `nonce-of-${text}`.padEnd(16, '-') });
export interface Answer {
  to: string;
  key?: string;
}

/** An Agent that only writes down what reached it, in the order it came. */
export function agent(home: string) {
  const log = join(home, 'agent.log');
  const got = (): string[] => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []);
  const take = (text: string, after: () => void = () => {}): void => {
    appendFileSync(log, `${text}\n`);
    after();
  };
  return { got, take };
}

type Take = (text: string) => void;

/** What the hub does with one message, by its name. */
export const command = (text: string, queue: Queue, take: Take): Call<Answer> => ({
  key: KEY,
  work: async (mark) => {
    if (text.startsWith('queued')) {
      queue.add(KEY, { ...id(text), text });
      return { to: 'waiting' };
    }
    mark();
    take(text);
    if (text !== 'create') return { to: 'sent' };
    mark('codex:new');
    return { to: 'sent', key: 'codex:new' };
  },
  answer: (to, key) => ({ to, ...(key && { key }) }),
});

export const deliver = (queue: Queue, text: string, take: Take): Promise<Settled> =>
  queue.deliver(KEY, id(text), async (entry, mark) => {
    mark();
    take(entry.text);
    return 'sent';
  });
