import { splitInner, type DownWhy, type Item } from '@clawket/inbox';

import { rosterBackendAccessibilityName, type RosterDisplayRow } from './model';

/** What is known of the conversations of one connection right now. */
export type AssistantFacts = Readonly<{
  items: readonly Item[];
  /** Absent while it is connected. */
  down?: DownWhy;
}>;

/** `need`: only the user can bring it back, by pairing again or updating the computer. */
export type HomeAbsence = 'away' | 'paused' | 'need';

export type HomeRow = Readonly<{
  key: string;
  row: RosterDisplayRow;
  /** The question waiting for the user. A tap opens the conversation that asks. */
  asking?: Item;
  unseen: boolean;
  working: boolean;
  absence?: HomeAbsence;
  /** No connection, whatever the reason. */
  faded: boolean;
  /** Which product or connection it comes from. Absent when there is only one. */
  source?: string;
}>;

/** The one line about the coding conversations on the user's computers. */
export type ComputerChats = Readonly<{
  /** The products behind it, for their marks. */
  agents: readonly string[];
  waiting: number;
  lastAt: number | null;
}>;

export type HomeShell = Readonly<{
  /** By connection. */
  facts: ReadonlyMap<string, AssistantFacts>;
  /** Names of the connections. */
  labels: ReadonlyMap<string, string>;
  computers?: ComputerChats;
  online: boolean;
  onOpenComputers: () => void;
}>;

const ABSENCES: Readonly<Partial<Record<DownWhy, HomeAbsence>>> = {
  away: 'away', paused: 'paused', 'needs-you': 'need', removed: 'need', 'old-computer': 'need',
};

const sessionOf = ({ key }: Item): string => splitInner(key)?.session ?? '';

/** An assistant's conversations, or the single one that a row stands for. */
function itemsOf(row: RosterDisplayRow, items: readonly Item[], shown: ReadonlySet<string>): readonly Item[] {
  const own = items.filter(({ place }) => place.kind === 'person' && place.id === row.agentId);
  return row.kind === 'pinned_session'
    ? own.filter((item) => sessionOf(item) === row.sessionKey)
    : own.filter((item) => !shown.has(sessionOf(item)));
}

const isQuestion = ({ mine, state }: Item): boolean => mine && (state === 'ask' || state === 'allow');

/** The product, or the name of the connection when two of them run the same product. */
function sourcesOf(rows: readonly RosterDisplayRow[], labels: ReadonlyMap<string, string>): (row: RosterDisplayRow) => string | undefined {
  const connections = new Map(rows.map((row) => [row.connectionId, row]));
  if (connections.size < 2) return () => undefined;
  return (row) => {
    const isOnly = [...connections.values()].filter(({ backendKind }) => backendKind === row.backendKind).length === 1;
    const name = isOnly ? rosterBackendAccessibilityName({ backendKind: row.backendKind, name: '' }) : labels.get(row.connectionId);
    return name && name !== row.name ? name : undefined;
  };
}

/** Whoever asks comes first. Everything else keeps the order of the roster, pinned ones on top. */
export function buildHomeRows(
  rows: readonly RosterDisplayRow[],
  facts: ReadonlyMap<string, AssistantFacts>,
  labels: ReadonlyMap<string, string>,
): readonly HomeRow[] {
  const sourceOf = sourcesOf(rows, labels);
  const shown = new Map<string, Set<string>>();
  for (const row of rows) {
    if (row.kind !== 'pinned_session') continue;
    const keys = shown.get(row.connectionId) ?? new Set<string>();
    shown.set(row.connectionId, keys.add(row.sessionKey));
  }
  const blocks: HomeRow[][] = [];
  for (const row of rows) {
    const known = facts.get(row.connectionId);
    const down = known?.down;
    const items = row.locked || down ? [] : itemsOf(row, known?.items ?? [], shown.get(row.connectionId) ?? new Set());
    const asking = items.filter(isQuestion).sort((a, b) => b.at - a.at)[0];
    const absence = down && !row.locked ? ABSENCES[down] : undefined;
    const entry: HomeRow = {
      key: row.key,
      row,
      ...(asking ? { asking } : {}),
      unseen: !asking && !row.locked && row.unreadCount > 0,
      working: !asking && !down && !row.locked && (row.working || items.some(({ state }) => state === 'run')),
      ...(absence ? { absence } : {}),
      faded: absence !== undefined || down === 'net',
      source: row.kind === 'agent' ? sourceOf(row) : undefined,
    };
    // A conversation kept on home stays under its assistant.
    if (row.kind === 'pinned_session' && blocks.length) blocks.at(-1)!.push(entry);
    else blocks.push([entry]);
  }
  const asks = (block: readonly HomeRow[]) => block.some(({ asking }) => asking);
  return [...blocks.filter(asks), ...blocks.filter((block) => !asks(block))].flat();
}

export type HomeMood =
  | Readonly<{ kind: 'offline' | 'away' | 'quiet' }>
  | Readonly<{ kind: 'asking'; name: string; count: number }>
  | Readonly<{ kind: 'stuck' | 'working'; name: string }>;

/** The one thing worth saying about all of them. The cat shows it, and says it when it is touched. */
export function homeMood(rows: readonly HomeRow[], facts: ReadonlyMap<string, AssistantFacts>, online: boolean): HomeMood {
  if (!online) return { kind: 'offline' };
  const asking = rows.filter((row) => row.asking);
  if (asking[0]) return { kind: 'asking', name: nameOf(asking[0]), count: asking.length };
  if (rows.length > 0 && rows.every(({ faded }) => faded)) return { kind: 'away' };
  const stuck = rows.find(({ row }) => !row.locked && facts.get(row.connectionId)?.down === undefined
    && itemsOf(row, facts.get(row.connectionId)?.items ?? [], new Set()).some(({ mine, state }) => mine && state === 'stuck'));
  if (stuck) return { kind: 'stuck', name: nameOf(stuck) };
  const working = rows.find((row) => row.working);
  return working ? { kind: 'working', name: nameOf(working) } : { kind: 'quiet' };
}

/** A conversation kept on home speaks as its assistant. */
const nameOf = ({ row }: HomeRow): string => row.avatarName || row.name;

/** The conversation a tap opens. A request can wait in another one than the row stands for. */
export function homeTarget({ asking, row }: HomeRow): RosterDisplayRow {
  return asking ? { ...row, sessionKey: sessionOf(asking) } : row;
}
