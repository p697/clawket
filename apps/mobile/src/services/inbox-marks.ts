import AsyncStorage from '@react-native-async-storage/async-storage';

/** Conversations of one 3.x connection that need no reply, each with the time of the row the user put away. */
export type PutMarks = Readonly<Record<string, number>>;

const PREFIX = 'clawket.inboxMarks.v1.';
const SINCE_KEY = 'clawket.inboxSince.v1';
const LONGEST_KEY = 512;
const MAX_MARKS = 500;

const validTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

let line: Promise<unknown> = Promise.resolve();
/** Read and write as one step: two marks set at once must not lose each other. */
function inTurn<T>(operation: () => Promise<T>): Promise<T> {
  const next = line.then(operation, operation);
  line = next.catch(() => undefined);
  return next;
}

async function readPut(connectionId: string): Promise<Record<string, number>> {
  try {
    const { put } = JSON.parse(await AsyncStorage.getItem(PREFIX + connectionId) ?? '{}') as { put?: unknown };
    if (!put || typeof put !== 'object') return {};
    return Object.fromEntries(Object.entries(put).filter(([key, at]) => key.length <= LONGEST_KEY && validTime(at)));
  } catch {
    return {};
  }
}

/** Marks of the 4.0 inbox that the 3.x interface has no place for. Read marks and pins stay where 3.x keeps them. */
export const InboxMarks = {
  read: (connectionId: string): Promise<PutMarks> => inTurn(() => readPut(connectionId)),

  /** `at` undefined takes the mark back. Resolves to all marks of the connection. */
  put: (connectionId: string, sessionKey: string, at: number | undefined): Promise<PutMarks> => inTurn(async () => {
    const { [sessionKey]: _before, ...rest } = await readPut(connectionId);
    const newest = Object.entries(rest).sort(([, a], [, b]) => b - a).slice(0, MAX_MARKS - 1);
    const put = Object.fromEntries(at === undefined ? newest : [...newest, [sessionKey, at]]);
    await AsyncStorage.setItem(PREFIX + connectionId, JSON.stringify({ put }));
    return put;
  }),

  clearConnection: (connectionId: string): Promise<void> => inTurn(() => AsyncStorage.removeItem(PREFIX + connectionId)),

  /** When the 4.0 client first ran on this phone. Nothing older is the user's turn. */
  since: (now: number): Promise<number> => inTurn(async () => {
    const saved = Number(await AsyncStorage.getItem(SINCE_KEY).catch(() => null));
    if (saved > 0 && validTime(saved)) return saved;
    await AsyncStorage.setItem(SINCE_KEY, String(now)).catch(() => undefined);
    return now;
  }),
};
