import type { Code, Construct, Extension, State, TokenType } from 'micromark-util-types';
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly';
import remarkCjkStrikethrough from 'remark-cjk-friendly-gfm-strikethrough/parseOnly';
import type { Options } from 'react-markdown';
import remarkGfm from 'remark-gfm';

type Plugins = NonNullable<Options['remarkPlugins']>;

// GFM runs a bare address on to the next space. Chinese puts none there, so
// `**https://a.com**，后面` lost its closing asterisks to the address. These
// constructs take only the addresses GFM would overrun: they end at the first
// full-width or other non-ASCII punctuation, or at closing marks before it.
const ended = (code: Code) => code === null || code < 0 || code === 32;
const beyondAscii = (code: Code) => code !== null && code > 127;
const punctuation = /[\p{P}\p{S}]/u;
const outsidePunctuation = (code: Code) => beyondAscii(code) && punctuation.test(String.fromCharCode(code!));
const closing = (code: Code) => code !== null && code > 0 && '*_~!"\'),.:;?'.includes(String.fromCharCode(code));

const closingBeforeText: Construct = {
  partial: true,
  tokenize(effects, ok, nok) {
    return function run(code) {
      if (closing(code)) {
        effects.consume(code);
        return run;
      }
      return beyondAscii(code) ? ok(code) : nok(code);
    };
  },
};

function bareAddress(kind: 'Http' | 'Www', opening: RegExp): Construct {
  // GFM's own token names (untyped upstream) turn the address into its usual link.
  const link = 'literalAutolink' as string as TokenType;
  const token = `literalAutolink${kind}` as string as TokenType;
  return {
    name: `cjkAddress${kind}`,
    previous: (code) => code === null || code < 48 || !/[\da-z]/i.test(String.fromCharCode(code)),
    tokenize(effects, ok, nok) {
      let start = '';
      // A link's own label never holds a second link.
      const inLabel = () => this.events.some(([, { type, _balanced }]) =>
        (type === 'labelLink' || type === 'labelImage') && !_balanced);
      const done: State = (code) => {
        effects.exit(token);
        effects.exit(link);
        return ok(code);
      };
      const body: State = (code) => {
        if (outsidePunctuation(code)) return done(code);
        // An address that ends in a space or a bracket is already GFM's.
        if (ended(code) || code === 60 || code === 91 || code === 93) return nok(code);
        return closing(code) ? effects.check(closingBeforeText, done, take)(code) : take(code);
      };
      const take: State = (code) => {
        effects.consume(code);
        return body;
      };
      const open: State = (code) => {
        if (opening.test(start)) return beyondAscii(code) || closing(code) || inLabel() ? nok(code) : body(code);
        if (ended(code) || start.length > 8) return nok(code);
        start += String.fromCharCode(code!);
        effects.consume(code);
        return open;
      };
      return (code) => {
        effects.enter(link);
        effects.enter(token);
        return open(code);
      };
    },
  };
}

const http = bareAddress('Http', /^https?:\/\/$/i);
const www = bareAddress('Www', /^www\.$/i);
const addresses: Extension = { text: { 72: http, 104: http, 87: www, 119: www } };
const remarkCjkAddresses: Plugins[number] = function () {
  const data = this.data() as { micromarkExtensions?: Extension[] };
  (data.micromarkExtensions ??= []).push(addresses);
};

// Agents write GitHub-flavored Markdown (tables, task lists, strikethrough),
// often with emphasis against Chinese punctuation. A single tilde is a range
// (3~5天，7~9天), never a deletion. The phone's native parser follows the same
// rule; tests/markdown/emphasis-cases.json holds both to it.
const gfm = { singleTilde: false };
export const markdownPlugins: Plugins = [
  [remarkGfm, gfm],
  remarkCjkFriendly,
  [remarkCjkStrikethrough, gfm],
  remarkCjkAddresses,
];
