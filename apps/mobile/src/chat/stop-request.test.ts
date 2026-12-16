import { stopNotice } from './stop-request';

it('distinguishes a request in transit from one acknowledged but not finished', () => {
  const owner = {};
  const t = (key: string) => key;
  expect(stopNotice({ owner, pending: true }, owner, t)).toEqual({
    pending: true, label: 'Requesting stop…', action: 'Requesting stop…',
  });
  expect(stopNotice({ owner, pending: false }, owner, t)).toEqual({
    pending: false, label: 'Stop requested', action: 'Request stop again',
  });
});

it('retires the notice on completion or a replacement even with the same run ID', () => {
  const owner = { runId: 'run-1' };
  const t = (key: string) => key;
  for (const pending of [true, false]) {
    expect(stopNotice({ owner, pending }, undefined, t)).toBeUndefined();
    expect(stopNotice({ owner, pending }, { ...owner }, t)).toBeUndefined();
  }
  expect(stopNotice(undefined, owner, t)).toBeUndefined();
});
