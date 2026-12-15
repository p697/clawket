import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { butler } from '../src/butler';
import { ButlerLine, NotifySwitch } from '../src/butler-view';
import type { Agent, Thread } from '../src/model';

const agents = (sessions: Partial<Thread>[]): Agent[] => [
  {
    id: 'codex',
    backend: 'codex',
    label: 'codex',
    installed: true,
    connected: true,
    sessions: sessions.map((t, i) => ({
      id: 'codex',
      key: 'k' + i,
      title: 'Chat',
      preview: '',
      updated: 1,
      active: false,
      mode: 'send' as const,
      ...t,
    })),
    projects: [],
    create: true,
    images: false,
  },
];

it('renders one status line: a reminder when the owner is asked, quiet text otherwise', () => {
  const asked = butler(agents([{ attention: 'approval' }, { active: true }]), { local: true });
  const urgent = renderToStaticMarkup(createElement(ButlerLine, { state: asked, open() {} }));
  expect(urgent).toMatch(/^<div aria-live="polite" aria-atomic="true"><button class="butler banner attention">/);
  expect(urgent).toContain('<span>1 个在等你 · 1 个在干活</span>');

  const calm = butler(agents([{}]), { local: true });
  const quiet = renderToStaticMarkup(createElement(ButlerLine, { state: calm }));
  expect(quiet).toMatch(/^<div aria-live="off" aria-atomic="true"><p class="butler">/);
  expect(quiet).toContain('<span>都歇着呢</span>');
  expect(quiet).not.toContain('<button');

  // A guest cannot answer here, so its line is never the owner's reminder.
  const guest = butler(agents([{ attention: 'approval' }]), { local: false });
  const line = renderToStaticMarkup(createElement(ButlerLine, { state: guest, open() {} }));
  expect(line).toContain('<button class="butler">');
  expect(line).toContain('<span>1 个要回原电脑处理</span>');
});

it('announces the chooser only when clicking will open a list', () => {
  const roster = agents([{ attention: 'error' }, { attention: 'input' }, { active: true }]);
  const view = (local: boolean) =>
    renderToStaticMarkup(createElement(ButlerLine, { state: butler(roster, { local }), open() {} }));
  expect(view(false)).toContain('aria-haspopup="dialog"');
  expect(view(false)).toContain('1 个出了问题 · 1 个要回原电脑处理');
  expect(view(true)).not.toContain('aria-haspopup');
});

it('renders the notification preference as one switch', () => {
  const on = renderToStaticMarkup(createElement(NotifySwitch, { enabled: true, change() {} }));
  expect(on).toContain('有事时通知我');
  expect(on).toMatch(/<input type="checkbox" role="switch" checked=""\/>/);
  const off = renderToStaticMarkup(createElement(NotifySwitch, { enabled: false, change() {} }));
  expect(off).toMatch(/<input type="checkbox" role="switch"\/>/);
});
