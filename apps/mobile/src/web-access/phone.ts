import { isKey, isPacket, phoneWindow, visitWindow, type Packet } from './channel';
import type { Guest } from './guest';

const platforms = ['openclaw', 'hermes', 'codex', 'claude-code', 'pi', 'deepseek-harness'] as const;
export type Choice = { title: string; backend: (typeof platforms)[number] };
export type Computer = { machine: string; code: string; key: string; expires: number };
export type Visit = { id: string; code: string; expires: number; write: boolean };
type Scope = { choices: Choice[]; write: boolean };
export type Association = Scope & { machine: string };
export type Review = Scope & { visits: Visit[] };

export const maxComputers = 4;
const digits = (value: unknown): value is string => typeof value === 'string' && /^[0-9]{6}$/.test(value);
const label = (value: unknown): value is string =>
  typeof value === 'string' &&
  !!value.trim() &&
  value.length <= 96 &&
  !/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(value);
const deadline = (value: unknown, duration: number, now: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > now && value <= now + duration + 60_000;

export function parseComputer(value: unknown, now: number): Computer | undefined {
  if (
    !isPacket(value) ||
    !isKey(value.key) ||
    !digits(value.code) ||
    !label(value.machine) ||
    !deadline(value.expires, phoneWindow, now)
  )
    return;
  const { key, code, machine, expires } = value;
  return { key, code, machine, expires };
}

export function parseComputers(raw: string | null, now: number): Computer[] {
  if (!raw || raw.length > 4096) return [];
  try {
    const list: unknown = JSON.parse(raw);
    if (!Array.isArray(list) || list.length > maxComputers) return [];
    const unique = new Map<string, Computer>();
    for (const value of list) {
      const computer = parseComputer(value, now);
      if (computer) unique.set(computer.key, computer);
    }
    return [...unique.values()];
  } catch {
    return [];
  }
}

// A verified refusal to open an expired visit is different from losing
// contact after a request. Neither case should retry an approval.
export class VisitUnavailable extends Error {}

export async function ask(guest: Guest, op: string, body: Packet = {}): Promise<Packet> {
  const reply = await guest.call(op, body);
  if (op === 'allow' && reply.status === 409 && isPacket(reply.data) && reply.data.error === 'web_expired')
    throw new VisitUnavailable();
  if (reply.status !== 200 || !isPacket(reply.data)) throw Error('unavailable');
  return reply.data;
}

function parseScope(value: Packet): Scope {
  if (
    !Array.isArray(value.choices) ||
    !value.choices.length ||
    value.choices.length > 12 ||
    typeof value.write !== 'boolean'
  )
    throw Error('invalid_scope');
  const choices = value.choices.map((item: unknown): Choice => {
    const backend = platforms.find((name) => isPacket(item) && item.backend === name);
    if (!backend || !isPacket(item) || typeof item.title !== 'string' || item.title.length > 144)
      throw Error('invalid_choice');
    const title = item.title.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, ' ').trim();
    return { backend, title: title || backend };
  });
  return { choices, write: value.write };
}

export async function reviewComputer(guest: Guest): Promise<Association> {
  const result = await ask(guest, 'review');
  if (!label(result.machine)) throw Error('invalid_machine');
  return { ...parseScope(result), machine: result.machine };
}

export async function reviewVisits(guest: Guest): Promise<Review> {
  const result = await ask(guest, 'review');
  if (!Array.isArray(result.visits) || result.visits.length > 8) throw Error('invalid_visits');
  const now = Date.now();
  const visits = result.visits
    .map((item: unknown): Visit => {
      if (
        !isPacket(item) ||
        typeof item.id !== 'string' ||
        !/^[a-zA-Z0-9_-]{43}$/.test(item.id) ||
        typeof item.write !== 'boolean' ||
        !digits(item.code) ||
        !deadline(item.expires, visitWindow + 60_000, now - 60_000)
      )
        throw Error('invalid_visit');
      return { id: item.id, write: item.write, expires: item.expires, code: item.code };
    })
    .filter((item) => item.expires > now);
  if (new Set(visits.map((v) => v.id)).size !== visits.length) throw Error('duplicate_visits');
  return { ...parseScope(result), visits };
}
