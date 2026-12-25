import { addressBytes, addressText, isPrivateAddress, type Address } from './address';
import { fromBase64Url, join, toBase64Url, utf8, view } from './bytes';
import { LinkError } from './errors';
import { ADDRESSES } from './limits';

/** The secret part follows `#`, which a browser never sends to a server. */
const PAGE = 'https://web.clawket.ai/link';
const VERSION = 1;
/** `host[:port]`, lower case. The scheme is always https. */
const RELAY_HOST = /^(?=[^:]{1,253}(?::|$))[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*(?::([1-9]\d{0,4}))?$/;

/** An official relay by name, because its address belongs to the build, or the origin of someone's own. */
export type InviteRelay = 'production' | 'preview' | { origin: string };

export interface Invite {
  /** The computer's public key, 32 bytes. This and the next two are base64url. */
  pub: string;
  /** 16 bytes. */
  room: string;
  /** 16 bytes, good once and for five minutes. Whoever has it can claim it. */
  code: string;
  relay: InviteRelay;
  near: Address[];
}

/**
 * The address behind the QR. Bytes:
 * `u8 1 | public key 32 | room 16 | code 16 | relay | u8 count | count x (u8 4 or 6 | address | u16be port)`,
 * relay `u8 0` production, `u8 1` preview, or `u8 2 | u8 length | host[:port]`.
 */
export function writeInvite(invite: Invite): string {
  const bytes = join([
    new Uint8Array([VERSION]),
    exactly(invite.pub, 32),
    exactly(invite.room, 16),
    exactly(invite.code, 16),
    relayBytes(invite.relay),
    new Uint8Array([invite.near.length]),
    ...invite.near.map(nearBytes),
  ]);
  if (invite.near.length > ADDRESSES) throw new LinkError('bad_invite');
  return `${PAGE}#${VERSION}.${toBase64Url(bytes)}`;
}

/**
 * Reads what a camera, a picture or a link gave. `newer` means this app has to be updated first;
 * undefined means it is no invitation. An address on the open internet is left out.
 */
export function readInvite(text: string): Invite | 'newer' | undefined {
  const [, version, body] = /^https:\/\/web\.clawket\.ai\/link#([1-9]\d{0,2})\.([\w-]{1,1000})$/.exec(text.trim()) ?? [];
  if (!version || !body) return undefined;
  if (Number(version) > VERSION) return 'newer';
  const bytes = fromBase64Url(body);
  return bytes && readBytes(bytes);
}

function readBytes(bytes: Uint8Array): Invite | 'newer' | undefined {
  let at = 0;
  const take = (count: number): Uint8Array => {
    if (at + count > bytes.length) throw new LinkError('bad_invite');
    at += count;
    return bytes.subarray(at - count, at);
  };
  const byte = () => take(1)[0]!;
  const readRelay = (): InviteRelay => {
    const kind = byte();
    if (kind === 0) return 'production';
    if (kind === 1) return 'preview';
    const host = kind === 2 ? String.fromCharCode(...take(byte())) : '';
    if (!isRelayHost(host)) throw new LinkError('bad_invite');
    return { origin: `https://${host}` };
  };
  const readNear = (): Address => {
    const family = byte();
    if (family !== 4 && family !== 6) throw new LinkError('bad_invite');
    const host = addressText(take(family === 4 ? 4 : 16));
    const port = view(take(2)).getUint16(0);
    if (port === 0) throw new LinkError('bad_invite');
    return { host, port };
  };
  try {
    const version = byte();
    if (version !== VERSION) return version > VERSION ? 'newer' : undefined;
    const pub = toBase64Url(take(32));
    const room = toBase64Url(take(16));
    const code = toBase64Url(take(16));
    const relay = readRelay();
    const count = byte();
    if (count > ADDRESSES) return undefined;
    const near = Array.from({ length: count }, readNear);
    if (at !== bytes.length) return undefined;
    return { pub, room, code, relay, near: near.filter(({ host }) => isPrivateAddress(host)) };
  } catch {
    return undefined;
  }
}

function isRelayHost(host: string): boolean {
  const match = RELAY_HOST.exec(host);
  return match !== null && Number(match[1] ?? 443) <= 65_535;
}

/** The `host[:port]` of a relay's origin, when it is one. */
export function relayHost(origin: string): string | undefined {
  const host = /^https:\/\/(.+)$/.exec(origin)?.[1];
  return host !== undefined && isRelayHost(host) ? host : undefined;
}

function relayBytes(relay: InviteRelay): Uint8Array {
  if (relay === 'production') return new Uint8Array([0]);
  if (relay === 'preview') return new Uint8Array([1]);
  const host = relayHost(relay.origin);
  if (host === undefined || host.length > 255) throw new LinkError('bad_invite');
  return join([new Uint8Array([2, host.length]), utf8(host)]);
}

function nearBytes({ host, port }: Address): Uint8Array {
  const address = addressBytes(host);
  if (!address || !isPrivateAddress(host) || !Number.isInteger(port) || port < 1 || port > 65_535) throw new LinkError('bad_invite');
  const end = new Uint8Array(2);
  view(end).setUint16(0, port);
  return join([new Uint8Array([address.length === 4 ? 4 : 6]), address, end]);
}

function exactly(text: string, length: number): Uint8Array {
  const bytes = fromBase64Url(text);
  if (bytes?.length !== length) throw new LinkError('bad_invite');
  return bytes;
}
