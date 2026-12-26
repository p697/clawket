import { EventEmitter } from 'node:events';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { temporaryHome } from '../../test/home';
import { DeepSeek } from './backend';

const fake = vi.hoisted(() => ({ sessions: vi.fn(), prepare: vi.fn(), request: vi.fn() }));
vi.mock('@clawket/bridge-runtime/engine', async original => ({
  ...await original<object>(),
  resolveDshExecutable: () => ({ executable: process.execPath }),
  DshService: class extends EventEmitter {
    engineSessions = fake.sessions;
    prepareModel = fake.prepare;
    request = fake.request;
    nativeRef = () => ({ nativeId: 'same', cwd: 'project' });
    stop = async () => {};
  },
}));
const row = {
  key: 'chat', title: 'DeepSeek', source: 'native', canContinue: true, allowedActions: { rename: false },
  project: { path: 'project', available: true },
};
let backend: DeepSeek;
beforeEach(async () => {
  vi.resetAllMocks();
  const folder = temporaryHome();
  backend = new DeepSeek({ folder, project: folder, home: folder });
  await backend.start(() => {});
});
afterEach(async () => { await backend.stop(); });

it('respects a lease acquired after the catalog was shown and never offers a copy or attachments', async () => {
  fake.sessions.mockResolvedValueOnce([row]).mockResolvedValueOnce([{ ...row, canContinue: false, continuationBlockedReason: 'in_use' }]);
  expect(await backend.list()).toMatchObject([{ session: 'chat', holding: {}, may: ['model'] }]);
  expect(await backend.stand('chat')).toEqual({ holder: 'program' });
  expect(backend.seat.takes).toEqual({ images: false, files: false });
  expect(fake.request).not.toHaveBeenCalled();
});

it('keeps the two provider routes distinct and prepares model and level in one operation', async () => {
  fake.request.mockResolvedValue({
    models: ['first', 'second'].map(provider => ({ provider, id: 'same', name: 'Model' })),
    currentModel: 'same', currentProvider: 'first', thinkingLevels: ['high'],
  });
  const picker = await backend.models({ session: 'chat' }, true);
  expect(picker.models[0].id).not.toBe(picker.models[1].id);
  await backend.choose('chat', { model: picker.models[1].id, level: 'high' });
  expect(fake.prepare).toHaveBeenCalledWith('chat', { provider: 'second', model: 'same', level: 'high' });
  expect(await backend.models({ session: 'chat' }, false)).toMatchObject({ now: { model: picker.models[1].id, level: 'high' } });
  expect(fake.request).toHaveBeenCalledTimes(1);
});
