/** A phrase the client words in the user's language. `say` is `group.name`, a key of the inbox catalog. */
export interface Say {
  readonly say: string;
  readonly with?: Readonly<Record<string, string | number | Say>>;
}
/** Something an Agent or a person wrote or a product name, shown as it is, or a phrase. */
export type Text = string | Say;

export const isSay = (value: unknown): value is Say =>
  typeof value === 'object' && value !== null && typeof (value as Say).say === 'string';

export interface Catalog {
  readonly language: string;
  readonly phrases: Readonly<Record<string, string>>;
}

/** A request a source refused. The reason is always a phrase. */
export class Refused extends Error {
  constructor(readonly why: Say) {
    super(why.say);
    this.name = 'Refused';
  }
}

/** Codes arrive from the network, so `constructor` must not find anything. */
const own = (catalog: Catalog, key: string): string | undefined =>
  Object.hasOwn(catalog.phrases, key) ? catalog.phrases[key] : undefined;

const rules = new Map<string, Intl.PluralRules>();
function category(language: string, count: number): string {
  let rule = rules.get(language);
  if (!rule) {
    rule = new Intl.PluralRules(language);
    rules.set(language, rule);
  }
  return rule.select(count);
}

function find(catalogs: readonly Catalog[], key: string, count?: number): string | undefined {
  for (const catalog of catalogs) {
    const plural =
      count === undefined
        ? undefined
        : (own(catalog, `${key}_${category(catalog.language, count)}`) ?? own(catalog, `${key}_other`));
    const found = plural ?? own(catalog, key);
    if (found !== undefined) return found;
  }
  return undefined;
}

const RIGHT_TO_LEFT = /^(ar|he|fa|ur)\b/;
const HAN = '[\\u3400-\\u9fff]';
const ENDS_HAN = new RegExp(`${HAN}$`);
const ENDS_HAN_SPACE = new RegExp(`${HAN} $`);
const STARTS_HAN = new RegExp(`^${HAN}`);
const STARTS_SPACE_HAN = new RegExp(`^ ${HAN}`);

/**
 * Chinese puts a space between Han and Latin text and none between two Han words. A phrase is written
 * with the space, for the Latin case. Only the seams are touched: a name keeps the spaces it has.
 */
function joinChinese(before: string, after: string): string {
  if (ENDS_HAN_SPACE.test(before) && STARTS_HAN.test(after)) return before.slice(0, -1) + after;
  if (ENDS_HAN.test(before) && STARTS_SPACE_HAN.test(after)) return before + after.slice(1);
  return before + after;
}

const DEEPEST = 4;

/** Pass the catalog of the user's language first and the English one second. */
export function createWord(catalogs: readonly Catalog[]): (text: Text | undefined) => string {
  const language = catalogs[0]?.language ?? 'en';
  const numbers = new Intl.NumberFormat(language);
  // Isolation marks keep a Latin name from reordering the Arabic sentence around it.
  const isolate = (value: string) => (RIGHT_TO_LEFT.test(language) ? `\u2068${value}\u2069` : value);
  const join = language.startsWith('zh') ? joinChinese : (before: string, after: string) => before + after;

  const word = (text: unknown, depth: number): string => {
    if (typeof text === 'string') return text;
    if (!isSay(text)) return '';
    const fill = (name: string): string => {
      const value = text.with?.[name];
      if (typeof value === 'number') return numbers.format(value);
      if (typeof value === 'string') return isolate(value);
      return depth < DEEPEST ? word(value, depth + 1) : '';
    };
    const group = text.say.split('.', 1)[0];
    const count = text.with?.count;
    const phrase =
      find(catalogs, text.say, typeof count === 'number' ? count : undefined) ??
      find(catalogs, `${group}.other`) ??
      find(catalogs, 'error.other') ??
      '';
    // Splitting on a captured name leaves the names at the odd places.
    return phrase
      .split(/\{\{(\w+)\}\}/)
      .map((part, index) => (index % 2 === 1 ? fill(part) : part))
      .reduce(join, '');
  };
  return (text) => word(text, 0);
}
