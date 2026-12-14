import { checkDigits, isKey, isPacket, newKey } from './channel';
import type { Guest } from './guest';
import type { Choice } from './phone';

// A distinct ticket and operation namespace on the existing encrypted,
// single-guest device rendezvous. No web delegation or backend key in the QR.
export function desktopTicket() {
  return 'CKD1-' + newKey().match(/.{4}/g)!.join('-');
}

export function desktopKey(text: string) {
  if (text.length > 64) return;
  const code = text.trim().toUpperCase();
  if (!/^CKD1-(?:[A-HJ-NP-Z2-9]{4}-){7}[A-HJ-NP-Z2-9]{4}$/.test(code)) return;
  const key = code.slice(5).replace(/-/g, '');
  return isKey(key) ? key : undefined;
}

export const desktopLimit = 12;
const kinds = new Set(['openclaw', 'hermes', 'codex', 'claude-code', 'pi', 'deepseek-harness']);

export async function desktopChoices(room: Guest, key: string, offer?: (enabled:boolean) => void) {
  const { status, data } = await room.call('desktop.list');
  if (status !== 200 || !isPacket(data) || data.code !== checkDigits(key) ||
      !Array.isArray(data.items) || !data.items.length || data.items.length > desktopLimit) throw Error('invalid');
  offer?.(data.follow === true);
  return parseChoices(data.items);
}

export function parseChoices(items: unknown): Choice[] {
  if (!Array.isArray(items) || items.length > desktopLimit) throw Error('invalid');
  return items.map((row): Choice => {
    if (!isPacket(row) || typeof row.backend !== 'string' || !kinds.has(row.backend) ||
        typeof row.title !== 'string' || row.title.length > 96 || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(row.title)) {
      throw Error('invalid');
    }
    return { backend: row.backend as Choice['backend'], title: row.title };
  });
}
