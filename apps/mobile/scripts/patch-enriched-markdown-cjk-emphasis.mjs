import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// CommonMark decides whether `**` opens or closes from the characters beside it,
// and treats 。」” like Latin punctuation. Chinese has no spaces after them, so
// `**已经装好。**商店版` kept its asterisks on screen. react-native-enriched-markdown
// 1.0.2 parses with md4c on both platforms. This patch applies the published
// markdown-cjk-friendly rule there, the same rule desktop and web get from
// remark-cjk-friendly. tests/markdown/emphasis-cases.json holds both to it.
//
// Strikethrough follows the same rule and needs two tildes: a single one is a
// range in Chinese (3~5天，7~9天).
//
// The same missing spaces kept bare addresses from becoming links: md4c wants a
// space or ASCII punctuation on both sides. An address may now follow Chinese
// text and end at Chinese punctuation. One that runs into a Chinese word stays
// text, because the word may belong to it (…/wiki/中文) and half an address opens
// the wrong page. tests/markdown/address-cases.json covers this.
const MARKER = 'Clawket patch: emphasis beside Chinese, Japanese and Korean text.';

// Every code point the micromark-extension-cjk-friendly-util 3.0.2 classifier
// counts as CJK, ideographic variation selectors included. The test compares
// this table with that classifier.
export const CJK_RANGES = [
  [0x1100, 0x11ff], [0x20a9, 0x20a9], [0x2329, 0x232a], [0x2630, 0x2637], [0x268a, 0x268f], [0x2e80, 0x2e99],
  [0x2e9b, 0x2ef3], [0x2f00, 0x2fd5], [0x2ff0, 0x2fff], [0x3001, 0x303e], [0x3041, 0x3096], [0x3099, 0x30ff],
  [0x3105, 0x312f], [0x3131, 0x318e], [0x3190, 0x31e5], [0x31ef, 0x321e], [0x3220, 0x3247], [0x3250, 0xa48c],
  [0xa490, 0xa4c6], [0xa960, 0xa97c], [0xac00, 0xd7a3], [0xd7b0, 0xd7c6], [0xd7cb, 0xd7fb], [0xf900, 0xfaff],
  [0xfe10, 0xfe19], [0xfe30, 0xfe52], [0xfe54, 0xfe66], [0xfe68, 0xfe6b], [0xff01, 0xffbe], [0xffc2, 0xffc7],
  [0xffca, 0xffcf], [0xffd2, 0xffd7], [0xffda, 0xffdc], [0xffe0, 0xffe6], [0xffe8, 0xffee], [0x16fe0, 0x16fe4],
  [0x16ff0, 0x16ff6], [0x17000, 0x18cda], [0x18cff, 0x18d20], [0x18d80, 0x18df2], [0x18e00, 0x19191],
  [0x191a0, 0x191d2], [0x1aff0, 0x1aff3], [0x1aff5, 0x1affb], [0x1affd, 0x1affe], [0x1b000, 0x1b128],
  [0x1b132, 0x1b132], [0x1b150, 0x1b152], [0x1b155, 0x1b155], [0x1b164, 0x1b168], [0x1b170, 0x1b2fb],
  [0x1d300, 0x1d356], [0x1d360, 0x1d376], [0x1f1ae, 0x1f1ae], [0x1f200, 0x1f200], [0x1f202, 0x1f202],
  [0x1f210, 0x1f219], [0x1f21b, 0x1f22e], [0x1f230, 0x1f231], [0x1f237, 0x1f237], [0x1f23b, 0x1f23b],
  [0x1f240, 0x1f248], [0x1f260, 0x1f265], [0x1f6d9, 0x1f6d9], [0x1f7da, 0x1f7da], [0x1fa8b, 0x1fa8d],
  [0x1facc, 0x1facc], [0x1fadd, 0x1fadd], [0x1faeb, 0x1faeb], [0x1faf9, 0x1fafa], [0x20000, 0x2fffd],
  [0x30000, 0x3fffd], [0xe0100, 0xe01ef],
];

const hex = value => `0x${value.toString(16)}`;

export const COLLECT_ANCHOR = 'static int\nmd_collect_marks(MD_CTX* ctx, const MD_LINE* lines, MD_SIZE n_lines, int table_mode)\n{';
const HELPER = `/* ${MARKER}
 * CJK punctuation beside a delimiter counts as a letter, and Latin punctuation
 * inside it may touch a CJK character outside. Text without CJK is unchanged. */
#if !defined MD4C_USE_UTF8
    #error "The Clawket emphasis patch covers the UTF-8 build of md4c only."
#endif

static int
md_is_cjk(unsigned codepoint)
{
    static const unsigned CJK_MAP[][2] = {
${CJK_RANGES.map(([start, end]) => `        { ${hex(start)}, ${hex(end)} }`).join(',\n')}
    };
    int beg = 0;
    int end = (int) SIZEOF_ARRAY(CJK_MAP) - 1;

    while(beg <= end) {
        int mid = (beg + end) / 2;

        if(codepoint < CJK_MAP[mid][0])
            end = mid - 1;
        else if(codepoint > CJK_MAP[mid][1])
            beg = mid + 1;
        else
            return TRUE;
    }
    return FALSE;
}

static unsigned
md_delimiter_flags(MD_CTX* ctx, const MD_LINE* line, OFF beg, OFF end)
{
    int before_space = (beg == line->beg  ||  ISUNICODEWHITESPACEBEFORE(beg));
    int after_space = (end == line->end  ||  ISUNICODEWHITESPACE(end));
    int before_punct = (!before_space  &&  ISUNICODEPUNCTBEFORE(beg));
    int after_punct = (!after_space  &&  ISUNICODEPUNCT(end));
    int before_cjk = (!before_space  &&  md_is_cjk(md_decode_utf8_before__(ctx, beg)));
    int after_cjk = (!after_space  &&  md_is_cjk(md_decode_utf8__(STR(end), ctx->size - end, NULL)));
    int can_open = !after_space  &&  (!after_punct  ||  after_cjk  ||  before_space  ||  before_punct  ||  before_cjk);
    int can_close = !before_space  &&  (!before_punct  ||  before_cjk  ||  after_space  ||  after_punct  ||  after_cjk);
    unsigned flags = 0;

    /* Intra-word underscore doesn't have special meaning. */
    if(CH(beg) == _T('_')  &&  can_open  &&  can_close) {
        can_open = before_punct;
        can_close = after_punct;
    }
    if(can_open)
        flags |= MD_MARK_POTENTIAL_OPENER;
    if(can_close)
        flags |= MD_MARK_POTENTIAL_CLOSER;
    return flags;
}

/* A bare address may follow CJK text or any non-ASCII punctuation. */
static int
md_address_may_begin(MD_CTX* ctx, OFF beg)
{
    return !ISASCII(beg-1)  &&  (ISUNICODEPUNCTBEFORE(beg)  ||  md_is_cjk(md_decode_utf8_before__(ctx, beg)));
}

/* It ends at CJK punctuation, a curly quote, a long dash or an ellipsis. Others,
 * such as an en dash, may be part of the address. */
static int
md_address_may_end(MD_CTX* ctx, OFF end)
{
    unsigned codepoint;

    if(ISASCII(end)  ||  !ISUNICODEPUNCT(end))
        return FALSE;
    codepoint = md_decode_utf8__(STR(end), ctx->size - end, NULL);
    return md_is_cjk(codepoint)  ||  codepoint == 0x2014  ||  codepoint == 0x2026  ||
            (0x2018 <= codepoint  &&  codepoint <= 0x201d);
}

`;

export const EMPHASIS_ANCHOR = `                OFF tmp = off+1;
                int left_level;     /* What precedes: 0 = whitespace; 1 = punctuation; 2 = other char. */
                int right_level;    /* What follows: 0 = whitespace; 1 = punctuation; 2 = other char. */

                while(tmp < line->end  &&  CH(tmp) == ch)
                    tmp++;

                if(off == line->beg  ||  ISUNICODEWHITESPACEBEFORE(off))
                    left_level = 0;
                else if(ISUNICODEPUNCTBEFORE(off))
                    left_level = 1;
                else
                    left_level = 2;

                if(tmp == line->end  ||  ISUNICODEWHITESPACE(tmp))
                    right_level = 0;
                else if(ISUNICODEPUNCT(tmp))
                    right_level = 1;
                else
                    right_level = 2;

                /* Intra-word underscore doesn't have special meaning. */
                if(ch == _T('_')  &&  left_level == 2  &&  right_level == 2) {
                    left_level = 0;
                    right_level = 0;
                }

                if(left_level != 0  ||  right_level != 0) {
                    unsigned flags = 0;

                    if(left_level > 0  &&  left_level >= right_level)
                        flags |= MD_MARK_POTENTIAL_CLOSER;
                    if(right_level > 0  &&  right_level >= left_level)
                        flags |= MD_MARK_POTENTIAL_OPENER;
                    if(flags`;
const EMPHASIS_PATCH = `                OFF tmp = off+1;
                unsigned flags;

                while(tmp < line->end  &&  CH(tmp) == ch)
                    tmp++;

                flags = md_delimiter_flags(ctx, line, off, tmp);
                if(flags != 0) {
                    if(flags`;

export const STRIKE_ANCHOR = `                } else if(tmp - off <= 2  &&  (ctx->parser.flags & MD_FLAG_STRIKETHROUGH)) {
                    /* Strikethrough: standard GFM left/right-flanking rules. */
                    unsigned flags = MD_MARK_POTENTIAL_OPENER | MD_MARK_POTENTIAL_CLOSER;

                    if(off > line->beg  &&  !ISUNICODEWHITESPACEBEFORE(off)  &&  !ISUNICODEPUNCTBEFORE(off))
                        flags &= ~MD_MARK_POTENTIAL_OPENER;
                    if(tmp < line->end  &&  !ISUNICODEWHITESPACE(tmp)  &&  !ISUNICODEPUNCT(tmp))
                        flags &= ~MD_MARK_POTENTIAL_CLOSER;
                    if(flags != 0)`;
const STRIKE_PATCH = `                } else if(tmp - off == 2  &&  (ctx->parser.flags & MD_FLAG_STRIKETHROUGH)) {
                    /* Strikethrough: the emphasis rule. A single tilde is a range. */
                    unsigned flags = md_delimiter_flags(ctx, line, off, tmp);

                    if(flags != 0)`;

export const WWW_ANCHOR = '(off-3 == line->beg || ISUNICODEWHITESPACEBEFORE(off-3) || ISUNICODEPUNCTBEFORE(off-3)))';
const WWW_PATCH = '(off-3 == line->beg || ISUNICODEWHITESPACEBEFORE(off-3) || ISUNICODEPUNCTBEFORE(off-3) || md_address_may_begin(ctx, off-3)))';

export const ADDRESS_BEGIN_ANCHOR = 'if(beg > line_beg  &&  !ISUNICODEWHITESPACEBEFORE(beg)  &&  !ISANYOF(beg-1, _T("({["))) {';
const ADDRESS_BEGIN_PATCH = 'if(beg > line_beg  &&  !ISUNICODEWHITESPACEBEFORE(beg)  &&  !ISANYOF(beg-1, _T("({["))  &&  !md_address_may_begin(ctx, beg)) {';

export const ADDRESS_END_ANCHOR = 'if(end < line_end  &&  !ISUNICODEWHITESPACE(end)  &&  !ISANYOF(end, _T(")}].!?,;"))) {';
const ADDRESS_END_PATCH = 'if(end < line_end  &&  !ISUNICODEWHITESPACE(end)  &&  !ISANYOF(end, _T(")}].!?,;"))  &&  !md_address_may_end(ctx, end)) {';

export const LABEL_ANCHOR = `        md_analyze_link_contents(ctx, lines, n_lines, opener_index+1, closer_index);

        /* If the link text`;
const LABEL_PATCH = `        md_analyze_link_contents(ctx, lines, n_lines, opener_index+1, closer_index);

        /* A link's own label never holds a second link. */
        for(int i = opener_index + 1; i < closer_index; i++) {
            MD_MARK* nested = &ctx->marks[i];

            if((nested->flags & MD_MARK_RESOLVED)  &&  (nested->flags & MD_MARK_OPENER)  &&  ISANYOF_(nested->ch, _T("@:."))) {
                MD_MARK* nested_end = &ctx->marks[nested->next];

                nested->ch = nested_end->ch = _T('D');
                nested->flags &= ~MD_MARK_RESOLVED;
                nested_end->flags &= ~MD_MARK_RESOLVED;
            }
        }

        /* If the link text`;

const REPLACEMENTS = [
  [COLLECT_ANCHOR, HELPER + COLLECT_ANCHOR],
  [EMPHASIS_ANCHOR, EMPHASIS_PATCH],
  [STRIKE_ANCHOR, STRIKE_PATCH],
  [WWW_ANCHOR, WWW_PATCH],
  [ADDRESS_BEGIN_ANCHOR, ADDRESS_BEGIN_PATCH],
  [ADDRESS_END_ANCHOR, ADDRESS_END_PATCH],
  [LABEL_ANCHOR, LABEL_PATCH],
];

const count = (source, text) => source.split(text).length - 1;

export function patchCjkEmphasis(source) {
  if (typeof source !== 'string' || !source.trim()) throw new Error('md4c source is empty or malformed.');
  if (source.includes(MARKER)) {
    if (REPLACEMENTS.some(([anchor, patched]) =>
      count(source, patched) !== 1 || (!patched.includes(anchor) && source.includes(anchor)))) {
      throw new Error('md4c source holds a partial or outdated Clawket patch. Reinstall mobile dependencies.');
    }
    return source;
  }
  if (REPLACEMENTS.some(([anchor]) => count(source, anchor) !== 1)) {
    throw new Error('md4c source does not match the reviewed react-native-enriched-markdown 1.0.2 source.');
  }
  return REPLACEMENTS.reduce((text, [anchor, patched]) => text.replace(anchor, () => patched), source);
}

export const MD4C_SOURCE = 'node_modules/react-native-enriched-markdown/cpp/md4c/md4c.c';

export function applyCjkEmphasisPatch(mobileRoot) {
  const candidates = [path.join(mobileRoot, MD4C_SOURCE), path.resolve(mobileRoot, '../..', MD4C_SOURCE)];
  const files = [...new Set(candidates.filter(fs.existsSync).map(file => fs.realpathSync(file)))];
  if (!files.length) throw new Error(`md4c source is missing: ${MD4C_SOURCE}. Install mobile dependencies first.`);
  const validated = files.map(file => ({ file, patched: patchCjkEmphasis(fs.readFileSync(file, 'utf8')) }));
  for (const { file, patched } of validated) fs.writeFileSync(file, patched);
  return validated.length;
}

const scriptPath = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  const patched = applyCjkEmphasisPatch(process.env.CLAWKET_MOBILE_ROOT || path.resolve(path.dirname(scriptPath), '..'));
  console.log(`Verified enriched-markdown CJK emphasis patch: ${patched} source file(s).`);
}
