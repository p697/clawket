import { recipientLabels } from './recipientLabels';

const a = { title: 'Field notes', context: 'Codex', key: 'private-a' };
const b = { title: '  field  NOTES ', context: 'Pi', key: 'private-b' };
const c = { ...b, key: 'private-c' };
const labels = (rows: (typeof a)[]) => recipientLabels(rows, t => t.title, t => t.context, t => t.key);

it('keeps unique titles quiet and distinguishes only the repeated ones in the supplied rows', () => {
  const single = { ...a, title: 'Travel' };
  expect(labels([a])).toEqual(new Map());
  expect(labels([a, single, b])).toEqual(new Map([[a, { text: 'Codex' }], [b, { text: 'Pi' }]]));
});

it('keeps a visible number outside identical names without exposing private keys or relying on activity order', () => {
  expect(labels([a, c, b]).get(b)).toEqual({ text: 'Pi', ordinal: 1 });
  expect(labels([b, a, c]).get(c)).toEqual({ text: 'Pi', ordinal: 2 });
  expect(labels([b, a, c]).get(a)).toEqual({ text: 'Codex' });
  expect(JSON.stringify([...labels([a, b, c]).values()])).not.toContain('private');
});
