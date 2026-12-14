import { officialRelayEndpoints } from '../../../../../packages/bridge-core/src/official-relay';
import type { Choice } from '../../web-access/phone';
import { desktopKey } from '../../web-access/desktop-ticket';
import { desktopPayload, pairDesktop } from './desktop-pairing';

const kinds: Choice['backend'][] = ['openclaw', 'hermes', 'codex', 'claude-code', 'pi', 'deepseek-harness'];
function qr(backend: Choice['backend']) {
  const { registryUrl, relayUrl } = officialRelayEndpoints(backend);
  return JSON.stringify(backend === 'hermes'
    ? { version: 1, kind: 'clawket_hermes_pair', backend, transport: 'relay', server: registryUrl,
        bridgeId: 'fixture', accessCode: 'temporary', relayUrl }
    : { v: 2, k: 'cp', b: backend === 'openclaw' ? undefined : backend, s: registryUrl, g: 'fixture', a: 'temporary' });
}
it.each(kinds)('accepts the official %s invitation only for its own backend', backend => {
  expect(desktopPayload(qr(backend), backend).relay?.accessCode).toBe('temporary');
  expect(() => desktopPayload(qr(backend), backend === 'hermes' ? 'openclaw' : 'hermes')).toThrow();
});
it('rejects web delegation, six comparison digits, custom hosts, Preview and credential substitution', () => {
  for (const prefix of ['CKW1-', 'CKP1-', '123456']) {
    expect(desktopKey(prefix + Array(8).fill('ABCD').join('-'))).toBeUndefined();
  }
  for (const patch of [{ b: 'unknown' }, { t: 'secret' }, { p: 'secret' }, { relayUrl: 'ws://localhost' },
    { s: 'https://registry-preview.clawket.ai' }, { s: 'https://registry.clawket.ai/other' }]) {
    expect(() => desktopPayload(JSON.stringify({ ...JSON.parse(qr('openclaw')), ...patch }), 'openclaw')).toThrow();
  }
});
function fixture() {
  const choices = kinds.map(backend => ({ title: '', backend }));
  return {
    choices, selected: [0, 1, 2],
    room: { close: jest.fn(), call: jest.fn(async (_op: string, { index }: any) =>
      ({ status: 200, data: { qr: qr(kinds[index]) } })) },
    pro: () => true, current: () => true, allowed: () => true,
    progress: jest.fn(), connect: jest.fn(async () => 'online' as const),
  };
}
it('gates before requesting even one backend and allows a single free choice', async () => {
  const input = { ...fixture(), pro: () => false };
  await expect(pairDesktop(input)).rejects.toThrow();
  await pairDesktop({ ...input, selected: [1], allowed: () => false });
  expect(input.room.call).not.toHaveBeenCalled();
  await pairDesktop({ ...input, selected: [1] });
  expect(input.room.call.mock.calls).toEqual([['desktop.invite', { index: 1 }]]);
});
it('preserves independent successes and never repeats an uncertain claim', async () => {
  const input = fixture();
  input.connect.mockRejectedValueOnce(Error());
  await pairDesktop(input);
  expect(input.room.call.mock.calls.map(([, args]) => args.index)).toEqual([0, 1, 2]);
  expect(input.progress.mock.calls.filter(([, state]) => state !== 'connecting'))
    .toEqual([[0, 'failed'], [1, 'online'], [2, 'online']]);
});
it('fences a late invitation on background, entitlement loss or changed connection count', async () => {
  for (const guard of ['current', 'pro', 'allowed'] as const) {
    const input = fixture();
    let active = true;
    input[guard] = () => active;
    input.room.call.mockImplementationOnce(async () => {
      active = false;
      return { status: 200, data: { qr: qr('openclaw') } };
    });
    await pairDesktop(input);
    expect(input.connect).not.toHaveBeenCalled();
    expect(input.room.call).toHaveBeenCalledTimes(1);
  }
});
