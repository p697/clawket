import { canonicalizeOfficialRelayUrl, officialRelayEndpoints } from '../../../../../packages/bridge-core/src/official-relay';
import { isPacket } from '../../web-access/channel';
import type { Guest } from '../../web-access/guest';
import type { Choice } from '../../web-access/phone';
import { parseQRPayload } from './qrPayload';

// Group pairing is deliberately narrower than the legacy QR parser. A
// remote desktop cannot substitute a custom URL, local credential or backend.
export function desktopPayload(raw: unknown, backend: Choice['backend']) {
  if (typeof raw !== 'string' || raw.length > 4096) throw Error('invalid');
  const wire: unknown = JSON.parse(raw);
  if (!isPacket(wire) || (backend === 'hermes'
    ? wire.kind !== 'clawket_hermes_pair' || wire.version !== 1 || wire.backend !== 'hermes' || wire.transport !== 'relay'
    : wire.k !== 'cp' || wire.v !== 2 || (wire.b ?? 'openclaw') !== backend)) throw Error('invalid');
  const payload = parseQRPayload(raw);
  const expected = officialRelayEndpoints(backend);
  const relay = payload?.relay;
  if (!payload || (payload.backendKind ?? 'openclaw') !== backend || !relay?.accessCode ||
      payload.token || payload.password || payload.bootstrap || payload.hermes || relay.clientToken ||
      relay.serverUrl !== expected.registryUrl ||
      (relay.relayUrl && canonicalizeOfficialRelayUrl(relay.relayUrl, backend, 'production') !== expected.relayUrl))
    throw Error('invalid');
  return payload;
}

export type PairOutcome = 'online' | 'saved' | 'failed';

// Consume only the user's selection, once, in order. Each save activates
// and probes a different backend. Never race two activations or retry a claim.
export async function pairDesktop(input: {
  room: Guest;
  choices: Choice[];
  selected: number[];
  current(): boolean;
  allowed(): boolean;
  pro(): boolean;
  connect(payload: ReturnType<typeof desktopPayload>, backend: Choice['backend'], index: number): Promise<'online' | 'saved'>;
  progress(index: number, result: PairOutcome | 'connecting'): void;
}) {
  const { room, choices, selected, current, allowed, pro, connect, progress } = input;
  if (!selected.length || selected.length > 1 && !pro() || new Set(selected).size !== selected.length ||
      selected.some(i => !Number.isInteger(i) || !choices[i])) throw Error('invalid_selection');
  for (const index of selected) {
    if (!current() || !allowed() || (selected.length > 1 && !pro())) return;
    const { backend } = choices[index];
    progress(index, 'connecting');
    let outcome: PairOutcome = 'failed';
    try {
      const { status, data } = await room.call('desktop.invite', { index });
      if (status !== 200 || !isPacket(data)) throw Error('unavailable');
      const payload = desktopPayload(data.qr, backend);
      if (!current() || !allowed() || (selected.length > 1 && !pro())) return;
      outcome = await connect(payload, backend, index);
    } catch { /* preserve earlier connections and continue with the next scope */ }
    if (current()) progress(index, outcome);
  }
}
