import * as SecureStore from 'expo-secure-store';
import { parseComputers, reviewComputer, reviewVisits } from './phone';
import { computers, rememberComputer, removeComputer } from './storage';
import { newKey, phoneWindow } from './channel';
import type { Guest } from './guest';

jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}));
const desk = () => ({ machine: 'Office', code: '001234', key: newKey(), expires: Date.now() + phoneWindow });
const echo = (data: unknown): Guest => ({ call: async () => ({ status: 200, data }), close: jest.fn() });
const choice = { backend: 'codex', title: 'Project' };

beforeEach(() => {
  jest.clearAllMocks();
});

it('accepts only bounded, unexpired computer records and drops unneeded fields', () => {
  const item = desk(),
    now = Date.now();
  for (const raw of [null, '', 'bad', '[]', '{}', JSON.stringify([item, item, item, item, item])])
    expect(parseComputers(raw, now)).toEqual([]);
  const invalid = [
    { machine: ' ' },
    { machine: 'x\u202e' },
    { machine: 7 },
    { code: '4567' },
    { key: '\n' },
    { expires: now },
    { expires: now + phoneWindow * 2 },
    { expires: null },
  ];
  expect(parseComputers(JSON.stringify(invalid.map((update) => ({ ...item, ...update }))), now)).toEqual([]);
  expect(parseComputers(JSON.stringify([{ ...item, history: 'never retained' }, item]), now)).toEqual([item]);
});
it('rejects malformed encrypted reviews before they become actionable', async () => {
  const review = { machine: 'Desk', write: false, choices: [choice] };
  await expect(reviewComputer(echo(review))).resolves.toEqual(review);
  for (const patch of [
    { choices: [] },
    { choices: [{ backend: 'invented', title: 'Invalid' }] },
    { choices: Array(13).fill(choice) },
    { write: 'true' },
    { machine: null },
  ])
    await expect(reviewComputer(echo({ ...review, ...patch }))).rejects.toThrow();
  const visit = { code: '001234', id: 'a'.repeat(43), expires: Date.now() + 50000, write: false };
  await expect(reviewVisits(echo({ ...review, visits: [visit] }))).resolves.toMatchObject({
    visits: [visit],
  });
  for (const visits of [[visit, visit], [{ ...visit, write: '1' }], [{ ...visit, id: 4 }], [{}], undefined])
    await expect(reviewVisits(echo({ ...review, visits }))).rejects.toThrow();
});
it('serializes updates within this device and retires the final key', async () => {
  let raw: string | null = null;
  jest.mocked(SecureStore.getItemAsync).mockImplementation(async () => raw);
  jest.mocked(SecureStore.setItemAsync).mockImplementation(async (_key, body) => {
    raw = body;
  });
  jest.mocked(SecureStore.deleteItemAsync).mockImplementation(async () => {
    raw = null;
  });
  const first = desk(),
    second = desk();
  await Promise.all([rememberComputer(first), rememberComputer(second), removeComputer(first.key)]);
  expect(await computers()).toEqual([second]);
  const writes = jest.mocked(SecureStore.setItemAsync).mock.calls;
  expect(writes).toHaveLength(3);
  for (const [key, , options] of writes) {
    expect(key).toBe('clawket.web.computers.v1');
    expect(options).toEqual({ keychainAccessible: 6 });
  }
  expect(writes.map(([, data]) => JSON.parse(data))).toEqual([[first], [second, first], [second]]);
  await removeComputer(second.key);
  expect(raw).toBeNull();
  expect(SecureStore.deleteItemAsync).toHaveBeenCalledTimes(1);
});
it('does not silently evict another computer or swallow a protected-store error', async () => {
  jest.mocked(SecureStore.getItemAsync).mockResolvedValue(JSON.stringify(Array.from({ length: 4 }, desk)));
  await expect(rememberComputer(desk())).rejects.toThrow('list_full');
  jest.mocked(SecureStore.getItemAsync).mockRejectedValueOnce(Error('locked'));
  await expect(computers()).rejects.toThrow('locked');
  expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
  expect(SecureStore.deleteItemAsync).not.toHaveBeenCalled();
  expect(await computers()).toHaveLength(4);
});
