// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Agent, Workspace } from '../src/model';
import { PhonePanel } from '../src/phone-panel';

const request = vi.hoisted(() => vi.fn());
vi.mock('../src/client', async (original) => ({
  ...(await original<typeof import('../src/client')>()),
  api: request,
}));

let root: Root;
const agent = (id: string, extra: Partial<Agent> = {}): Agent => ({
  id,
  backend: 'codex',
  label: 'Codex',
  connected: true,
  installed: true,
  sessions: [],
  projects: [],
  images: false,
  create: true,
  ...extra,
});
const codex = agent('codex');
const pi = agent('pi:project', { backend: 'pi', project: '春日市集', epoch: 4 });
const local = [codex, pi];
const waiting = { id: 'fixture', joined: false };
const joined = { ...waiting, joined: true };
const group = () => ({
  image: '/not-a-qr.png',
  manual: 'CKD1-invalid',
  id: waiting.id,
  code: '012345',
  expires: Date.now() + 90000,
});
const devices = vi.fn();
const copy = vi.fn();
const render = (agents = local, status?: Workspace['pairing'], offline = false) =>
  act(() => {
    root.render(
      <PhonePanel
        agents={agents}
        connections={3}
        status={status}
        offline={offline}
        run={(fn) => fn()}
        devices={devices}
        close={() => {}}
      />,
    );
  });
const button = (label: string) => {
  const b = [...document.querySelectorAll('button')].find((btn) => btn.textContent?.includes(label));
  if (!b) throw Error('Missing button ' + label);
  return b;
};
const click = async (label: string) =>
  act(async () => {
    button(label).click();
  });
const text = () => document.body.textContent;
const field = () => document.querySelector<HTMLInputElement>('input[type=checkbox]');
const advance = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('navigator', { clipboard: { writeText: copy } });
  request.mockReset().mockResolvedValue({});
  copy.mockReset().mockResolvedValue(undefined);
  devices.mockClear();
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('only copies the complete ticket on request and never displays it in place of the check digits', async () => {
  request.mockResolvedValueOnce(group());
  render();
  expect(request).not.toHaveBeenCalled();
  await click('生成配对码');
  expect(request).toHaveBeenCalledWith('desktopPair', {
    ids: ['codex', 'pi:project'],
    connections: 3,
    follow: true,
  });
  expect(text()).toContain('Pi · 春日市集');
  expect(text()).toContain('核对数字012345');
  const digits = document.querySelector('.phoneDigits')!;
  expect(digits.getAttribute('aria-label')).toBe('核对数字 0 1 2 3 4 5');
  expect(digits.querySelector('.code')?.getAttribute('aria-hidden')).toBe('true');
  expect(document.querySelector('[aria-label*="CKD1-invalid"]')).toBeNull();
  expect(text()).not.toContain('CKD1-invalid');
  expect(copy).not.toHaveBeenCalled();
  expect(document.activeElement?.textContent).toContain('用手机扫码');
  copy.mockRejectedValueOnce(Error('denied'));
  await click('复制完整配对码');
  expect(text()).toContain('复制失败');
  await click('复制完整配对码');
  expect(copy).toHaveBeenLastCalledWith('CKD1-invalid');
  expect(text()).toContain('输入配对码');
  expect(text()).not.toContain('CKD1-invalid');
  expect(request).toHaveBeenCalledTimes(1);
});

const scopeNames = () =>
  [...document.querySelectorAll('ul[aria-label="本次配对的 Agent"] li')].map((row) => row.textContent);

it('maps duplicate local projects to the issued order even after a refresh and reselection', async () => {
  const first = agent('pi:private-z', { backend: 'pi', project: '海报设计' });
  const second = agent('pi:private-a', { backend: 'pi', project: '海报设计' });
  request.mockResolvedValueOnce(group());
  render([second, first]);
  await click('Pi #1 · 海报设计');
  render([first, second]);
  expect(button('Pi #1 · 海报设计').getAttribute('aria-pressed')).toBe('false');
  await click('Pi #1 · 海报设计');
  await click('生成配对码');
  expect(request).toHaveBeenCalledWith('desktopPair', {
    ids: [first.id, second.id],
    connections: 3,
    follow: true,
  });
  const expected = ['Pi #1 · 海报设计（本机 Pi #2）', 'Pi #2 · 海报设计（本机 Pi #1）'];
  expect(scopeNames()).toEqual(expected);
  render([second, first], joined);
  expect(scopeNames()).toEqual(expected);
  expect(text()).not.toContain('private-');
});

it('names only the chosen duplicate when issuing a subset', async () => {
  const second = agent('pi:b', { backend: 'pi', project: pi.project });
  request.mockResolvedValueOnce(group());
  render([pi, second]);
  await click('Pi #1 · 春日市集');
  await click('生成配对码');
  expect(request).toHaveBeenCalledWith('desktopPair', { ids: [pi.id], connections: 3, follow: false });
  expect(text()).toContain('Pi · 春日市集（本机 Pi #2）');
  expect(text()).not.toContain('Pi #1');
});

it('keeps short choices next to the heading and gives each authorized project its own list item', async () => {
  request.mockResolvedValueOnce(group());
  render();
  await click('生成配对码');
  const scope = document.querySelector('ul[aria-label="本次配对的 Agent"]')!;
  expect(scopeNames()).toEqual(['Codex', 'Pi · 春日市集']);
  expect(document.querySelector('ul, img')).toBe(scope);
  expect(document.querySelector('.phoneScope')).toBeNull();
});

it.each([2, 12])('keeps the QR before a long %i-project list and all names available on review', async (n) => {
  const agents = Array.from({ length: n }, (_, i) =>
    agent('private-' + i, { project: (n === 2 ? '春日市集'.repeat(14) : '项目') + i }),
  );
  const expected = agents.map((a) => 'Codex · ' + a.project);
  request.mockResolvedValueOnce(group());
  render(agents);
  act(() => field()!.click());
  await click('生成配对码');
  expect(request).toHaveBeenCalledWith('desktopPair', {
    ids: agents.map((a) => a.id),
    connections: 3,
    follow: false,
  });
  expect(text()).toContain('已选 ' + n + ' 个 Agent');
  expect(text()).not.toContain('private-');
  expect(scopeNames()).toEqual(expected);
  expect(document.querySelector('ul, img')?.tagName).toBe('IMG');
  expect(document.querySelector('details, [hidden]')).toBeNull();
  const list = document.querySelector('ul')!;
  list.scrollIntoView = vi.fn();
  await click('已选 ' + n + ' 个 Agent');
  expect(document.activeElement).toBe(list);
  expect(list.scrollIntoView).toHaveBeenCalledWith({ block: 'start' });
  expect(request).toHaveBeenCalledTimes(1);
  render([...agents].reverse(), joined);
  expect(scopeNames()).toEqual(expected);
  expect(document.querySelector('img')).toBeNull();
  expect(text()).toContain('核对数字012345');
  expect(request).toHaveBeenCalledTimes(1);
});

it('expires an unscanned code even when the workspace then forgets it, without issuing another', async () => {
  request.mockResolvedValueOnce(group());
  render();
  await click('生成配对码');
  render(local, waiting);
  advance(89000);
  expect(document.querySelector('[role=timer]')?.textContent).toBe('1 秒后失效');
  advance(1000);
  render();
  expect(text()).toContain('配对码已过期');
  expect(text()).not.toContain('手机上查看结果');
  expect(text()).not.toContain('012345');
  expect(document.querySelector('img')).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
  await click('重新选择 Agent');
  expect(request).toHaveBeenLastCalledWith('cancelDesktopPair', { pairing: 'fixture' });
  expect(request).toHaveBeenCalledTimes(2);
  expect(button('生成配对码').disabled).toBe(false);
});

it('checks the deadline again before copying when a suspended timer has not fired', async () => {
  request.mockResolvedValueOnce(group());
  render();
  await click('生成配对码');
  vi.setSystemTime(Date.now() + 90001);
  await click('复制完整配对码');
  expect(copy).not.toHaveBeenCalled();
  expect(text()).toContain('配对码已过期');
  expect(request).toHaveBeenCalledTimes(1);
});

it('waits for the matching status before interpreting closure and keeps joined phones past scan expiry', async () => {
  request.mockResolvedValueOnce(group());
  render(local, { id: 'previous', joined: true });
  await click('生成配对码');
  expect(text()).toContain('用手机扫码');
  render();
  expect(text()).toContain('用手机扫码');
  render(local, joined);
  advance(91000);
  expect(text()).toContain('请在手机上确认');
  expect(text()).toContain('012345');
  expect(text()).not.toContain('复制完整配对码');
  expect(document.querySelector('img, [role=timer]')).toBeNull();
  render();
  expect(text()).toContain('配对已结束');
  expect(text()).not.toContain('过期');
  expect(text()).not.toContain('连接成功');
  expect(text()).not.toContain('012345');
  expect(request).toHaveBeenCalledTimes(1);
  await click('重新选择 Agent');
  expect(button('生成配对码').disabled).toBe(true);
  expect(field()?.checked).toBe(false);
  expect(button('Codex').getAttribute('aria-pressed')).toBe('false');
  await click('春日市集');
  request.mockResolvedValueOnce(group());
  await click('生成配对码');
  expect(request).toHaveBeenLastCalledWith('desktopPair', { ids: [pi.id], connections: 3, follow: false });
});

it('requires a new selection when switching back during a phone review with unknown results', async () => {
  request.mockResolvedValueOnce(group());
  render();
  await click('生成配对码');
  render(local, joined);
  await click('重新选择 Agent');
  expect(button('生成配对码').disabled).toBe(true);
  expect(field()?.checked).toBe(false);
  expect(request).toHaveBeenLastCalledWith('cancelDesktopPair', { pairing: 'fixture' });
  expect(request).toHaveBeenCalledTimes(2);
});

it('prevents new invitations during service loss and resumes review without replaying a request', async () => {
  render(local, undefined, true);
  expect(button('生成配对码').disabled).toBe(true);
  render();
  request.mockResolvedValueOnce(group());
  await click('生成配对码');
  render(local, waiting);
  render(local, waiting, true);
  expect(text()).toContain('正在重连本机服务');
  expect(text()).not.toContain('012345');
  expect(text()).not.toContain('复制完整配对码');
  expect(document.querySelector('img')).toBeNull();
  render(local, joined);
  expect(text()).toContain('请在手机上确认');
  render(local, joined, true);
  render();
  expect(text()).toContain('配对已结束');
  expect(request).toHaveBeenCalledTimes(1);
});

it('hides an early retired code, without assuming a completed phone claim', async () => {
  request.mockResolvedValueOnce(group());
  render();
  await click('生成配对码');
  render(local, waiting);
  render(local, { id: 'replacement', joined: false });
  expect(text()).toContain('配对码已失效');
  expect(text()).not.toContain('012345');
  expect(document.querySelector('img')).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
});

it('explicitly distinguishes an old single code from comparison digits and supports QR-only bridges', async () => {
  render();
  await click('单独配对一个');
  expect(button('生成配对码').disabled).toBe(true);
  await click('Pi · 春日市集');
  request.mockResolvedValueOnce({
    image: '/legacy.png',
    code: '123456',
    expiresAt: new Date(Date.now() + 2000).toISOString(),
  });
  await click('生成配对码');
  expect(request).toHaveBeenCalledWith('invite', { id: pi.id, epoch: 4 });
  expect(text()).toContain('配对码123456');
  expect(document.querySelector('.phoneDigits')?.hasAttribute('aria-label')).toBe(false);
  expect(document.querySelector('.phoneDigits .code')?.hasAttribute('aria-hidden')).toBe(false);
  expect(text()).toContain('使用单个 Agent 的配对码');
  expect(text()).toContain('输入这个配对码');
  expect(text()).not.toContain('核对数字');
  advance(2000);
  expect(text()).toContain('配对码已过期');
  await click('重新选择 Agent');
  request.mockResolvedValueOnce({ image: '/legacy-only.png' });
  await click('生成配对码');
  expect(document.querySelector('img')?.getAttribute('src')).toBe('/legacy-only.png');
  expect(text()).not.toContain('输入这个配对码');
  expect(text()).not.toContain('秒后失效');
  expect(request).toHaveBeenCalledTimes(2);
});

it('does not widen a prior selection after a mode switch or grant automatic sync if an unselected row disappears', async () => {
  render();
  await click('春日市集');
  await click('单独配对一个');
  await click('春日市集');
  await click('返回电脑配对');
  expect(button('Codex').getAttribute('aria-pressed')).toBe('true');
  expect(button('春日市集').getAttribute('aria-pressed')).toBe('false');
  render([codex]);
  expect(field()?.checked).toBe(false);
  request.mockResolvedValueOnce(group());
  await click('生成配对码');
  expect(request).toHaveBeenCalledWith('desktopPair', { ids: ['codex'], connections: 3, follow: false });
});

it('keeps a sync opt-out when switching methods and reordering the same connections', async () => {
  render();
  act(() => field()!.click());
  await click('单独配对一个');
  await click('返回电脑配对');
  render([pi, codex]);
  expect(field()?.checked).toBe(false);
  request.mockResolvedValueOnce(group());
  await click('生成配对码');
  expect(request).toHaveBeenCalledWith('desktopPair', {
    ids: [pi.id, codex.id],
    connections: 3,
    follow: false,
  });
});

it('requires reviewing a changed selection and never adds new, unavailable or remote rows', async () => {
  render();
  const restricted = [
    agent('pi:project', { ...pi, issue: 'sign_in_required' }),
    agent('other', { machine: 'other' }),
  ];
  render([...restricted, codex, agent('later', { backend: 'openclaw' })]);
  expect(button('生成配对码').disabled).toBe(true);
  expect(button('春日市集').disabled).toBe(true);
  expect(button('OpenClaw').getAttribute('aria-pressed')).toBe('false');
  expect(text()).toContain('登录');
  await click('单独配对一个');
  expect(button('生成配对码').disabled).toBe(true);
  await click('返回电脑配对');
  await click('移除不可用项');
  expect(document.activeElement?.tagName).toBe('H3');
  expect(field()?.disabled).toBe(true);
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValueOnce(group());
  await click('生成配对码');
  expect(request).toHaveBeenCalledWith('desktopPair', { ids: ['codex'], connections: 3, follow: false });
});

it('flags changes during scanning without replacing the ticket or expanding its scope', async () => {
  request.mockResolvedValueOnce(group());
  render();
  await click('生成配对码');
  render([codex, agent('new', { backend: 'hermes' })], waiting);
  expect(text()).toContain('Pi · 春日市集（暂不可用）');
  expect(text()).not.toContain('Hermes');
  expect(text()).toContain('重新选择可用的 Agent');
  expect(text()).not.toContain('复制完整配对码');
  expect(document.querySelector('img')).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
  await click('重新选择 Agent');
  await click('移除不可用项');
  expect(button('Hermes').getAttribute('aria-pressed')).toBe('false');
  expect(field()?.checked).toBe(false);
});

it('offers a way back to device setup when no eligible Agent remains', async () => {
  render();
  render([]);
  expect(button('生成配对码').disabled).toBe(true);
  await click('返回设备与连接');
  expect(devices).toHaveBeenCalledTimes(1);
  expect(request).not.toHaveBeenCalled();
});

it('does not silently select or issue more than twelve connections', async () => {
  render(Array.from({ length: 13 }, (_, i) => agent(String(i), { project: '项目[' + i + ']' })));
  expect(button('生成配对码').disabled).toBe(true);
  for (let i = 0; i < 12; i++) await click('项目[' + i + ']');
  expect(button('生成配对码').disabled).toBe(false);
  await click('项目[12]');
  expect(button('生成配对码').disabled).toBe(true);
  expect(text()).toContain('最多选择 12 个');
  expect(request).not.toHaveBeenCalled();
});

it('cancels only the matching pending ticket after the panel was closed', async () => {
  let finish!: (result: ReturnType<typeof group>) => void;
  request.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  render();
  await click('生成配对码');
  act(() => root.render(null));
  await act(async () => finish(group()));
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenLastCalledWith('cancelDesktopPair', { pairing: 'fixture' });
});
