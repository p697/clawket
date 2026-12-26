import { isAbsolute } from 'node:path';
import { parseLinkJoin, type LinkAgent, type LinkJoined, type LinkJoin } from '@clawket/agent-protocol';
import type { Grant, Scope } from '@clawket/inbox';
import { fromBase64Url } from '@clawket/link';
import type { Devices } from './devices';
import { isJson } from './store/files';

import type { Pairing } from './client';
export type { Pairing };

export interface Upgrade {
  pairing: Pairing;
  phone?: LinkJoin;
}

const agents = new Set<string>(['openclaw', 'hermes', 'codex', 'claude-code', 'pi', 'deepseek-harness']);

export function readUpgrade(body: unknown, join: boolean): Upgrade | undefined {
  if (!isJson(body) || !isJson(body.pairing)) return;
  const { agent, fp, project, write, approve } = body.pairing;
  if (typeof agent !== 'string' || !agents.has(agent) || typeof fp !== 'string' || fromBase64Url(fp)?.length !== 16
    || typeof write !== 'boolean' || (project !== undefined && (typeof project !== 'string' || !isAbsolute(project)))
    || (agent === 'pi' && !project) || (approve !== undefined && typeof approve !== 'boolean')) return;
  const phone = join ? parseLinkJoin(body.phone) : undefined;
  if (join && (!phone || fromBase64Url(phone.key)?.length !== 32)) return;
  return { pairing: { agent: agent as LinkAgent, fp, project, write, approve }, phone };
}

function merge(scope: Scope, { agent, project }: Pairing): Scope {
  if (scope === 'all') return scope;
  const existing = scope.find(g => g.agent === agent);
  if (existing && !existing.roots) return scope;
  const grant: Grant = project ? { agent, roots: [...new Set([...(existing?.roots ?? []), project])] } : { agent };
  return [...scope.filter(g => g.agent !== agent), grant];
}

export class Upgrades {
  private readonly attempts = new Map<string, number[]>();

  constructor(private readonly devices: Devices) {}

  join(pairing: Pairing, phone: LinkJoin, now = Date.now()): LinkJoined {
    const { key, name, kind } = phone;
    const { agent, fp, write } = pairing;
    if (this.devices.wasRemoved({ key, from: fp })) return { ok: false, reason: 'removed' };
    const known = this.devices.byKey(key);
    if (known?.from?.includes(fp)) {
      return { ok: true, id: known.id, write: known.write, scope: known.scope };
    }
    // One device has one write flag. Preserve either old connection when merging would change its rights.
    if (known && known.write !== write && !(known.write && known.scope === 'all')) return { ok: false, reason: 'limited' };
    const attempts = (this.attempts.get(agent) ?? []).filter(t => now - t < 3_600_000);
    if (attempts.length >= 10) return { ok: false, reason: 'limited' };
    this.attempts.set(agent, [...attempts, now]);
    const scope = merge(known?.scope ?? [], pairing);
    // A previous owner decision (QR or manual restriction) always wins over another automatic upgrade.
    if (known && (known.via !== 'upgrade' || known.restricted) && scope !== known.scope) {
      return { ok: false, reason: 'limited' };
    }
    const record = this.devices.admit({
      name, key, kind, via: 'upgrade', write: known?.write ?? write, scope,
      from: [...(known?.from ?? []), fp],
      replacements: [...(known?.replacements ?? []), { agent, fp, project: pairing.project, write, approve: pairing.approve }],
      ...(agent === 'openclaw' && pairing.approve !== true && !known?.replacements?.some(r => r.agent === agent)
        && known?.scope !== 'all' && { noOpenClawApproval: true }),
    });
    return { ok: true, id: record.id, write: record.write, scope: record.scope };
  }
}
