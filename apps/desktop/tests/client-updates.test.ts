import { expect, it, vi } from 'vitest';
import { interruptionRisk, sameUpdateVolume, updateFeed, updates } from '../src/client/updates';

function fake() {
  const app = {
    check: vi.fn(), changed: vi.fn(), report: vi.fn(), undo: vi.fn(), install: vi.fn(() => true),
    visible: vi.fn(() => true), confirm: vi.fn(() => false),
  };
  return { app, service: updates(app) };
}

it('never attempts a cross-volume replacement, including when the volume cannot be identified', () => {
  const volumes = vi.fn((path: string) => path === 'external' ? 2 : 1);
  expect(sameUpdateVolume('internal', 'home', volumes)).toBe(true);
  expect(volumes.mock.calls[1]?.[0].replaceAll('\\', '/')).toBe('home/Library/Caches');
  expect(sameUpdateVolume('external', 'home', volumes)).toBe(false);
  expect(sameUpdateVolume('missing', 'home', () => { throw new Error('missing'); })).toBe(false);
});

it('contacts a fixed feed only from a packaged, official Mac build', () => {
  for (const arch of ['arm64', 'x64']) {
    expect(updateFeed(true, true, 'darwin', arch)).toBe('https://github.com/p697/clawket/releases/latest/download/clawket-mac-' + arch + '.json');
  }
  expect(updateFeed(false, true, 'darwin', 'arm64')).toBeUndefined();
  expect(updateFeed(true, false, 'darwin', 'arm64')).toBeUndefined();
  expect(updateFeed(true, true, 'darwin', '../test')).toBeUndefined();
  expect(updateFeed(true, true, 'win32', 'x64')).toBeUndefined();
});

it('coalesces checks, downloads once and permits deferring and cancelling restart', () => {
  const { app, service } = fake();
  service.check();
  service.check(true);
  service.found();
  service.check();
  service.downloaded();
  service.downloaded();
  expect(app.check).toHaveBeenCalledTimes(1);
  expect(app.confirm).toHaveBeenCalledTimes(1);
  expect(app.install).not.toHaveBeenCalled();
  app.confirm.mockReturnValue(true);
  app.install.mockReturnValueOnce(false);
  service.check(true);
  expect(app.changed).toHaveBeenLastCalledWith('ready');
  service.check(true);
  service.check(true);
  expect(app.install).toHaveBeenCalledTimes(2);
  expect(app.changed).toHaveBeenLastCalledWith('installing');
});

it('does not interrupt a background task and never restarts without consent', () => {
  const { app, service } = fake();
  app.visible.mockReturnValue(false);
  service.check();
  service.downloaded();
  service.check();
  expect(app.confirm).not.toHaveBeenCalled();
  service.check(true);
  expect(app.confirm).toHaveBeenCalledOnce();
  expect(app.install).not.toHaveBeenCalled();
});

it('surfaces manual results, stays quiet in the background and recovers on error', () => {
  const { app, service } = fake();
  service.check();
  service.fail();
  service.check();
  service.current();
  expect(app.report).not.toHaveBeenCalled();
  app.check.mockImplementationOnce(() => { throw new Error('offline'); });
  service.check(true);
  service.check(true);
  service.current();
  expect(app.report.mock.calls).toEqual([['failed'], ['current']]);
});

it('protects a live task while waiting for an answer and releases it when finished', () => {
  expect(interruptionRisk({ state: 'run' })).toBe(true);
  expect(interruptionRisk({ state: 'allow', ask: 'pending' })).toBe(true);
  expect(interruptionRisk({ state: 'ask', ask: 'pending' })).toBe(true);
  expect(interruptionRisk({ state: 'ask' })).toBe(false);
  expect(interruptionRisk({ state: 'done' })).toBe(false);
});

it('restores quit protection only if an installation fails', () => {
  const { app, service } = fake();
  service.check();
  service.fail();
  expect(app.undo).not.toHaveBeenCalled();
  app.confirm.mockReturnValue(true);
  service.check();
  service.downloaded();
  service.fail();
  expect(app.undo).toHaveBeenCalledOnce();
  expect(app.changed).toHaveBeenLastCalledWith('idle');
});
