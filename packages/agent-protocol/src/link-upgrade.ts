import type { BackendKind } from './descriptors';

export const LINK_UPGRADE_CAPABILITY = 'bridge.link-upgrade.v1';
export const LINK_OFFER_METHOD = 'bridge.link.offer';
export const LINK_JOIN_METHOD = 'bridge.link.join';
export type LinkAgent = Exclude<BackendKind, 'local-model'>;
export interface LinkNear { host: string; port: number }
export interface LinkOffer {
  v: 1;
  /** Public key and room, in the same base64url form as an invitation. No code crosses a Bridge. */
  key: string;
  room: string;
  relay: string;
  near: LinkNear[];
  name: string;
  agent: LinkAgent;
}
export interface LinkJoin { v: 1; key: string; name: string; kind: 'phone' }
export interface LinkFailure { ok: false; reason: 'disabled' | 'unavailable' | 'not_ready' | 'limited' | 'removed' }
export type LinkScope = 'all' | { agent: string; roots?: string[] }[];
export type LinkJoined = { ok: true; id: string; write: boolean; scope: LinkScope } | LinkFailure;

type Fields = Record<string, unknown>;
const fields = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const key = (v: unknown): v is string => text(v) && /^[A-Za-z0-9_-]{43}$/.test(v);
const agents: readonly string[] = ['openclaw', 'hermes', 'pi', 'codex', 'claude-code', 'deepseek-harness'];
const failures: readonly string[] = ['disabled', 'unavailable', 'not_ready', 'limited', 'removed'];
const near = (v: unknown): boolean => fields(v) && text(v.host) && typeof v.port === 'number'
  && Number.isInteger(v.port) && v.port > 0 && v.port <= 65535;
const grant = (v: unknown): boolean => fields(v) && text(v.agent)
  && (v.roots === undefined || (Array.isArray(v.roots) && v.roots.length > 0 && v.roots.every(text)));

/** The Link client also filters addresses for private IPs before attempting a connection. */
export function parseLinkOffer(v: unknown): LinkOffer | undefined {
  if (fields(v) && v.v === 1 && key(v.key) && text(v.room) && /^[A-Za-z0-9_-]{22}$/.test(v.room)
    && text(v.relay) && /^https:\/\/[a-z0-9.-]+(?::[1-9]\d{0,4})?$/.test(v.relay)
    && Array.isArray(v.near) && v.near.length <= 4 && v.near.every(near)
    && typeof v.name === 'string' && text(v.agent) && agents.includes(v.agent)) return v as unknown as LinkOffer;
}

/** Project, permissions and Agent are decided solely on the computer. */
export function parseLinkJoin(v: unknown): LinkJoin | undefined {
  if (fields(v) && v.v === 1 && key(v.key) && text(v.name) && v.name.length <= 256 && v.kind === 'phone') {
    return { v: 1, key: v.key, name: v.name, kind: 'phone' };
  }
}

export function parseLinkJoined(v: unknown): LinkJoined | undefined {
  if (!fields(v)) return;
  if (v.ok === false && text(v.reason) && failures.includes(v.reason)) return v as unknown as LinkFailure;
  if (v.ok === true && text(v.id) && typeof v.write === 'boolean'
    && (v.scope === 'all' || (Array.isArray(v.scope) && v.scope.length > 0 && v.scope.every(grant)))) return v as unknown as LinkJoined;
}

export interface LinkUpgradeOperations {
  offer(): Promise<LinkOffer | LinkFailure>;
  join(params: LinkJoin): Promise<LinkJoined>;
}
