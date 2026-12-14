import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { connectBackendPairingPayload, getConnectionRuntime } from '../connection';
import { desktopPayload } from '../connection/pairing/desktop-pairing';
import { isKey, isPacket } from './channel';
import { desktopLimit, parseChoices } from './desktop-ticket';
import { joinRoom, type Guest } from './guest';

const name = 'clawket.desktop.sync.v1';
const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
type Device = { key: string; anchors: string[] };

async function devices(): Promise<Device[]> {
  const value = await SecureStore.getItemAsync(name, options);
  if (!value) return [];
  const rows: unknown = JSON.parse(value);
  if (!Array.isArray(rows) || rows.length > 8 || rows.some(d => !isPacket(d) || !isKey(d.key)
    || !Array.isArray(d.anchors) || !d.anchors.length || d.anchors.length > desktopLimit ||
    d.anchors.some(id => typeof id !== 'string' || !id || id.length > 256))) throw Error();
  return rows;
}
const anchored = (d: Device) => getConnectionRuntime().getSnapshot().connections.some(c => d.anchors.includes(c.id));

export async function followDesktop(guest: Guest, anchors: string[], current: () => boolean) {
  const previous = (await devices()).filter(d => anchored(d) && !d.anchors.some(id => anchors.includes(id)));
  if (!current() || previous.length >= 8) throw Error();
  const { status, data } = await guest.call('desktop.follow');
  if (!current() || status !== 200 || !isPacket(data) || !isKey(data.key)) throw Error();
  await SecureStore.setItemAsync(name, JSON.stringify([...previous, { key: data.key, anchors }]), options);
}

export async function importNewAgents(guest: Guest, current: () => boolean) {
  if (!current()) return;
  const { status, data } = await guest.call('desktop.list');
  if (status !== 200 || !isPacket(data)) throw Error();
  for (const [index, { backend }] of parseChoices(data.items).entries()) {
    if (!current()) return;
    try {
      const reply = await guest.call('desktop.invite', { index });
      if (!current() || reply.status !== 200 || !isPacket(reply.data)) continue;
      const payload = desktopPayload(reply.data.qr, backend);
      const runtime = getConnectionRuntime();
      // A lost acknowledgement must not rotate a saved device's credentials.
      const records = runtime.getSnapshot().connections.filter(c => c.backendKind === backend && c.transportKind === 'relay');
      let known = false;
      for (const record of records) {
        const existing = (await runtime.getRuntimeConnectionRecord(record.id)).relay;
        if (existing && existing.gatewayId === payload.relay?.gatewayId && existing.serverUrl === payload.relay.serverUrl) {
          known = true;
          break;
        }
      }
      if (!current()) return;
      if (!known) await connectBackendPairingPayload({
        payload, backendKind: backend, runtime, environment: 'production', debugMode: false,
        syncCurrent: current,
      });
      if (current()) await guest.call('desktop.saved', { index });
    } catch { /* A different Agent may still be available. Never replay an invitation. */ }
  }
}

export function useDesktopSync(enabled: boolean) {
  const permitted = useRef(enabled);
  permitted.current = enabled;
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let running = false;
    let foreground = AppState.currentState === 'active';
    let timer: ReturnType<typeof setTimeout>;
    let socket: Guest | undefined;
    const live = () => active && foreground && permitted.current;
    async function refresh() {
      if (!live() || running) return;
      running = true;
      try {
        for (const device of await devices()) {
          if (!live()) break;
          if (!anchored(device)) continue;
          await new Promise<void>((resolve) => {
            socket = joinRoom(device.key, 'phone', {
              opened(guest) {
                void importNewAgents(guest, () => live() && socket === guest && anchored(device))
                  .catch(() => {}).finally(() => guest.close());
              },
              closed() { socket = undefined; resolve(); },
            });
          });
        }
      } catch { /* Unavailable secure storage or transport. */ }
      finally {
        running = false;
        if (live()) timer = setTimeout(() => void refresh(), 60000);
      }
    }
    const sub = AppState.addEventListener('change', state => {
      foreground = state === 'active';
      clearTimeout(timer);
      if (foreground) void refresh();
      else socket?.close();
    });
    void refresh();
    return () => { active = false; clearTimeout(timer); sub.remove(); socket?.close(); };
  }, [enabled]);
}
