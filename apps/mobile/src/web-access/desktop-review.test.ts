import { desktopPairingLabels, desktopReviewNames } from './desktop-review';

it('names the controls on the computer in the same order as the phone instructions', () => {
  expect(desktopPairingLabels).toEqual({
    devices: '设备与连接', phone: '连接手机', reselect: '重新选择 Agent', generate: '生成配对码',
  });
});

const a = { backend: 'pi', title: '海报设计', id: 'private-b' } as const;
const b = { ...a, id: 'private-a' };

it('numbers repeated project titles per product in ticket order and keeps unique entries quiet', () => {
  const names = desktopReviewNames([a, { ...a, backend: 'codex' }, b, { ...b, title: 'Workshop' }]);
  expect(names.map(item => item.name)).toEqual([
    'Pi #1 · 海报设计', 'Codex · 海报设计', 'Pi #2 · 海报设计', 'Pi · Workshop',
  ]);
  expect(names[2].short).toBe('Pi #2');
  expect(desktopReviewNames([b])).toEqual([{ name: 'Pi · 海报设计', short: 'Pi' }]);
  expect(JSON.stringify(names)).not.toContain('private');
});

it('keeps the local chooser stable on refresh but uses the actual issued order on both screens', () => {
  const key = (item: typeof a | typeof b) => item.id;
  expect(desktopReviewNames([a, b], key)[0].short).toBe('Pi #2');
  expect(desktopReviewNames([b, a], key)[1].short).toBe('Pi #2');
  expect(desktopReviewNames([a, b])[0].short).toBe('Pi #1');
});

it('handles empty, normalized and truncated names through the twelfth authorized item', () => {
  expect(desktopReviewNames(Array(12).fill({ ...a, title: '' })).map(row => row.short))
    .toEqual(Array.from({ length: 12 }, (_, i) => 'Pi #' + (i + 1)));
  const title = 'Long'.repeat(24);
  const local = [{ ...a, title: title + 'A' }, { ...b, title: title + 'B' }];
  expect(desktopReviewNames(local).map(row => row.short))
    .toEqual(desktopReviewNames(local.map(row => ({ ...row, title }))).map(row => row.short));
  expect(desktopReviewNames(local)[1].short).toBe('Pi #2');
  expect(desktopReviewNames([{ ...a, title: 'Art  Room' }, { ...b, title: ' art room ' }])[0].short).toBe('Pi #1');
});
