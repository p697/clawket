// Agents write a few things that Markdown reads differently from what they meant. This rewrites
// them before parsing and never touches a character inside code. Text from an Agent is hostile, so
// every search here is bounded.

/** A code fence behind any list and quote marks: the marks, the fence, what follows it. */
const FENCE = /^((?:[ \t]*(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t])))*[ \t]*)(`{3,}(?=[^`]*$)|~{3,})(.*)$/;
/** How many fences a Markdown example is searched for its end, and how many lines a formula may take. */
const FENCES = 200;
const FORMULA_LINES = 40;

/** The parser takes a time that grows with the square of these. No writer comes near, so what goes beyond is text. */
const MARKS = 1000;
const CONTAINERS = /^(?:[ \t]*(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t]))){50}/;

const CJK = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/u;
const HEADING = /^( {0,3}#{2,6})(?=[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}「『《（“【])/u;

export interface Scan {
  text: string;
  /** The fence of a code block or formula that has not ended, otherwise empty. */
  open: string;
  /** Where the text after the last finished code block or formula begins. */
  from: number;
}

/** The text of a finished reply, ready to parse. */
export const prepare = (md: string): string => scan(md, false).text;

/** `live`: the end of the text is missing, so what is still open there may yet be finished. */
export function scan(md: string, live: boolean): Scan {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const notes = live ? definedNotes(lines) : undefined;
  const out: string[] = [];
  let open = '';
  let blocks = 0;
  let marks = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = fenceOf(line);
    if (fence) {
      const block = codeBlock(lines, i, fence, live);
      out.push(...block.lines);
      if (block.open) open = fence[2]!;
      i += block.lines.length - 1;
      blocks = out.length;
      continue;
    }
    const formula = formulaBlock(lines, i, live);
    if (formula) {
      out.push(...formula.lines);
      if (formula.open) open = '```';
      i = formula.last;
      blocks = out.length;
      continue;
    }
    // An indented code block.
    if (/^(?: {4}|\t)/.test(line) && !lines[i - 1]?.trim()) {
      out.push(line);
      continue;
    }
    // Marks can only belong together within one paragraph.
    if (/^\s*(?:$|[-+|#]|\*\s|\d+[.)]\s)/.test(line)) marks = 0;
    marks += countMarks(line);
    if (marks > MARKS || CONTAINERS.test(line)) {
      out.push(literal(line, marks > MARKS));
      continue;
    }
    out.push(clarify(line.replace(HEADING, '$1 '), live ? { last: i === lines.length - 1, notes: notes! } : undefined));
  }
  const text = out.join('\n');
  let from = 0;
  for (const line of out.slice(0, blocks)) from += line.length + 1;
  return { text, open, from: Math.min(from, text.length) };
}

function countMarks(line: string): number {
  let count = 0;
  for (let i = 0; i < line.length; i++) if (MARK.has(line[i]!)) count++;
  return count;
}

const MARK = new Set('*_~`[]<&\\');

/** The line as it is written, without the meaning of its marks. */
function literal(line: string, marks: boolean): string {
  const nested = CONTAINERS.exec(line)?.[0] ?? '';
  const rest = line.slice(nested.length);
  return nested + (marks ? rest.replace(/[!-/:-@[-`{-~]/g, '\\$&') : rest.replace(/^([ \t]*\d{0,9})([>\-*+.)])/, '$1\\$2'));
}

function fenceOf(line: string): RegExpExecArray | null {
  return line.includes('```') || line.includes('~~~') ? FENCE.exec(line) : null;
}

/** The lines of a code block. An example written in Markdown can hold fences of its own: it gets a longer one. */
function codeBlock(lines: string[], start: number, fence: RegExpExecArray, live: boolean): { lines: string[]; open: boolean } {
  const [, marks, mark, info] = fence as unknown as [string, string, string, string];
  const example = /^\s*(?:md|markdown|mdx)\b/i.test(info);
  let end = -1;
  let longest = mark.length;
  let inner = 0;
  const search = (nested: boolean) => {
    let depth = 0;
    let seen = 0;
    inner = 0;
    for (let i = start + 1; i < lines.length; i++) {
      const next = fenceOf(lines[i]!);
      if (!next || next[2]![0] !== mark[0]) continue;
      if (nested && ++seen > FENCES) return -1;
      const bare = !next[3]!.trim();
      if (bare && !depth && next[2]!.length >= mark.length) return i;
      longest = Math.max(longest, next[2]!.length);
      inner++;
      if (nested) depth = bare ? Math.max(0, depth - 1) : depth + 1;
    }
    return -1;
  };
  end = search(example);
  let nested = example;
  // Its fences do not pair up. While it is being written they may still.
  if (example && end < 0 && !live) {
    const first = search(false);
    if (first >= 0) [end, nested] = [first, false];
  }
  const block = lines.slice(start, end < 0 ? undefined : end + 1);
  if (nested && inner) {
    const long = mark[0]!.repeat(longest + 1);
    block[0] = marks + long + info;
    if (end >= 0) block[block.length - 1] = block[block.length - 1]!.replace(/[`~]{3,}/, long);
  }
  return { lines: block, open: end < 0 };
}

/** A formula between $$ or \[ \] is not typeset. As code, its stars and underscores stay what they are. */
function formulaBlock(lines: string[], start: number, live: boolean): { lines: string[]; last: number; open: boolean } | undefined {
  const [, indent, opening, rest] = /^([ \t]*)(\$\$|\\\[)(.*)$/.exec(lines[start]!) ?? [];
  if (opening === undefined) return undefined;
  const closing = opening === '$$' ? '$$' : '\\]';
  let last = start;
  let ended = !!rest!.trim() && rest!.trimEnd().endsWith(closing);
  while (!ended && last + 1 < lines.length && last - start < FORMULA_LINES) ended = lines[++last]!.trimEnd().endsWith(closing);
  if (!ended && !(live && last === lines.length - 1)) return undefined;
  let body = [rest!, ...lines.slice(start + 1, last + 1)].join('\n').trimEnd();
  body = ended ? body.slice(0, -closing.length) : body.replace(/[$\\]$/, '');
  if (body.includes('```')) return undefined;
  const content = body.trim().split('\n').map((line) => indent + line);
  return { lines: [`${indent}\`\`\`math`, ...content, ...(ended ? [`${indent}\`\`\``] : [])], last, open: !ended };
}

interface Tail { last: boolean; notes: ReadonlySet<string> }

/** One line outside code blocks. `tail` is given while the text is still being written. */
export function clarify(line: string, tail?: Tail): string {
  if (!/[$\\*]|\]\(|\[\^/.test(line)) return line;
  // Code that is still being written has no end yet.
  const parts = line.split(tail?.last ? /(`+[^`]*(?:`+|$))/ : /(`+[^`]*`+)/);
  return parts.map((part, i) => {
    if (i % 2) return part;
    let text = part
      .replace(/\\\((.{1,200}?)\\\)/g, (all, formula: string) => isFormula(formula) ? '`' + formula.trim() + '`' : all)
      .replace(/(?<![\\$\w])\$(?![\s$])([^$`]{1,200})(?<![\s\\])\$(?![\w$])/g, (all, formula: string) =>
        isMath(formula) ? '`' + formula + '`' : all)
      // 2*3*4 is arithmetic.
      .replace(/(?<=\d)\*(?=\d)/g, '\\*')
      .split(/(\s+)/).map((word) => word.includes('*') ? literalStars(word) : word).join('');
    text = angledPaths(text);
    if (!tail) return text;
    // The name behind the dot of `src/*.ts` is still to come.
    if (tail.last && i === parts.length - 1) text = text.replace(/(?<=^|[\s,({（，、：:/])\*(?=\.$)/, '\\*');
    // A note whose text has not arrived would show its brackets first and a number later.
    text = text.replace(/\[\^([^\]\s]{1,40})\](?!:)/g, (all, id: string) => tail.notes.has(id) ? all : '');
    return tail.last && i === parts.length - 1 ? openFormula(text) : text;
  }).join('');
}

const isFormula = (text: string) => !CJK.test(text) && !text.includes('`') && (/[\\^_{}=]/.test(text) || text.trim().length < 4);
const isMath = (text: string) => !CJK.test(text) && /\\[a-zA-Z]|[\^_]\{?\w/.test(text);

/** A formula that is still being written looks like code from its first character on. */
function openFormula(text: string): string {
  const round = /\\\(((?:(?!\\\)).){0,200})$/.exec(text);
  if (round) {
    const formula = round[1]!.replace(/\\$/, '');
    if (!formula.trim()) return text.slice(0, round.index);
    return isFormula(formula) ? text.slice(0, round.index) + '`' + formula.trimStart() : text;
  }
  const dollar = /(?<![\\$\w])\$(?![\s$\d])([^$`]{0,200})$/.exec(text);
  if (!dollar) return text;
  const before = text.slice(0, dollar.index);
  if (isMath(dollar[1]!)) return before + '`' + dollar[1]!.replace(/\\$/, '');
  // `$x` can be a formula or a name such as $HOME. A space or a sign after the name decides.
  return /[\s,.;:!?/"')，。；：！？、）]/.test(dollar[1]!) || CJK.test(dollar[1]!) ? text : before;
}

/** `src/**\/*.ts` and `*.md` are paths. Their stars mark nothing. */
function literalStars(word: string): string {
  if (word.includes('://')) return word;
  return word
    .replace(/(?<=\/)\*{1,2}(?=\/|\.[\w*])|\*\*(?=\/\*)/g, (stars) => stars.replaceAll('*', '\\*'))
    .replace(/(?<=^|[,({（，、：:/])\*(?=\.\w)/g, '\\*');
}

/** Markdown ends a link's target at a space. A path on the computer can hold one: [a](/My Shop/a.ts). */
function angledPaths(text: string): string {
  let out = '';
  let at = 0;
  for (const match of text.matchAll(/\]\((?=\/|~\/|\.{1,2}\/|file:|[A-Za-z]:[\\/])/g)) {
    const start = match.index + 2;
    const end = targetEnd(text, start);
    const path = text.slice(start, Math.max(start, end));
    if (!path.trimEnd().includes(' ') || / '[^']*'$/.test(path)) continue;
    out += text.slice(at, start) + '<' + path + '>';
    at = end;
  }
  return out + text.slice(at);
}

/** Where a link's target ends, or -1. Quotes start a title, and a second link means this one is not finished. */
function targetEnd(text: string, start: number): number {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const char = text[i]!;
    if (char === '<' || char === '>' || char === '"' || (char === ']' && text[i + 1] === '(')) return -1;
    if (char === '(') depth++;
    if (char === ')' && !depth--) return i;
  }
  return -1;
}

function definedNotes(lines: string[]): Set<string> {
  const notes = new Set<string>();
  for (const line of lines) {
    const id = /^ {0,3}\[\^([^\]\s]{1,40})\]:/.exec(line)?.[1];
    if (id) notes.add(id);
  }
  return notes;
}
