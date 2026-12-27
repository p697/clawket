import { expect, it, vi } from 'vitest';
import { updateFeed, updates } from '../src/client/updates';

function fake() {
  const app = {
    check: vi.fn(), changed: vi.fn(), report: vi.fn(), install: vi.fn(() => true),
    visible: vi.fn(() => true), confirm: vi.fn(() => false),
  };
  return { app, service: updates(app) };
}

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
