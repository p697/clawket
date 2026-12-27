import type { AgentId, Conv, Host, Item, Me, Place, Seat, Turn } from '@clawket/inbox';
import { type ItemName, type SceneLanguage, type Words, WORDS } from './words';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export interface Scene {
  host: Host;
  me: Me;
  items: Item[];
  convs: Record<string, Conv>;
  /** Older turns, by key, that a cursor leads to. */
  older: Record<string, Turn[]>;
  answer: string | ((item: Item, text: string) => string);
  /** Rows from before the window of the list, which `list` pages. */
  before?: Item[];
}
/** `day` is an ordinary one. `strange` holds what a newer or a hostile source may send. `empty` has nothing yet. */
export const SCENES = ['day', 'strange', 'empty'] as const;
export type SceneName = (typeof SCENES)[number];

const seat = (id: AgentId, name: string, place: Seat['place'], more: Partial<Seat> = {}): Seat => ({
  id, name, place, note: { say: 'seat.online' }, state: 'ready', takes: { images: true, files: true }, may: [], models: 'each', ...more,
});

const conv = (item: Item, turns: Turn[], now: number, more: Partial<Conv> = {}): Conv => ({
  key: item.key, item, turns, asks: [], route: { how: 'send' }, queued: [], unsure: [], asOf: now, ...more,
});

function day(words: Words, now: number): Scene {
  const { places, items: texts } = words;
  const project = (id: 'cafe' | 'trip' | 'read' | 'bird'): Place =>
    ({
      kind: 'project', id, name: places[id], ...(id !== 'read' && { icon: `pic/${id}` }), ...((id === 'cafe' || id === 'trip') && { repo: `repo/${id}` }),
    });
  const person = (id: 'aide' | 'keeper'): Place => ({ kind: 'person', id, name: places[id], ...(id === 'aide' && { icon: 'pic/aide' }) });
  const row = (name: ItemName, agent: AgentId, place: Place, state: Item['state'], ago: number, more: Partial<Item> = {}): Item => ({
    key: `${agent}:${name}`, agent, place, state, title: texts[name][0], line: texts[name][1], at: now - ago,
    pinned: false, unread: false, mine: state === 'ask' || state === 'allow' || state === 'stuck', ...more,
  });
  const items = [
    row('home', 'claude-code', project('cafe'), 'ask', 4 * MINUTE, { unread: true, opens: 'Claude' }),
    row('route', 'codex', project('trip'), 'ask', 18 * MINUTE),
    row('deploy', 'claude-code', project('cafe'), 'allow', 31 * MINUTE),
    row('map', 'codex', project('bird'), 'stuck', 2 * HOUR),
    row('notes', 'claude-code', project('read'), 'run', 2 * MINUTE, { queued: 1 }),
    row('week', 'codex', { kind: 'none' }, 'done', 3 * HOUR, { unread: true }),
    row('logo', 'claude-code', project('cafe'), 'done', 5 * HOUR),
    row('pack', 'claude-code', project('trip'), 'idle', DAY + 2 * HOUR, { pinned: true }),
    row('main', 'openclaw', person('aide'), 'done', 50 * MINUTE, { unread: true, main: true, via: { id: 'telegram', name: 'Telegram' } }),
    row('group', 'openclaw', person('keeper'), 'idle', 6 * HOUR, { via: { id: 'slack', name: 'Slack' } }),
    row('cron', 'openclaw', person('keeper'), 'idle', 7 * HOUR, { job: true }),
    row('birds', 'codex', project('bird'), 'idle', DAY + 5 * HOUR),
    row('poem', 'claude-code', { kind: 'none' }, 'idle', 3 * DAY),
  ];
  const convs: Record<string, Conv> = {};
  for (const item of items) {
    const [title, line] = [item.title as string, item.line as string];
    convs[item.key] = conv(item, [{
      id: `${item.key}/1`, me: { text: title, at: item.at - 2 * MINUTE }, reply: [{ id: `${item.key}/2`, text: line, at: item.at }],
    }], now);
  }
  const put = (key: string, turns: Turn[], more: Partial<Conv> = {}) =>
    Object.assign(convs, { [key]: conv(items.find((item) => item.key === key)!, turns, now, more) });
  const [first, second, third] = [3 * HOUR, 12 * MINUTE, 9 * MINUTE];
  put('claude-code:home', words.home.map(([me, reply], index) => {
    const at = now - [first, second, third][index]!;
    return { id: `home/${index}`, me: { text: me, at }, reply: [{ id: `home/${index}r`, text: index === words.home.length - 1 ? `${reply}\n${texts.home[1]}` : reply, at: at + (index === 2 ? 5 : 1) * MINUTE }] };
  }), { cursor: 'older', live: undefined });
  put('claude-code:notes', [{ id: 'notes/1', me: { text: texts.notes[0], at: now - 3 * MINUTE }, reply: [] }],
    { live: { runId: 'run', text: '', startedAt: now - 95_000, doing: { say: 'doing.read' }, steps: 4, said: [] } });
  const [asker, question, helper, offer] = words.group;
  put('openclaw:group', [
    { id: 'group/1', me: { text: question, at: now - 6.2 * HOUR, from: asker }, reply: [] },
    { id: 'group/2', me: { text: offer, at: now - 6.1 * HOUR, from: helper }, reply: [{ id: 'group/2r', text: texts.group[1], at: now - 6 * HOUR }] },
  ]);
  const older = Array.from({ length: 3 }, (_, index): Turn => ({
    id: `older/${index}`, me: { text: texts.logo[0], at: now - 2 * DAY + index * HOUR },
    reply: [{ id: `older/${index}r`, text: texts.logo[1], at: now - 2 * DAY + index * HOUR + MINUTE }],
  }));
  return {
    host: {
      name: 'Studio', os: 'mac', version: '4.0.0', since: now - 3 * DAY, onboarded: true, ready: true,
      agents: [
        seat('claude-code', 'Claude Code', 'project', {
          may: ['rename'],
          quota: [
            { id: 'hours', label: { say: 'quota.hours', with: { count: 5 } }, left: 64, resets: now + 2 * HOUR, asOf: now - 4 * MINUTE },
            { id: 'week', label: { say: 'quota.week' }, left: 81, resets: now + 3 * DAY, asOf: now - 4 * MINUTE },
          ],
        }),
        seat('codex', 'Codex', 'project', {
          may: ['rename', 'archive'], account: 'one', quota: [{ id: 'week', label: { say: 'quota.week' }, left: 14, resets: now + 2 * DAY }],
        }),
        seat('openclaw', 'OpenClaw', 'person', { models: 'shared' }),
      ],
      can: { conv: true, create: true, find: true, list: true, quota: true, official: true, archive: true }, devices: [],
    },
    me: { id: 'here', owner: true, write: true },
    items, convs, older: { 'claude-code:home': older }, answer: words.answer,
  };
}

/** A key, code, state, field or Agent this page has never heard of, and text that tries to be more than text. */
function strange(scene: Scene, now: number): Scene {
  const base = scene.items[0]!;
  const place: Place = { kind: 'project', id: 'x', name: '../../<b>x</b>', icon: 'pic/none' };
  const odd = [
    { ...base, key: 'newcomer:1', agent: 'newcomer', state: 'dreaming', title: '<img src=x onerror=alert(1)>', line: { say: 'state.dreaming' }, place },
    { ...base, key: 'newcomer:2', agent: 'constructor', state: 'stuck', title: { say: 'nowhere.to.be.found' }, line: '', future: { deep: [1, 2] } },
    { ...base, key: 'newcomer:3', title: 'x'.repeat(400), line: 'https://example.invalid/'.padEnd(500, 'y'), place: { ...place, name: 'z'.repeat(200) } },
    { ...base, key: 'newcomer:4', title: 'العربية with English and עברית', line: '‮reversed‬ ​', at: now + DAY },
    { ...base, key: 'newcomer:5', title: '', line: { say: 'state.__proto__', with: { count: 3 } }, place: { kind: 'none' }, at: 0 },
  ] as unknown as Item[];
  const convs = Object.fromEntries(odd.map((item) => [item.key, conv(item, [
    { id: 'a', me: { text: '<script>document.title = "taken"</script>', at: item.at, from: { say: 'name.nobody' } }, reply: [] },
    { id: 'b', reply: [{ id: 'c', text: 'q'.repeat(900), failed: true }, { id: 'd', text: '' }], note: { say: 'note.from.the.future' } },
  ], now, { live: { runId: 'r', text: '', startedAt: now, doing: { say: 'doing.somersaults' }, steps: 1, said: [] } })]));
  return { ...scene, items: odd, convs, older: {} };
}

export function sceneOf(name: SceneName, language: SceneLanguage, now = Date.now()): Scene {
  const scene = day(WORDS[language], now);
  if (name === 'strange') return strange(scene, now);
  return name === 'empty' ? { ...scene, items: [], convs: {}, older: {} } : scene;
}
