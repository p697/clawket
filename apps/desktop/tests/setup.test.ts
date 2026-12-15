import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ContinueSetup, DeviceList, InstallHelp, TryDemo } from '../src/setup';
import { startable } from '../src/local-agents';
import type { Agent, Backend } from '../src/model';

const agent = (backend: Backend, patch: Partial<Agent> = {}): Agent => ({
  id: backend,
  backend,
  label: backend,
  installed: true,
  connected: false,
  issue: 'stopped',
  sessions: [],
  projects: [],
  create: false,
  images: false,
  ...patch,
});
const agents = [
  agent('codex'),
  agent('claude-code', { issue: 'sign_in_required' }),
  agent('hermes'),
  agent('pi', { issue: 'project_required' }),
  agent('openclaw', { issue: 'approval_required' }),
];
function devices(rows = agents, queue: string[] = [], issues = new Map<string, string>(), batch = true, initialGuide?: string) {
  return renderToStaticMarkup(
    createElement(DeviceList, {
      agents: rows,
      initialGuide,
      group: startable(agents).map((a) => a.id),
      batch,
      queue,
      issues,
      busy: queue.length > 0,
      start: () => {
        throw Error();
      },
      together: () => {
        throw Error();
      },
    }),
  );
}

it('separates exactly the eligible scopes from manual setup and explains each next action', () => {
  const output = devices();
  const [direct, manual] = output.split('class="manualAgents"');
  expect(direct).toContain('一起连接这 2 个 Agent');
  expect(direct).toContain('Codex');
  expect(direct).toContain('Hermes');
  expect(direct).not.toMatch(/Claude Code|需先启动|OpenClaw|选择文件夹/);
  expect(manual).toContain('请先在本机终端登录');
  expect(manual).toContain('如何登录');
  expect(manual).toContain('aria-expanded="false"');
  expect(manual).not.toContain('claude auth login');
  expect(manual).toContain('批准');
  expect(manual).toContain('选择文件夹');
});

it('offers only a fixed command for a failed local Claude login', () => {
  const failed = new Map([['claude-code', 'sign_in_required']]);
  const retry = devices(agents, [], failed);
  expect(retry).toContain('仍需在本机终端登录');
  expect(retry).toContain('aria-expanded="true"');
  expect(retry).toContain('登录后重试');
  expect(retry).toContain('登录命令');
  expect(retry).toContain('value="claude auth login"');
  expect(retry).toContain('若终端能识别');
  expect(devices([agent('claude-code', { machine: 'Desk 2' })], [], failed)).not.toContain('claude auth login');
  expect(devices([agent('claude-code', { installed: false })], [], failed)).not.toContain('claude auth login');
});

it('distinguishes a local OpenClaw gateway from a user sign-in and keeps the status command copy-only', () => {
  const gateway = agent('openclaw', { issue: 'sign_in_required' });
  const initial = devices([gateway]);
  expect(initial).toContain('本机网关需要认证');
  expect(initial).toContain('如何检查');
  expect(initial).toContain('aria-expanded="false"');
  expect(initial).not.toMatch(/登录|openclaw gateway|检查后重试/);
  const failed = devices([agent('openclaw')], [], new Map([['openclaw', 'sign_in_required']]));
  expect(failed).toContain('仍需检查网关认证');
  const direct = devices([gateway], [], undefined, false, gateway.id);
  for (const html of [failed, direct]) {
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('检查后重试');
    expect(html).toContain('若终端能识别');
    expect(html).toMatch(/<input[^>]+aria-label="检查命令"[^>]+readOnly=""[^>]+value="openclaw gateway status"/i);
    expect(html).not.toMatch(/登录|token|password|gateway\.auth|restart|reset|onboard|https?:\/\/(?!www.w3.org)/i);
  }
});

it('keeps gateway advice off unrelated rows and out of the approval step', () => {
  const gateway = agent('openclaw', { issue: 'sign_in_required' });
  for (const row of [
    { ...gateway, installed: false }, { ...gateway, connected: true },
    { ...gateway, machine: 'Other computer' }, { ...gateway, remoteGroup: 'peer' },
    { ...gateway, issue: 'unverified' }, { ...gateway, issue: 'stopped' },
    agent('hermes', { issue: 'sign_in_required' }),
  ]) {
    expect(devices([row], [], undefined, false, row.id)).not.toMatch(/本机网关|如何检查|openclaw gateway/);
  }
  const approval = devices([agent('openclaw', { issue: 'approval_required' })], [],
    new Map([['openclaw', 'sign_in_required']]), false, gateway.id);
  expect(approval).toContain('批准这台电脑');
  expect(approval).not.toMatch(/登录|认证|openclaw gateway/);
});

it('names only the remaining setup step after other Agents connect', () => {
  const banner = (steps: Agent[]) => renderToStaticMarkup(createElement(ContinueSetup, {
    steps, busy: false, choose() {}, review() {}, dismiss() {},
  }));
  const gateway = agent('openclaw', { issue: 'sign_in_required' });
  const claude = agent('claude-code', { issue: 'sign_in_required' });
  expect(banner([gateway])).toContain('检查 OpenClaw 网关');
  expect(banner([gateway])).not.toContain('登录');
  expect(banner([claude])).toContain('Claude Code 需要登录');
  expect(banner([gateway, claude])).toContain('还有 2 个 Agent 待连接');
  expect(banner([{ ...gateway, issue: 'approval_required' }])).toContain('OpenClaw 需要批准');
});

it('keeps the exact group and progress visible after a partial catalog arrives', () => {
  const output = devices(
    [agent('codex', { connected: true, issue: undefined }), ...agents.slice(1)],
    ['hermes'],
  );
  expect(output).toContain('已连接');
  expect(output).toContain('正在连接 2 / 2');
  expect(devices(agents, ['hermes'])).toContain('确认中');
  expect(devices(agents, ['hermes'], new Map(), false)).not.toMatch(/确认中|正在连接 2 \/ 2/);
  expect(output.match(/aria-busy="true"/g)).toHaveLength(1);
  expect(output.match(/disabled=""/g)).toHaveLength(6);
});

it('never renders raw host failures or a CTA that starts a missing installation', () => {
  expect(devices(agents, [], new Map([['hermes', 'sensitive error']]))).not.toContain('sensitive');
  const out = renderToStaticMarkup(createElement(InstallHelp, { missing: agents }));
  expect(out.match(/aria-expanded="false"/g)).toHaveLength(agents.length);
  // React may preload local avatar images. No clickable links or remote assets.
  expect(out).not.toMatch(/<a\b|(?:src|href)="(?!\/[a-z-]+\.png")|连接并|一起连接/);
  expect(renderToStaticMarkup(createElement(TryDemo))).toContain('先体验一下');
});
