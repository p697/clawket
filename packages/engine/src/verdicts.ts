import { spoken, stripAppDirectives, type RowFacts } from '@clawket/inbox';
import { askOrStuck, judge } from '@clawket/inbox/judge';
import { bare } from '@clawket/inbox/markdown';
import type { Backend, Last } from './backend';
import { inTime, NoAnswer } from './patience';

type Verdict = NonNullable<RowFacts['verdict']>;

/** Reading how one conversation ended may take this long. */
const READ_LIMIT = 6_000;
const LONGEST_LINE = 120;
const BYE: Verdict = { state: 'idle', line: { say: 'stop.byYou' } };

/** One line of an Agent's or a person's words, without Markdown. */
export function oneLine(text: string): string {
  const line = bare(text).replace(/\s+/g, ' ').trim();
  return line.length > LONGEST_LINE ? `${line.slice(0, LONGEST_LINE - 1).trimEnd()}…` : line;
}

const judged = (text: string): Verdict => (text.trim() ? judge(stripAppDirectives(text)) : { state: 'idle', line: '' });
const written = (prompt: string): Verdict => ({ state: 'idle', line: oneLine(spoken(prompt)) });

function verdictOf(last: Last): Verdict {
  switch (last.is) {
    case 'reply':
      return judged(last.text);
    case 'prompt':
      return written(last.text);
    case 'stopped':
      return BYE;
    case 'failed':
      return { state: 'stuck', line: last.line, need: last.need };
    default: {
      const need = last.need ?? (last.blocked ? last.line : undefined);
      return { state: need ? askOrStuck(need) : 'done', line: last.line, need: last.need };
    }
  }
}

interface Wanted {
  key: string;
  session: string;
  at: number;
}

/** How each conversation ended. One is read again only when something has happened in it. */
export class Verdicts {
  /**
   * `at`: the time of the row it was made for. Absent: it was heard here, before the list knew. `open`: only the
   * history tells whether a channel has given it to the user already, so it is read all the same.
   */
  private readonly known = new Map<string, { at?: number; verdict: Verdict; open?: true; elsewhere?: true }>();
  private readonly passing = new Set<Backend>();

  fresh(key: string, at: number): boolean {
    const known = this.known.get(key);
    return !!known && !known.open && (known.at === undefined || known.at === at);
  }

  get(key: string): Verdict | undefined {
    return this.known.get(key)?.verdict;
  }

  /** A channel has given the user its last words. */
  elsewhere(key: string): boolean {
    return this.known.get(key)?.elsewhere === true;
  }

  /** What was heard here. Undefined: nothing that tells how it stands. */
  tell(key: string, end: { reply: string } | { prompt: string } | 'stopped' | undefined, open?: true): void {
    if (!end) this.known.delete(key);
    else this.known.set(key, { ...(open && { open }), verdict: end === 'stopped' ? BYE : 'reply' in end ? judged(end.reply) : written(end.prompt) });
  }

  /** One pass over the conversations of one Agent, in their order. `told` for each that is another now. */
  async read(backend: Backend, wanted: readonly Wanted[], told: (key: string) => void): Promise<void> {
    if (this.passing.has(backend)) return;
    this.passing.add(backend);
    try {
      for (const { at, key, session } of wanted) {
        const before = this.known.get(key);
        // What was heard says as much as the history, and says it sooner.
        if (before && !before.open) before.at ??= at;
        if (before?.at === at) continue;
        try {
          const last = await inTime(READ_LIMIT, backend.last(session));
          // A run may have ended meanwhile, and that verdict is newer.
          if (this.known.get(key) !== before) continue;
          if (last) this.known.set(key, { at, verdict: verdictOf(last), ...(last.elsewhere && { elsewhere: true }) });
          told(key);
        } catch (error) {
          // It is read with the next pass. An Agent that does not answer now would not answer for the others either.
          if (error instanceof NoAnswer) return;
        }
      }
    } finally {
      this.passing.delete(backend);
    }
  }
}
