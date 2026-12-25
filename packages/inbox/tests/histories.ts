/* The written histories of `tests/histories`, at least one for each Agent, and a short way to read what became of them. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ChatMessage } from '@clawket/agent-protocol';
import { fileKind, pullRequestId } from '../src/files';
import type { Text } from '../src/say';
import type { Desk } from '../src/turn-files';
import { toTurns, type ReadOptions } from '../src/turns';
import type { Img, Receipt, Step, Turn, WorkEntry } from '../src/types';

const FOLDER = join(__dirname, 'histories');
/** `codex`, or `claude-code.commands` where an Agent has more than one. */
export const NAMES = readdirSync(FOLDER).map((file) => file.replace(/\.json$/, ''));
export const agentOf = (name: string): string => name.split('.')[0]!;

export function historyOf(name: string): ChatMessage[] {
  const { messages } = JSON.parse(readFileSync(join(FOLDER, `${name}.json`), 'utf8')) as { messages: ChatMessage[] };
  if (!messages?.length) throw new Error(`The history ${name} is empty`);
  return messages;
}

const LINK = /(!?)\[[^\]]*\]\(([^)]+)\)/g;

/** Files exist unless their name says otherwise. The real reader of Markdown has its own tests. */
export const desk: Desk = {
  path: (address) => (/^https?:/.test(address) ? undefined : address),
  put: (path) => (/missing|lost/.test(path)
    ? undefined
    : { ref: `ref:${path}`, name: path.split('/').pop()!, image: fileKind(path) === 'image', kind: fileKind(path) }),
  prs: (ids) => ids.map((id) => ({ id, title: id, url: `https://example.com/${id}`, state: 'open' })),
  mentions: (markdown) => {
    const links = [...markdown.matchAll(LINK)].map(([, drawn, address]) => ({ drawn: !!drawn, address: address! }));
    return {
      files: links.flatMap(({ drawn, address }) => (/^https?:/.test(address) ? [] : [{ path: address, drawn }])),
      prs: links.flatMap(({ address }) => pullRequestId(address) ?? []),
    };
  },
};

export const attached = (message: ChatMessage): Img[] | undefined =>
  message.attachments?.map((file) => ({ ref: file.artifactId ?? 'inline', name: file.name, image: file.type === 'image' }));

export const read = (name: string, options: Partial<ReadOptions> = {}, messages = historyOf(name)) =>
  toTurns(messages, { agent: agentOf(name), files: attached, ...options });

const wording = (text: Text | undefined): string =>
  text === undefined ? '' : typeof text === 'string' ? text : [text.say, ...Object.values(text.with ?? {})].join(' ');
const names = (files: Img[] | undefined): string =>
  files?.length ? ` [${files.map((file) => `${file.name}${file.gone ? ` ${file.gone}` : ''}`).join(', ')}]` : '';
const stepLine = (step: Step): string =>
  ['-', wording(step.title), step.detail, step.ms && `${step.ms} ms`, step.failed && 'FAILED', step.running && 'RUNNING', step.child]
    .filter(Boolean)
    .join(' ');
const receiptLine = ({ ms, did, more, steps, failed, event, earlier }: Receipt): string =>
  [ms !== undefined && `${ms} ms`, `${did.map(({ kind, n }) => `${kind} ${n}`).join(', ')}${more ? ' and more' : ''}`,
    `${steps} in all`, failed && `${failed} failed`, event, earlier && 'earlier']
    .filter(Boolean)
    .join('; ');
const entryLines = (entry: WorkEntry): string[] =>
  'say' in entry ? [`| ${entry.say}`] : 'event' in entry ? [`event ${entry.event}`] : entry.steps.map(stepLine);

/** One line for everything a reader sees, in the order of the page. */
export const outline = (turns: readonly Turn[]): string[] =>
  turns.flatMap(({ me, note, work, reply }) => [
    ...(me ? [`${wording(me.from) || 'me'}: ${me.text}${names(me.files)}`] : ['(nobody asked)']),
    ...(note ? [`  note ${wording(note)}`] : []),
    ...(work ? [`  work ${receiptLine(work.receipt)}`, ...work.entries.flatMap(entryLines).map((line) => `    ${line}`)] : []),
    ...reply.map(({ text, files, links, prs, gave, failed }) =>
      `  ${gave ? 'gave' : 'said'} ${failed && failed !== true ? wording(failed) : text}${names(files)}`
        + (links ? ` links ${Object.keys(links).join(', ')}` : '')
        + (prs ? ` prs ${prs.map((pr) => pr.id).join(', ')}` : '')),
  ]);
