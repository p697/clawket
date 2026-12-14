import { importNewAgents } from './desktop-sync';
import { officialRelayEndpoints } from '../../../../packages/bridge-core/src/official-relay';

const mockConnect = jest.fn();
const mockRecord = jest.fn();
const mockSnapshot = jest.fn();
jest.mock('../connection', () => ({
  connectBackendPairingPayload: (input: unknown) => mockConnect(input),
  getConnectionRuntime: () => ({ getSnapshot: mockSnapshot, getRuntimeConnectionRecord: mockRecord }),
}));

function room() {
  const { registryUrl } = officialRelayEndpoints('codex');
  const qr = JSON.stringify({ v:2, k:'cp', b:'codex', s:registryUrl, g:'sample', a:'one-use' });
  const call = jest.fn(async (op: string) => {
    if (op === 'desktop.list') return {status:200, data:{items:[{backend:'codex',title:''}]}};
    if (op === 'desktop.invite') return {status:200, data:{qr}};
    return {status:200, data:{}};
  });
  mockSnapshot.mockReturnValue({connections:[]});
  mockConnect.mockReset();
  return { call, close: jest.fn() };
}
it('acknowledges additions after saving and skips an already claimed identity', async () => {
  const first = room();
  await importNewAgents(first, () => true);
  expect(mockConnect).toHaveBeenCalledWith(expect.objectContaining({
    backendKind:'codex', environment:'production', syncCurrent: expect.any(Function),
  }));
  expect(first.call.mock.calls.map(([op]) => op)).toEqual(['desktop.list','desktop.invite','desktop.saved']);
  const next = room();
  mockSnapshot.mockReturnValue({connections:[{id:'prior',backendKind:'codex',transportKind:'relay'}]});
  mockRecord.mockResolvedValue({relay:{serverUrl:officialRelayEndpoints('codex').registryUrl, gatewayId:'sample'}});
  await importNewAgents(next, () => true);
  expect(mockConnect).not.toHaveBeenCalled();
  expect(next.call.mock.calls.at(-1)?.[0]).toBe('desktop.saved');
});
it('stops before claim on lost permission and never acknowledges failed claims', async () => {
  const first = room();
  await importNewAgents(first, () => first.call.mock.calls.length < 2);
  expect(mockConnect).not.toHaveBeenCalled();
  const later = room();
  mockConnect.mockRejectedValueOnce(Error());
  await importNewAgents(later, () => true);
  expect(later.call.mock.calls.map(([op]) => op)).toEqual(['desktop.list','desktop.invite']);
});
