// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { chatName, newChatChoices, recipientName } from '../src/inbox';
import type { Agent, Thread, Workspace } from '../src/model';
import { Welcome } from '../src/ui';

const link = vi.hoisted(() => ({
  state: {} as Workspace, tick: 0, offline: false, api: vi.fn(), refresh: vi.fn(),
}));
vi.mock('../src/client', async (original) => ({
  ...(await original<typeof import('../src/client')>()),
  useConnection: () => link,
}));
// Keep history, reads and the composer out of a test about choosing a target.
vi.mock('../src/conversation', async (original) => {
  const view = await original<typeof import('../src/conversation')>();
  return {
    ...view,
    Conversation: ({ thread, ordinal, switchChat }: { thread: Thread; ordinal?: number; switchChat?: () => void }) => (
      <>
        <view.ChatTitle heading title={thread.title} ordinal={ordinal} />
        {thread.direct === 'main' && <button className="others" onClick={switchChat}>其他会话</button>}
      </>
    ),
  };
});

const a: Agent = {
  id: 'pi:a', backend: 'pi', project: '/private/a/海报', label: 'Pi',
  connected: true, installed: true, create: true, images: false, sessions: [], projects: [], epoch: 3,
};
const b: Agent = { ...a, id: 'pi:b', project: 'C:\\private\\b\\海报', epoch: 8 };
const codex: Agent = {
  ...a, id: 'codex', backend: 'codex', label: 'Codex', project: undefined,
  projects: [{ id: 'print', name: '印刷', available: true }],
};
const current: Agent = {
  ...codex,
  sessions: ['出行', '预算'].map((title) => ({
    title, id: 'codex', key: title, preview: '', active: false, updated: 1, mode: 'send',
  })),
};
let root: Root;
const get = (selector: string) => document.querySelector<HTMLButtonElement>(selector);
const click = async (selector: string) => act(async () => {
  const button = get(selector);
  if (!button || button.disabled) throw Error('Unavailable ' + selector);
  button.click();
});
const render = async (agents: Agent[], options: Partial<Workspace> = {}) => act(async () => {
  link.state = { agents, machine: '电脑', local: true, write: true, version: ++link.tick, grants: [], ...options };
  link.refresh.mockResolvedValue(link.state);
  root.render(<Welcome />);
});
const items = () => Array.from(document.querySelectorAll('dialog .choice bdi'), (el) => el.textContent);
const search = async (term: string, selector = '.roster input[type=search]') => act(async () => {
  const field = document.querySelector<HTMLInputElement>(selector)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, term);
  field.dispatchEvent(new Event('input', { bubbles: true }));
});

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true; },
    close(this: HTMLDialogElement) { this.open = false; },
  });
  HTMLElement.prototype.scrollTo = vi.fn();
  link.api.mockReset().mockResolvedValue({ id: b.id, key: 'new' });
  link.refresh.mockReset();
  link.offline = false;
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it('keeps the visible folder only, numbers by roster and excludes unavailable or peer connections', () => {
  expect(chatName(a, [a], '电脑').label).toBe('Pi · 海报');
  const rows = [b, { ...a, create: false }];
  expect(chatName(b, rows, '电脑').label).toBe('Pi · 海报 2');
  const spaced = { ...b, project: '  海报  ' };
  expect(chatName(spaced, [a, spaced], '电脑').label).toBe('Pi · 海报 2');
  expect(newChatChoices([...rows, { ...a, machine: '其他' }, { ...a, remoteGroup: 'x' },
    { ...a, issue: 'unavailable' }, { ...a, connected: false }, { ...a, reconnecting: true }])).toEqual([b]);
});

it('keeps equal labels in the same order on refresh and creates only in the chosen connection', async () => {
  await render([b, a]);
  expect(get('.conversation .firstStep')?.textContent).toContain('还没有对话');
  expect(document.body.textContent).not.toContain('选择一条对话');
  await click('.composeButton');
  expect(items()).toEqual(['Pi · 海报 1', 'Pi · 海报 2']);
  await render([a, b]);
  expect(items()).toEqual(['Pi · 海报 1', 'Pi · 海报 2']);
  expect(link.api).not.toHaveBeenCalled();
  await click('dialog .choice + .choice');
  expect(link.api).toHaveBeenCalledExactlyOnceWith('create', { id: b.id, epoch: 8, projectId: undefined });
});

async function connectFirst(agent: Agent, inventory = [agent]) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('prefers-reduced-motion') }));
  const id = agent.backend;
  await render([{ ...agent, id, project: undefined, connected: false, create: false, sessions: [], projects: [] }]);
  link.api.mockResolvedValueOnce({ id: agent.id });
  link.refresh.mockResolvedValueOnce({ ...link.state, agents: inventory });
  await click('.setup .localDevices button.choice');
  await render(inventory);
  expect(link.api).toHaveBeenCalledExactlyOnceWith('start', { id });
}

const claude: Agent = { ...codex, backend: 'claude-code', id: 'claude-code', label: 'Claude Code', projects: [] };

it.each([{ agent: claude, name: 'Claude Code' }, { agent: a, name: 'Pi · 海报' }])(
  'lands on the first recipient and waits for an explicit start for $name',
  async ({ agent, name }) => {
    await connectFirst(agent);
    expect(get('dialog')).toBeNull();
    expect(document.activeElement?.tagName).toBe('H2');
    expect(document.activeElement?.textContent).toBe(name);
    const start = '.conversation .firstStep button.primary';
    expect(get(start)?.getAttribute('aria-label')).toBe('开始新对话 · ' + name);
    get(start)!.focus();
    await render([agent]);
    expect(document.activeElement).toBe(get(start));
    const chat = { ...current.sessions[0], id: agent.id, key: 'new' };
    link.api.mockResolvedValueOnce(chat);
    link.refresh.mockResolvedValueOnce({ ...link.state, agents: [{ ...agent, sessions: [chat] }] });
    await click(start);
    expect(link.api).toHaveBeenCalledTimes(2);
    expect(link.api).toHaveBeenLastCalledWith('create', { id: agent.id, epoch: agent.epoch, projectId: undefined });
  },
);

it('keeps projects on first connection and lets the owner add another Agent directly', async () => {
  await connectFirst(codex);
  expect(get('dialog')?.textContent).toContain('印刷');
  expect(get('dialog .changeAgent')).toBeNull();
  await click('dialog .connectAnother');
  expect(get('dialog')?.getAttribute('aria-label')).toBe('设备与连接');
  expect(link.api).toHaveBeenCalledTimes(1);
});

const alternatives: Agent[] = [
  a,
  { ...claude, id: 'openclaw', backend: 'openclaw', label: 'OpenClaw', connected: false, create: false },
  { ...claude, id: 'hermes', backend: 'hermes', label: 'Hermes',
    sessions: [{ ...current.sessions[0], id: 'hermes', direct: 'main', title: '主对话' }] },
];
it.each(alternatives)('lets a project choice return to an alternative $backend', async (other) => {
  await render([codex, other]);
  await click('.composeButton');
  const agent = Array.from(document.querySelectorAll('dialog .choice bdi')).find((el) => el.textContent === 'Codex');
  expect(agent).toBeDefined();
  await act(async () => agent!.closest('button')!.click());
  expect(get('dialog')?.textContent).toContain('印刷');
  expect(get('dialog .connectAnother')).toBeNull();
  await click('dialog .changeAgent');
  expect(document.querySelectorAll('dialog .choice')).toHaveLength(2);
  expect(link.api).not.toHaveBeenCalled();
});

it('keeps the picker when another Agent appears during connection', async () => {
  await connectFirst(claude, [claude, a]);
  expect(items()).toEqual(['Claude Code', 'Pi · 海报']);
});

it('opens existing history on the first connection', async () => {
  await connectFirst(current);
  expect(get('dialog')).toBeNull();
  expect(get('#chat-title')?.textContent).toBe('出行');
});

it.each([
  { label: '印刷', selector: 'dialog button.choice:has(.projectCaption)', projectId: 'print' },
  { label: '在默认目录开始对话', selector: 'dialog button.choice', projectId: undefined },
])('shows progress only in the selected $label row until a retry', async ({ label, selector, projectId }) => {
  await render([current]);
  await click('.composeButton');
  let reject!: () => void;
  link.api.mockReturnValueOnce(new Promise((_, fail) => { reject = () => fail(new Error()); }));
  const selected = get(selector)!;
  expect(selected.textContent).toContain(label);
  selected.focus();
  await click(selector);
  expect(get('dialog button[aria-busy=true]')).toBe(selected);
  expect(document.querySelectorAll('dialog .spin')).toHaveLength(1);
  expect(get('dialog [role=status]')?.textContent).toContain('正在创建对话');
  expect(get('dialog .note')).toBeNull();
  expect(selected.matches(':disabled')).toBe(true);
  expect(link.api).toHaveBeenCalledExactlyOnceWith('create', { id: current.id, epoch: current.epoch, projectId });
  const close = get('dialog [aria-label="关闭"]')!;
  // jsdom ignores blur() on disabled controls. Use the enabled close
  // button to model the browser moving focus to the body.
  close.focus();
  if (!projectId) close.blur();
  expect(document.activeElement).toBe(projectId ? close : document.body);
  await act(async () => reject());
  expect(document.activeElement).toBe(projectId ? close : selected);
  expect(get('dialog [role=alert]')).not.toBeNull();
  expect(selected.matches(':disabled')).toBe(false);
  expect(get('dialog .spin')).toBeNull();
  expect(link.api).toHaveBeenCalledTimes(1);
  link.api.mockResolvedValueOnce(current.sessions[1]);
  await click(selector);
  expect(link.api).toHaveBeenCalledTimes(2);
  expect(get('dialog')).toBeNull();
  expect(get('#chat-title')?.textContent).toBe('预算');
});

it('does not focus creation again when the new conversation has not reached the roster yet', async () => {
  await render([current]);
  await click('.composeButton');
  let acknowledge!: () => void;
  link.api.mockReturnValueOnce(new Promise(resolve => {
    acknowledge = () => resolve({ id: current.id, key: 'not-yet-listed' });
  }));
  const selector = 'dialog button.choice:has(.projectCaption)';
  const selected = get(selector)!;
  selected.focus();
  await click(selector);
  const close = get('dialog [aria-label="关闭"]')!;
  close.focus();
  close.blur();
  expect(document.activeElement).toBe(document.body);
  await act(async () => acknowledge());
  expect(get('dialog [role=alert]')?.textContent).toContain('已创建');
  expect(document.activeElement).not.toBe(selected);
  expect(link.api).toHaveBeenCalledTimes(1);
});

it('drops an open project choice on loss of the writable computer grant', async () => {
  const visit = { local: false, computer: true, write: true };
  await render([current], visit);
  const original = get('#chat-title')?.textContent;
  expect(original).toBe('出行');
  await click('.composeButton');
  expect(get('dialog')?.textContent).not.toContain('默认目录');
  let finish!: () => void;
  link.api.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(current.sessions[1]); }));
  await click('dialog button.choice:has(.projectCaption)');
  expect(get('dialog .spin')).not.toBeNull();
  await render([current], { ...visit, write: false });
  expect(get('dialog')).toBeNull();
  expect(get('.composeButton')).toBeNull();
  await act(async () => finish());
  expect(get('#chat-title')?.textContent).toBe(original);
  expect(link.api).toHaveBeenCalledTimes(1);
});

it('offers no start for a first connection without permission to create', async () => {
  await connectFirst({ ...claude, create: false });
  expect(get('.firstStep button.primary, dialog')).toBeNull();
  expect(get('.firstStep')?.textContent).toContain('请先在原应用里开始对话');
});

it('leaves the current chat alone when filtering and offers only the exact unused target', async () => {
  await render([current, a, b]);
  await click('.agentFilters [aria-label="Pi · 海报 2"]');
  expect(get('#chat-title')?.textContent).toBe('出行');
  expect(get('.list')?.textContent).toBe('Pi · 海报 2开始新对话');
  expect(link.api).not.toHaveBeenCalled();
  await click('.list .firstStep button');
  expect(link.api).toHaveBeenCalledExactlyOnceWith('create', { id: b.id, epoch: 8, projectId: undefined });
});

it('keeps the number separate and the full screen-reader labels for long names and search', async () => {
  const project = 'MarketPosterSpringEditionWithIllustrations';
  const peer = { ...a, id: 'peer', machine: 'Studio' };
  await render([current, { ...b, project }, { ...a, project }, peer]);
  const name = 'Pi · ' + project + ' 2 · 电脑';
  await click(`.agentFilters [aria-label="${name}"]`);
  expect(get('.agentChip')?.getAttribute('aria-label')).toBe('清除 ' + name + ' 筛选');
  expect(get('.agentChip .number')?.textContent).toBe('2');
  expect(get('.agentChip .source')?.textContent).toContain('电脑');
  expect(get('.roster input')?.getAttribute('aria-label')).toBe('搜索对话、项目或草稿');
  await click('.composeButton');
  expect(items()).toContain(name);
  expect(link.api).not.toHaveBeenCalled();
});

it('keeps the same conversation number and a separate connection number on refresh and filtering', async () => {
  const second: Thread = {
    id: a.id, key: 'b', title: '周五排期', active: true, mode: 'send', updated: 9, preview: '邀请函',
  };
  const first: Thread = { ...second, key: 'a', active: false, mode: 'watch', updated: 7, preview: '报名表' };
  const other = { ...b, sessions: [{ ...first, id: b.id }] };
  await render([{ ...a, sessions: [second, first] }, other]);
  const row = '.entry[aria-current=true]';
  const check = () => {
    expect(get('#chat-title')?.textContent).toBe('周五排期 #2');
    expect(get(row + ' strong')?.textContent).toBe('周五排期 #2');
    expect(get(row + ' .recipient')?.title).toBe('Pi · 海报 1');
    expect(get(row + ' .chatLabel')?.title).toBe('周五排期 #2 · Pi · 海报 1');
  };
  check();
  await render([other, { ...a, sessions: [{ ...first, updated: 12 }, second] }]);
  check();
  await click('.filters button:nth-child(2)');
  expect(document.querySelectorAll('.entry')).toHaveLength(1);
  check();
  expect(link.api).not.toHaveBeenCalled();
});

it('finds visible connection and chat numbers independently without searching identifiers or paths', async () => {
  const first = { ...current.sessions[0], title: '周五排期', id: a.id, key: 'first', preview: '木雕' };
  const second = { ...first, key: 'second', preview: '陶瓷' };
  const peer = { ...first, id: b.id, preview: '绘画' };
  await render([{ ...b, sessions: [peer] }, { ...a, sessions: [second, first] }]);
  for (const query of ['Pi #2', 'pi · 海报 2', '海报 2', '海报 #2', 'Pi · 海报 #2']) {
    await search(query);
    expect(document.querySelectorAll('.entry')).toHaveLength(1);
    expect(get('.entry .preview')?.textContent).toBe('绘画');
    expect(get('.entry .recipient mark')?.textContent).toBeTruthy();
  }
  await search('周五排期 #2');
  expect(document.querySelectorAll('.entry')).toHaveLength(1);
  expect(get('.entry .preview')?.textContent).toBe('陶瓷');
  expect(get('.entry .chatLabel > span mark')?.textContent).toBe('#2');
  expect(get('.entry .recipient')?.title).toBe('Pi · 海报 1');
  for (const hidden of ['private', 'pi:b', 'second']) {
    await search(hidden);
    expect(get('.entry')).toBeNull();
  }
  expect(link.api).not.toHaveBeenCalled();
});

it('finds named OpenClaw recipients by name and product without renaming a task or indexing private keys', async () => {
  const main: Thread = { ...current.sessions[0], id: 'openclaw', key: 'agent:hidden:main',
    direct: 'main', title: 'Kite', openClawName: 'Kite' };
  const second: Thread = { ...main, key: 'agent:editor:day', title: '周末海报', openClawName: 'Bento', direct: 'other' };
  const other = { ...second, key: 'agent:editor:cron:x', openClawName: undefined, title: '普通记录' };
  const agent: Agent = { ...codex, id: main.id, backend: 'openclaw', sessions: [main, second, other] };
  expect(recipientName(main, agent)).toBe('Kite');
  expect(recipientName(second, agent)).toBe('Bento');
  expect(recipientName(other, agent)).toBe('OpenClaw');
  await render([agent]);
  await search('kite');
  expect(get('.entry .chatLabel')?.textContent).toBe('Kite');
  await search('OpenClaw');
  expect(document.querySelectorAll('.entry')).toHaveLength(2);
  expect(document.querySelectorAll('.entry .origin mark')).toHaveLength(2);
  await search('hidden');
  expect(get('.entry')).toBeNull();
  await search('bento');
  expect(get('.entry .chatLabel')?.textContent).toBe('周末海报');
  expect(get('.entry .origin mark')?.textContent).toBe('Bento');
  await click('.others');
  await search('Bento', 'dialog input[type=search]');
  expect(document.querySelectorAll('dialog .choice')).toHaveLength(1);
  expect(get('dialog .choice mark')?.textContent).toBe('Bento');
  await click('dialog .choice');
  expect(get('#chat-title')?.textContent).toBe('周末海报');
  expect(link.api).not.toHaveBeenCalled();
});

it('uses the same visible numbers in a direct contact’s other conversations and the search results', async () => {
  const main: Thread = { ...current.sessions[0], id: 'openclaw', key: 'main', title: 'OpenClaw', direct: 'main' };
  const first: Thread = { ...main, key: 'a', title: '布展检查', direct: 'other' };
  const second = { ...first, key: 'b', updated: 99 };
  await render([{ ...codex, id: main.id, backend: 'openclaw', sessions: [main, second, first] }]);
  await search('OpenClaw');
  expect(document.querySelectorAll('.entry')).toHaveLength(1);
  await search('布展检查 #2');
  expect(get('.entry .chatLabel')?.textContent).toBe('布展检查 #2');
  await click('.others');
  expect(get('dialog .choice .chatLabel')?.textContent).toBe('布展检查 #2');
  const reserved = get('.otherResults')?.style.minHeight;
  expect(reserved).toBeTruthy();
  await search('布展检查 #1', 'dialog input[type=search]');
  expect(document.querySelectorAll('dialog .choice')).toHaveLength(1);
  expect(get('.otherResults')?.style.minHeight).toBe(reserved);
  await click('dialog .choice');
  expect(get('#chat-title')?.textContent).toBe('布展检查 #1');
  expect(link.api).not.toHaveBeenCalled();
});

it('never infers hidden peers from the visible subset in a read-only browser', async () => {
  const visible = { ...current.sessions[0], id: b.id, key: 'private-b', selected: true };
  const guest = { ...b, project: undefined, create: false, sessions: [visible] };
  await render([guest, { ...current, sessions: [current.sessions[1]] }], { local: false, write: false });
  await search('Pi');
  expect(get('.entry .chatLabel')?.textContent).toBe(visible.title);
  for (const query of ['Pi #2', '出行 #1', '海报', 'private-b']) {
    await search(query);
    expect(get('.entry')).toBeNull();
  }
  expect(link.api).not.toHaveBeenCalled();
});

it.each([true, false])('never implies a duplicate outside a temporary grant with write=%s', async (write) => {
  const one = { ...current.sessions[0], key: 'b', title: '周五排期', selected: true };
  await render([{ ...current, sessions: [one] }], { local: false, computer: false, write });
  expect(get('#chat-title')?.textContent).toBe('周五排期');
  expect(get('.roster, .chatLabel > span')).toBeNull();
  expect(link.api).not.toHaveBeenCalled();
});

it('offers no direct creation for a status or search miss', async () => {
  await render([current, a]);
  await click('.agentFilters [aria-label="Pi"]');
  await click('.filters button:nth-child(2)');
  expect(get('.list .firstStep')).toBeNull();
  await click('.filters button:first-child');
  await search('市集');
  expect(get('.list .firstStep')).toBeNull();
  expect(get('.list')?.textContent).toContain('清除关键词');
  expect(link.api).not.toHaveBeenCalled();
});

it.each([true, false])('shows the matching part of the visible preview without splitting emoji, local=%s', async local => {
  const preview = '旧记录'.repeat(12) + '👩🏽‍💻河河河河河**摊位**\n确认';
  // A guest with just one conversation opens it directly, without a list.
  const agent = { ...current, sessions: [{ ...current.sessions[0], preview }, current.sessions[1]] };
  await render([agent], { local, computer: true, write: local });
  await search('摊位');
  expect(document.querySelectorAll('.entry')).toHaveLength(1);
  expect(get('.entry .preview mark')?.textContent).toBe('摊位');
  expect(get('.entry .preview')?.textContent).toBe('…👩🏽‍💻河河河河河摊位 确认');
  expect(link.api).not.toHaveBeenCalled();
});

it.each([
  { local: true, write: true },
  { local: false, write: true },
  { local: false, write: false },
])('shows the matched project, computer or Agent only when needed, local=$local write=$write', async access => {
  const name = '春季展览'.repeat(6) + '橘色海报';
  const agent = {
    ...current, projects: [], sessions: current.sessions.map((t, i) => ({
      ...t, selected: !i, project: { id: 'internal-' + i, name: '/private/' + (i ? name : '冬季画册'), available: true },
    })),
  };
  await render([agent], { ...access, machine: '南岸的电脑' });
  expect(get('.entry .origin')).toBeNull();
  await search('橘色海报');
  expect(get('.entry .chatLabel')?.textContent).toBe('预算');
  expect(get('.entry .origin')?.title).toBe(name);
  expect(get('.entry .origin')?.textContent).toBe('…展览春季展览橘色海报');
  expect(get('.entry .origin mark')?.textContent).toBe('橘色海报');
  for (const [query, hit] of [['冬季画册', '冬季画册'], ['画册 codex', '画册 Codex'], ['南岸', '南岸'], ['codex', 'Codex']]) {
    await search(query);
    expect(get('.entry .origin mark')?.textContent).toBe(hit);
    expect(get('.roster')?.innerHTML).not.toMatch(/private|internal-/);
  }
  for (const hidden of ['private', 'internal-0']) {
    await search(hidden);
    expect(get('.entry')).toBeNull();
  }
  await search('橘色海报');
  await render([current], access);
  expect(get('.entry')).toBeNull();
  await search('');
  expect(get('.entry .origin')).toBeNull();
  expect(link.api).not.toHaveBeenCalled();
});

it('preserves the full source preference without repeating a visible match', async () => {
  const session = { ...current.sessions[0], project: { id: 'sun', name: '日光', available: true } };
  await render([{ ...current, sessions: [session] }], {
    inbox: { order: 'standard', hideRuns: true, showSource: true },
  });
  await search('日光');
  expect(get('.entry .origin')?.textContent).toBe('日光 · 电脑');
  expect(get('.entry .origin mark')?.textContent).toBe('日光');
  await search('');
  expect(get('.entry .origin')?.textContent).toBe('日光 · 电脑');
  expect(get('.entry mark')).toBeNull();
});

it('retains a compact result when its title, number or preview already shows the hit', async () => {
  const session = {
    ...current.sessions[0], title: '海报', preview: '看一下日光图',
    project: { id: 'sun', name: '日光海报', available: true },
  };
  await render([{ ...current, sessions: [session, { ...session, key: 'second' }] }]);
  for (const term of ['日光', '海报', '海报 #2', 'Codex']) {
    await search(term);
    expect(get('.entry mark')).not.toBeNull();
    expect(get('.entry .origin')).toBeNull();
  }
});

it('preserves the hidden-run recovery action for an otherwise empty Codex list', async () => {
  const run = { ...current.sessions[0], title: '[OpenClaw conversation] 归档' };
  await render([{ ...codex, sessions: [run] }, a]);
  await click('.agentFilters [aria-label="Codex"]');
  expect(get('.list .firstStep')).toBeNull();
  expect(get('.list')?.textContent).toContain('查看已隐藏的运行记录（1）');
  expect(link.api).not.toHaveBeenCalled();
});

const east = { id: 'e'.repeat(32), name: '海报设计', available: true };
const west = { ...east, id: 'f'.repeat(32) };
const market = { ...east, id: 'a'.repeat(32), name: '夏季市集' };
const posters: Agent = {
  ...codex,
  projects: [west, market, east],
  sessions: [west, east, market].map((project, i) => ({
    ...current.sessions[0], key: String(i), title: ['西区招牌', '东区招牌', '邀请海报'][i],
    project, active: i === 1, preview: i === 1 ? '邀请' : '', updated: 5 - i,
  })),
};
const projectTexts = (selector = 'nav .projects') =>
  Array.from(document.querySelectorAll(selector + ' .projectCaption'), (el) => el.textContent);

it('clears just the project, preserving query, selected Agent, status and current chat', async () => {
  const claude: Agent = {
    ...codex, id: 'claude', backend: 'claude-code', projects: [market],
    sessions: [{ ...posters.sessions[2], id: 'claude', title: '邀请文案', active: true }],
  };
  await render([posters, claude]);
  expect(projectTexts()).toEqual(['海报设计 #1东区招牌', '海报设计 #2西区招牌', '夏季市集']);
  await click('nav .projects button:last-child');
  await click('.agentFilters [aria-label="Codex"]');
  await search('邀请');
  expect(get('.entry strong')?.textContent).toBe('邀请海报');
  await click('.filters button:nth-child(2)');
  expect(get('.entry')).toBeNull();
  expect(get('.scopeReset')?.getAttribute('aria-label')).toContain('夏季市集');
  await click('.scopeReset');
  expect(get('.scopeReset')).toBeNull();
  expect(get('.agentChip')?.textContent).toContain('Codex');
  expect(document.activeElement).toBe(get('.roster input'));
  expect(document.querySelector<HTMLInputElement>('.roster input')?.value).toBe('邀请');
  expect(get('.filters button[aria-pressed=true]')?.textContent).toContain('进行中');
  expect(document.querySelectorAll('.entry')).toHaveLength(1);
  expect(get('.entry strong')?.textContent).toBe('东区招牌');
  await click('nav .projects button:first-of-type');
  expect(get('.scopeReset')?.textContent).toBe('海报设计 #1');
  await click('.agentChip');
  expect(get('.scopeReset')).not.toBeNull();
  await click('nav .projects button[aria-pressed=true]');
  expect(document.querySelectorAll('.entry')).toHaveLength(2);
  expect(get('#chat-title')?.textContent).toBe('西区招牌');
  expect(link.api).not.toHaveBeenCalled();
});

it('finds a match outside the selected project without retyping or opening a chat', async () => {
  const other = {
    ...a,
    sessions: [{ ...current.sessions[0], id: a.id, title: '备货', preview: '蓝布在柜台' }],
  };
  await render([posters, other]);
  await click('nav .projects button:first-of-type');
  await click('.agentFilters [aria-label="Codex"]');
  await click('.filters button:nth-child(2)');
  await search(' 蓝布 ');
  expect(get('.entry')).toBeNull();
  expect(get('.list .empty button')?.textContent).toBe('在全部对话中搜索');
  await click('.list .empty button');
  expect(document.activeElement).toBe(get('.roster input'));
  expect(get('.roster input')?.value).toBe(' 蓝布 ');
  expect(get('.scopeReset, .agentChip')).toBeNull();
  expect(get('.filters button:first-child')?.getAttribute('aria-pressed')).toBe('true');
  expect(get('.entry strong')?.textContent).toBe('备货');
  expect(get('#chat-title')?.textContent).toBe('西区招牌');
  await click('nav .projects button:last-child');
  await click('nav > button:first-of-type');
  expect(get('.roster input')?.value).toBe(' 蓝布 ');
  expect(get('.entry strong')?.textContent).toBe('备货');
  expect(link.api).not.toHaveBeenCalled();
});

it('broadens a visible status search without choosing the matching conversation', async () => {
  const [westChat, eastChat] = posters.sessions;
  const show = (active: boolean) => render([
    { ...posters, sessions: [{ ...westChat, attention: 'input' }, { ...eastChat, active, selected: true }] },
  ]);
  await show(true);
  expect(get('#chat-title')?.textContent).toBe('东区招牌');
  await click('nav .projects button:first-of-type');
  await search('等你回答');
  expect(get('.entry')).toBeNull();
  expect(get('.roster .butler')?.textContent).toContain('全部对话');
  expect(get('.list .empty button')?.textContent).toBe('在全部对话中搜索');
  await click('.list .empty button');
  expect(get('.roster input')?.value).toBe('等你回答');
  expect(get('.entry .preview mark')?.textContent).toBe('等你回答');
  expect(get('.entry strong')?.textContent).toBe('西区招牌');
  // The question is now listed, but the other project is still working outside the results.
  expect(get('.roster .butler')?.textContent).toBe('全部对话 · 1 个在等你 · 1 个在干活');
  await show(false);
  expect(get('.roster .butler')?.textContent).toBe('1 个在等你');
  expect(get('.roster input')?.value).toBe('等你回答');
  expect(get('.entry strong')?.textContent).toBe('西区招牌');
  expect(get('#chat-title')?.textContent).toBe('东区招牌');
  expect(link.api).not.toHaveBeenCalled();
});

it('keeps the project for a status miss and never suggests hidden history', async () => {
  const hidden = { ...posters.sessions[0], key: 'h', title: '[OpenClaw conversation]', preview: '蓝布' };
  await render([{ ...posters, sessions: [...posters.sessions, hidden] }]);
  await click('nav .projects button:last-child');
  await click('.filters button:nth-child(2)');
  await search('邀请');
  expect(get('.list .empty button')?.textContent).toBe('查看全部匹配对话');
  await click('.list .empty button');
  expect(get('.scopeReset')?.textContent).toBe('夏季市集');
  expect(get('.entry strong')?.textContent).toBe('邀请海报');
  await search('蓝布');
  expect(get('.list .empty button')?.textContent).toBe('清除关键词');
  await click('.list .empty button');
  expect(get('.roster input')?.value).toBe('');
  expect(get('.scopeReset')?.textContent).toBe('夏季市集');
  expect(link.api).not.toHaveBeenCalled();
});

it('widens a read-only guest search within its assigned conversations only', async () => {
  const peer = { ...b, sessions: [{ ...current.sessions[0], id: b.id, title: '当日备货' }] };
  await render([current, peer], { local: false, computer: false, write: false });
  await click('.agentFilters [aria-label="Codex"]');
  await search('备货');
  expect(get('.list .empty button')?.textContent).toBe('在可见对话中搜索');
  await click('.list .empty button');
  expect(get('.roster input')?.value).toBe('备货');
  expect(get('.entry strong')?.textContent).toBe('当日备货');
  expect(get('.composeButton')).toBeNull();
  expect(link.api).not.toHaveBeenCalled();
});

it('distinguishes duplicate project hints by their own conversation numbers', async () => {
  const twins = {
    ...posters, projects: [west, east],
    sessions: posters.sessions.slice(0, 2).map((t) => ({ ...t, title: '开门前清单' })),
  };
  await render([twins]);
  // Conversation order is deliberately opposite to directory order.
  expect(projectTexts()).toEqual(['海报设计 #1开门前清单 #2', '海报设计 #2开门前清单 #1']);
  await click('nav .projects button:first-of-type');
  expect(get('.entry strong')?.textContent).toBe('开门前清单 #2');
  await click('.composeButton');
  expect(projectTexts('dialog')).toEqual(['海报设计 #2开门前清单 #1', '海报设计 #1开门前清单 #2']);
  expect(Array.from(document.querySelectorAll('dialog .choice')).at(-1)?.textContent).toContain('筛选中');
  expect(get('dialog')?.textContent).toContain('当前对话');
  expect(link.api).not.toHaveBeenCalled();
});

it('keeps project and conversation numbers independent when opening an out-of-filter request', async () => {
  const twins: Agent = {
    ...posters, sessions: posters.sessions.slice(0, 2).map((t, i) => ({
      ...t, title: '开门前清单', attention: i ? 'approval' : 'input',
    })),
  };
  await render([twins]);
  await click('nav .projects button:first-of-type');
  await search('开门前清单');
  expect(get('.entry strong')?.textContent).toBe('开门前清单 #2');
  await click('.entry');
  expect(get('#chat-title')?.textContent).toBe('开门前清单 #2');
  expect(get('.roster .butler')?.textContent).toBe('全部对话 · 2 个在等你');
  await click('button.butler');
  const requests = () => Array.from(document.querySelectorAll('.waitingList button'), row =>
    Array.from(row.querySelectorAll('strong, small > span'), part => part.textContent));
  const expected = [
    ['开门前清单 #1', '等你回答', 'Codex', '海报设计 #2'],
    ['开门前清单 #2', '等你确认', 'Codex', '海报设计 #1'],
  ];
  expect(requests()).toEqual(expect.arrayContaining(expected));
  await render([{ ...twins, sessions: [...twins.sessions].reverse() }]);
  expect(requests()).toEqual(expect.arrayContaining(expected));
  const target = requests().findIndex(row => row.includes('海报设计 #2'));
  await click('.waitingList button:nth-of-type(' + (target + 1) + ')');
  expect(get('#chat-title')?.textContent).toBe('开门前清单 #1');
  expect(get('.scopeReset')?.textContent).toBe('海报设计 #1');
  expect(get('.roster input')?.value).toBe('开门前清单');
  expect(link.api).not.toHaveBeenCalled();
});

it('limits view-only status project labels to visible folders and never lists their paths', async () => {
  const masked: Agent = {
    ...posters, create: false, projects: [],
    sessions: posters.sessions.slice(0, 2).map(t => ({
      ...t, project: { ...t.project!, name: '/private/海报设计' }, attention: 'input', mode: 'watch', selected: t.key === '0',
    })),
  };
  const grant = { local: false, computer: false, write: false };
  await render([masked], grant);
  await click('button.butler');
  expect(get('.waitingList')?.textContent).toContain('回原电脑回答');
  expect(get('.waitingList')?.textContent).toContain('海报设计 #1');
  expect(get('.waitingList')?.textContent).toContain('海报设计 #2');
  expect(get('.waitingList')?.textContent).not.toContain('private');
  await render([{ ...masked, sessions: [masked.sessions[0]] }], grant);
  expect(get('.waitingList')).toBeNull();
  expect(get('.roster')).toBeNull();
  expect(get('#chat-title')?.textContent).toBe('西区招牌');
  expect(document.body.textContent).not.toContain('海报设计 #2');
  expect(link.api).not.toHaveBeenCalled();
});

it('keeps the remote project under the correct computer without repeating its name', async () => {
  const peer: Agent = {
    ...posters, id: 'remote', machine: '阁楼', create: false,
    sessions: [{ ...posters.sessions[1], id: 'remote', title: '核对招牌', attention: 'input' }],
  };
  const local: Agent = {
    ...posters, sessions: [{ ...posters.sessions[0], title: '本机招牌', attention: 'error' }],
  };
  await render([local, peer]);
  await click('button.butler');
  const row = [...document.querySelectorAll('.waitingList button')]
    .find(r => r.textContent?.includes('核对招牌'));
  expect(row?.textContent).toContain('回原电脑回答');
  expect(row?.textContent?.match(/阁楼/g)).toHaveLength(1);
  expect(row?.textContent).toContain('海报设计');
  expect(link.api).not.toHaveBeenCalled();
});

it('numbers visible projects before filtering and keeps picker-only items out of the sidebar', async () => {
  const archived = { ...west, id: '0'.repeat(32), available: false };
  const projects = [...posters.projects, archived, ...['b', 'c', 'd'].map((id) => ({ ...east, id, name: id }))];
  const hidden = { ...posters.sessions[0], key: 'h', title: '[OpenClaw conversation hidden]', project: archived };
  await render([{ ...posters, projects, sessions: [hidden, ...posters.sessions] }]);
  await search('海报设计 #2');
  expect(document.querySelectorAll('.entry')).toHaveLength(1);
  expect(get('.entry strong')?.textContent).toBe('西区招牌');
  expect(get('.entry .origin mark')?.textContent).toBe('海报设计 #2');
  await render([{ ...posters, projects: [...projects].reverse(), sessions: [...posters.sessions].reverse() }]);
  expect(projectTexts()).toEqual(['海报设计 #1东区招牌', '海报设计 #2西区招牌', '夏季市集']);
  await click('.composeButton');
  await search('海报设计 #3', 'dialog input');
  expect(get('dialog .choice')?.disabled).toBe(true);
  expect(projectTexts('dialog')).toEqual(['海报设计 #3']);
  await search('海报设计 #2', 'dialog input');
  expect(projectTexts('dialog')).toEqual(['海报设计 #2西区招牌']);
  expect(document.body.textContent).not.toContain(west.id);
  expect(link.api).not.toHaveBeenCalled();
  await click('dialog .choice');
  expect(link.api).toHaveBeenCalledExactlyOnceWith('create', { id: 'codex', epoch: 3, projectId: west.id });
});

it('keeps project clues inside the current grant and never promotes a remote directory to a local one', async () => {
  const other = { ...posters.sessions[0], id: 'remote', title: '其他工作', project: east };
  const peer = { ...posters, id: 'remote', machine: '远程', create: false, sessions: [other] };
  const local = { ...posters, sessions: [posters.sessions[1]] };
  await render([local, peer]);
  expect(projectTexts()).toEqual(['海报设计', '海报设计 · 远程']);
  await click('nav .projects button:first-of-type');
  expect(document.querySelectorAll('.entry')).toHaveLength(1);
  expect(get('.entry strong')?.textContent).toBe('东区招牌');
  expect(document.body.textContent).not.toContain('#2');
  expect(link.api).not.toHaveBeenCalled();
});

it('requires an explicit approved project on a writable computer without a conversation yet', async () => {
  await render([codex], { local: false, computer: true });
  await click('.conversation .firstStep button.primary');
  expect(get('dialog')?.textContent).toContain('印刷');
  expect(get('dialog')?.textContent).not.toContain('默认目录');
  expect(get('dialog .changeAgent, dialog .connectAnother')).toBeNull();
  expect(get('dialog')?.textContent).not.toContain('连接其他 Agent');
  expect(link.api).not.toHaveBeenCalled();
  await click('dialog .choice');
  expect(link.api).toHaveBeenCalledExactlyOnceWith('create', { id: 'codex', epoch: 3, projectId: 'print' });
});

it('uses the browser projection and shows only the selected read-only hint', async () => {
  const projected = (agent: Agent) => ({ ...agent, project: undefined, create: false });
  await render([current, projected(b), projected(a)], { local: false, computer: true, write: false });
  await click('.agentFilters [aria-label="Pi · 电脑 2"]');
  expect(get('.list')?.textContent).toBe('Pi · 电脑 2请先在电脑上开始对话。');
  expect(get('.roster input')?.getAttribute('aria-label')).toBe('搜索对话或项目');
  expect(get('.composeButton, .list .firstStep button')).toBeNull();
  expect(link.api).not.toHaveBeenCalled();
});

it.each([true, false])('keeps scoped shares out of creation even when write=%s', async (write) => {
  await render([current, a], { local: false, computer: false, write });
  await click('.agentFilters [aria-label="Pi"]');
  expect(get('.composeButton, .firstStep')).toBeNull();
  expect(link.api).not.toHaveBeenCalled();
});

it('does not create from stale inventory or an unavailable project', async () => {
  link.offline = true;
  await render([a]);
  expect(get('.firstStep button.primary')).toBeNull();
  link.offline = false;
  await render([{ ...codex, projects: [{ id: 'offline', available: false, name: '归档' }] }],
    { local: false, computer: true });
  await click('.conversation .firstStep button.primary');
  expect(get('dialog .choice')?.disabled).toBe(true);
  expect(link.api).not.toHaveBeenCalled();
});

it('reveals an explicitly opened row once without following catalog updates or overriding filters', async () => {
  const [trip, budget] = current.sessions;
  const active = { ...budget, active: true };
  await render([{ ...current, sessions: [{ ...trip, selected: true }, active] }]);
  const reveal = vi.fn();
  const destination = Array.from(document.querySelectorAll<HTMLButtonElement>('.entry'))
    .find(el => el.querySelector('strong')?.textContent === budget.title)!;
  destination.scrollIntoView = reveal;
  await click('.roster .butler');
  expect(get('#chat-title')?.textContent).toBe(budget.title);
  expect(reveal).toHaveBeenCalledExactlyOnceWith({ block: 'nearest' });
  await render([{ ...current, sessions: [{ ...active, updated: 3 }, trip] }]);
  expect(reveal).toHaveBeenCalledTimes(1);
  await click('.roster .butler');
  expect(reveal).toHaveBeenCalledTimes(2);
  await search(trip.title);
  expect(get('.roster .butler')?.textContent).toBe('全部对话 · 1 个在干活');
  const unrelated = get('.entry')!;
  unrelated.scrollIntoView = reveal;
  await click('.roster .butler');
  expect(get('.entry')).toBe(unrelated);
  expect(get('.entry strong')?.textContent).toBe(trip.title);
  expect(reveal).toHaveBeenCalledTimes(2);
  expect(link.api).not.toHaveBeenCalled();
});

it.each([true, false])('scopes the visible running count on a computer grant with write=%s', async (write) => {
  const [trip, budget] = current.sessions;
  const access = { local: false, computer: true, write };
  const active = { ...trip, active: true };
  const summary = () => get('.roster .butler')?.textContent;
  await render([{ ...current, sessions: [active, budget] }], access);
  await search(trip.title);
  expect(summary()).toBe('1 个在干活');
  await render([{ ...current, sessions: [active, { ...budget, active: true }] }], access);
  expect(summary()).toBe('全部对话 · 2 个在干活');
  expect(document.querySelectorAll('.entry')).toHaveLength(1);
  await search('');
  expect(summary()).toBe('2 个在干活');
  expect(link.api).not.toHaveBeenCalled();
});

it('matches only the displayed status in this list, preserving the selected chat', async () => {
  const row = current.sessions[0];
  const live: Agent = {
    ...current, sessions: [
      { ...row, key: 'ask', title: '签到', attention: 'input' },
      { ...row, key: 'approval', title: '舞台', attention: 'approval' },
      { ...row, key: 'sheet', title: '账单', attention: 'error' },
      { ...row, key: 'run', title: '[OpenClaw conversation] 归档', attention: 'cron_failed' },
      { ...row, key: 'note', title: '通知', preview: '发送待确认' },
    ],
  };
  const match = async (term: string, title?: string) => {
    await search(term);
    expect(Array.from(document.querySelectorAll('.entry strong'), e => e.textContent)).toEqual(title ? [title] : []);
    if (title) expect(get('.entry .preview mark')?.textContent).toBe(term);
  };
  await render([live]);
  const chosen = get('#chat-title')?.textContent;
  const summary = () => get('.roster .butler')?.textContent;
  expect(summary()).toBe('2 个在等你 · 1 个出了问题');
  await match('等你回答', '签到');
  expect(summary()).toBe('全部对话 · 2 个在等你 · 1 个出了问题');
  await match('待确认', '通知');
  await match('等你确认', '舞台');
  await match('出了问题', '账单');
  expect(get('#chat-title')?.textContent).toBe(chosen);
  link.offline = true;
  await render([live]);
  expect(summary()).not.toContain('全部对话');
  await match('等你确认');
  await match('出了问题');
  link.offline = false;
  await render([{ ...live, sessions: live.sessions.slice(0, 2) }], { local: false, computer: true, write: false });
  await match('等你确认');
  await match('回原电脑确认', '舞台');
  await match('回原电脑回答', '签到');
  expect(summary()).toBe('全部对话 · 2 个要回原电脑处理');
  await match('出了问题');
  const guest = { local: false, computer: true, write: false };
  await render([{ ...live, sessions: [live.sessions[0], { ...live.sessions[1], attention: undefined }] }], guest);
  await match('回原电脑确认');
  await match('回原电脑回答', '签到');
  expect(summary()).toBe('1 个要回原电脑处理');
  await render([{ ...live, sessions: [live.sessions[0]] }], guest);
  expect(get('.roster')).toBeNull();
  expect(get('#chat-title')?.textContent).toBe('签到');
  expect(link.api).not.toHaveBeenCalled();
});
