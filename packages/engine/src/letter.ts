import { createHmac } from 'node:crypto';
import { agentFace, speaker, type Ask, type News, type Params, type PushReg, type Text } from '@clawket/inbox';
import { noticeWords } from '@clawket/inbox/notice-words';
import { fromBase64Url, seal, toBase64Url } from '@clawket/link';
import { NOTICE_CHARS } from '@clawket/link/limits';
import { isJson } from './store/files';

export type Registration = Extract<PushReg, { on: true }>;
export type Reply = { name: 'answer'; params: Omit<Params<'answer'>, 'nonce' | 'key' | 'id'> };
export interface Detail {
  ask?: Ask;
  canReply: boolean;
}
type Button = { id: string; name: string };
type Word = (text?: Text) => string;
export interface Letter {
  v: 1; at: number; ks: string[]; k?: string; n?: string;
  t: string; s?: string; b: string; acts?: Button[]; say?: string;
  /** The phone shows it even while the app is in front, and tells the app that it came. */
  test?: true;
}

const encoded = (value: unknown, bytes: number): value is string =>
  typeof value === 'string' && value.length < 64 && fromBase64Url(value)?.length === bytes;

/** Copies only known fields. The computer never guesses an iOS environment. */
export function registration(input: unknown): Registration | undefined {
  if (!isJson(input)) return;
  const { on, platform, env, token, key, kid, need, done, body, lang, agents } = input;
  if (on !== true || typeof token !== 'string' || !encoded(key, 32) || !encoded(kid, 8) ||
    typeof need !== 'boolean' || typeof done !== 'boolean' || typeof body !== 'boolean' || typeof lang !== 'string' || lang.length > 80 ||
    (agents !== undefined && (!Array.isArray(agents) || agents.length > 100 || !agents.every(id => typeof id === 'string' && id.length <= 100)))) return;
  const common = { on: true, key, kid, token, lang, need, done, body, ...(agents && { agents }) } as const;
  if (platform === 'ios' && (env === 'sandbox' || env === 'production') && /^[0-9a-f]{64,200}$/.test(token)) return { ...common, platform, env };
  if (platform === 'android' && /^[\w:-]{100,400}$/.test(token)) return { ...common, platform };
}

function question(ask: Ask, word: Word): Pick<Letter, 'b' | 'acts' | 'say'> {
  const phrase = (say: string) => word({ say });
  if (ask.type === 'approval') {
    const b = [word(ask.title), word(ask.why), ask.where, ask.detail].filter(Boolean).join('\n');
    if (!b.trim() || b.length > 240 || b.split('\n').length > 5) return { b: phrase('notify.openFull') };
    const acts: Button[] = [];
    if (ask.picks.includes('once')) acts.push({ id: 'yes', name: phrase(ask.kind === 'plan' ? 'notify.doPlan' : 'notify.allowOnce') });
    if (ask.picks.includes('deny')) acts.push({ id: 'no', name: phrase(ask.kind === 'plan' ? 'notify.dontPlan' : 'notify.deny') });
    return { b, acts };
  }
  if (ask.fields.length !== 1 || ask.fields[0].multi) return { b: phrase('notify.openToAnswer') };
  const field = ask.fields[0];
  const b = [word(ask.message), word(field.title), word(field.hint)].filter(Boolean).join('\n');
  const acts = field.options.map(({ label }, i) => ({ id: 'o' + i, name: word(label) }));
  if (!b.trim() || b.length > 240 || acts.length > 3 || acts.some(a => !a.name || a.name.length > 40) || field.options.some(o => o.description)) {
    return { b: phrase('notify.openToAnswer') };
  }
  return { b, acts, ...(field.custom && { say: phrase(acts.length ? 'notify.writeOther' : 'notify.reply') }) };
}

/** Reuse the exact currently offered choices. No lock-screen button grants lasting rights. */
export function reply(ask: Ask, doWhat: string, text?: string): Reply | undefined {
  if (ask.type === 'approval') {
    const pick = doWhat === 'yes' ? 'once' : doWhat === 'no' ? 'deny' : undefined;
    if (pick && ask.picks.includes(pick)) return { name: 'answer', params: { pick } };
  } else if (ask.fields.length === 1 && !ask.fields[0].multi) {
    const field = ask.fields[0];
    const value = doWhat === 'say' && field.custom ? text : /^o[0-2]$/.test(doWhat) ? field.options[Number(doWhat.slice(1))]?.id : undefined;
    if (value) return { name: 'answer', params: { answers: { [field.id]: [value] } } };
  }
}

export function letter(reg: Registration, news: News[], detail: Detail, at: number): Letter {
  const word = noticeWords(reg.lang);
  const { item, id, kind } = news[0];
  const need = kind === 'need';
  const who = speaker(item);
  const agent = word(agentFace(item.agent).name);
  const ks = news.slice(0, 30).map(n => n.item.key);
  const isMixed = who === undefined && news.some(n => n.item.agent !== item.agent);
  const t = who ?? word(isMixed ? { say: 'notify.work' } : { say: need ? 'notify.waiting' : 'notify.finished', with: { agent } });
  if (news.length > 1) {
    return { v: 1, at, ks, t, b: word({ say: need ? 'notify.turnMany' : 'notify.doneMany', with: { count: news.length } }) };
  }
  const wordless = who === undefined ? '' : word({ say: need ? 'notify.asks' : 'notify.message' });
  const base: Letter = { v: 1, at, ks, t, k: item.key, n: id, b: wordless };
  if (!reg.body) return base;
  const { ask, canReply } = detail;
  const body = ask ? question(ask, word) : {
    b: word(item.need ?? item.line),
    ...(!item.ask && { say: word({ say: 'notify.reply' }) }),
  };
  // A picture alone has no words, and is a message all the same.
  return { ...base, ...(!item.main && { s: word(item.title) }), ...(canReply && body), b: body.b || wordless };
}

interface Way {
  loud: boolean;
  sound: boolean;
  /** In seconds. */
  keep: number;
  badge?: number;
}

export function parcel(reg: Registration, msg: Letter | { v: 1; at: number; keep: string[] }, group: string, { badge, keep, loud, sound }: Way) {
  const { token, platform, env, kid } = reg;
  const key = fromBase64Url(reg.key)!;
  const pack = (value: object) => toBase64Url(seal({ key, kid }, 'down', value));
  const tag = (name: string) => createHmac('sha256', key).update(name).digest('hex').slice(0, 32);
  let c = pack(msg);
  if (c.length > NOTICE_CHARS && 'b' in msg) {
    const { acts: _acts, say: _say, ...withoutButtons } = msg;
    const shortened = { ...withoutButtons, b: noticeWords(reg.lang)({ say: 'notify.openFull' }) };
    c = pack(shortened);
    if (c.length > NOTICE_CHARS) c = pack({ v: 1, at: msg.at, t: msg.t, b: shortened.b, ks: [] });
  }
  if (c.length > NOTICE_CHARS) return;
  return {
    platform, ...(platform === 'ios' && { env }), token, kid, c, badge, sound, loud,
    thread: tag('thread-' + group), same: tag('same-' + group), keep, tidy: 'keep' in msg,
  };
}

export type Parcel = NonNullable<ReturnType<typeof parcel>>;
export type Result = { to: 'sent' | 'refused' | 'gone' | 'retry'; after?: number };
