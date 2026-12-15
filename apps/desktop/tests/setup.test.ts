import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { DeviceList, InstallHelp, TryDemo } from '../src/setup';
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
function devices(rows = agents, queue: string[] = [], issues = new Map<string, string>(), batch = true) {
  return renderToStaticMarkup(
    createElement(DeviceList, {
      agents: rows,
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

it('offers only a fixed command for a failed local Claude login, with distinct Gateway advice', () => {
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
  const gateway = devices([agent('openclaw', { issue: 'sign_in_required' })]);
  expect(gateway).toContain('网关的认证配置');
  expect(gateway).toContain('配置后重试');
  expect(gateway).not.toContain('登录后重试');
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
