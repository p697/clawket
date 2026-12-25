import { KEY_IDS } from './limits';
import { readObject } from './text';

/** What a proven computer says to the room itself. */
export type Control =
  | { t: 'keys'; kids: string[] }
  | { t: 'keep' | 'drop' | 'again'; id: number }
  | { t: 'version'; id: number; min: number; max: number }
  | { t: 'push'; n: number }
  | { t: 'acted'; n: number; b: string };

const isNumber = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isKeyId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{11}$/.test(value);

/** Copies the known fields. A word from a newer computer is ignored, not an error. */
export function readControl(text: string): Control | undefined {
  const said = readObject(text);
  if (!said) return undefined;
  const { t, id, n, b, min, max, kids } = said;
  if (t === 'keys' && Array.isArray(kids)) return { t, kids: kids.filter(isKeyId).slice(0, KEY_IDS) };
  if ((t === 'keep' || t === 'drop' || t === 'again') && isNumber(id)) return { t, id };
  if (t === 'version' && isNumber(id) && isNumber(min) && isNumber(max)) return { t, id, min, max };
  if (t === 'push' && isNumber(n)) return { t, n };
  if (t === 'acted' && isNumber(n) && typeof b === 'string') return { t, n, b };
  return undefined;
}
