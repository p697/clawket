import { isAbsolute } from 'node:path';
import { parseLinkJoin, type LinkAgent, type LinkJoined, type LinkJoin } from '@clawket/agent-protocol';
import type { Grant, Scope } from '@clawket/inbox';
import { fromBase64Url } from '@clawket/link';
import { isMoves, type Devices, type Replacement } from './devices';
import { isJson } from './store/files';

import type { Pairing } from './client';
import type { Receiver } from './permissions';
import type { Hub } from './gate';
import { gatewayOrigin } from './target';
export type { Pairing };

export interface Upgrade {
  pairing: Pairing;
  phone?: LinkJoin;
}

const agents = new Set<string>(['openclaw', 'hermes', 'codex', 'claude-code', 'pi', 'deepseek-harness']);

export function readUpgrade(body: unknown, join: boolean): Upgrade | undefined {
  if (!isJson(body) || !isJson(body.pairing)) return;
  const { agent, fp, project, write, approve, moves, endpoint } = body.pairing;
  if (typeof agent !== 'string' || !agents.has(agent) || typeof fp !== 'string' || fromBase64Url(fp)?.length !== 16
    || typeof write !== 'boolean' || (project !== undefined && (typeof project !== 'string' || !isAbsolute(project)))
    || (endpoint !== undefined && (typeof endpoint !== 'string' || gatewayOrigin(agent, endpoint) !== endpoint))
    || (moves !== undefined && !isMoves(moves)) || (agent === 'pi' && !project) || (approve !== undefined && typeof approve !== 'boolean')) return;
  const phone = join ? parseLinkJoin(body.phone) : undefined;
  if (join && (!phone || fromBase64Url(phone.key)?.length !== 32)) return;
  return { pairing: { agent: agent as LinkAgent, fp, project, write, approve, moves, endpoint }, phone };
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

  constructor(
    private readonly devices: Devices,
    private readonly hub: Pick<Hub, 'match' | 'endpoint'>,
  ) {}

  private keys({ agent, project, moves, endpoint }: Replacement): string[] | undefined {
    if (agent === 'openclaw' || agent === 'hermes') {
      return !moves && endpoint && endpoint === this.hub.endpoint?.(agent) ? [] : undefined;
    }
    // Pi's private Bridge sessions cannot be reconstructed from Pi's own index.
    if (agent === 'pi' || endpoint || !moves) return;
    return this.hub.match?.(agent, project, moves);
  }

  /** Device-local aliases. Recheck history as well as rights after a restart or a changed index. */
  history(who: Receiver) {
    const replaces: { agent: string; fp: string }[] = [];
    const was = new Map<string, string[]>();
    let tracked = false;
    for (const grant of this.devices.covered(who)) {
      tracked ||= !!grant.moves?.length;
      const keys = this.keys(grant);
      if (!keys) continue;
      const { agent, fp, moves } = grant;
      replaces.push({ agent, fp });
      keys.forEach((key, i) => was.set(key, [...(was.get(key) ?? []), fp + '/' + moves![i]!.key]));
    }
    return { replaces, was, tracked };
  }

  join(pairing: Pairing, phone: LinkJoin, now = Date.now()): LinkJoined {
    const { key, name, kind } = phone;
    const { agent, fp, write } = pairing;
    if (this.devices.wasRemoved({ key, from: fp })) return { ok: false, reason: 'removed' };
    const known = this.devices.byKey(key);
    const limited = { ok: false, reason: 'limited' } as const;
    const prior = known?.replacements?.find(grant => grant.fp === fp);
    const same = prior && prior.agent === agent && prior.project === pairing.project
      && prior.write === write && prior.approve === pairing.approve && prior.endpoint === pairing.endpoint;
    const changed = prior?.moves?.some(old => !pairing.moves?.some(current =>
      current.key === old.key && current.nativeId === old.nativeId));
    if (changed || !this.keys(pairing) || (prior && !same)) {
      if (known && prior && !prior.suspended) this.devices.replace(known.id, fp, { ...prior, suspended: true });
      return limited;
    }
    if (known?.from?.includes(fp)) {
      if (!same) return limited;
      if (prior.suspended || JSON.stringify(prior.moves) !== JSON.stringify(pairing.moves)) this.devices.replace(known.id, fp, pairing);
      return { ok: true, id: known.id, write: known.write, scope: known.scope };
    }
    if (known?.replacements?.some(one => one.agent === agent
      && (one.approve !== pairing.approve || one.endpoint !== pairing.endpoint))) return limited;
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
      replacements: [...(known?.replacements ?? []), pairing],
      ...(agent === 'openclaw' && pairing.approve !== true && !known?.replacements?.some(r => r.agent === agent)
        && known?.scope !== 'all' && { noOpenClawApproval: true }),
    });
    return { ok: true, id: record.id, write: record.write, scope: record.scope };
  }
}
