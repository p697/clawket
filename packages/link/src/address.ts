import { view } from './bytes';

/** A place on the local network where a computer listens. */
export interface Address {
  host: string;
  port: number;
}

/** The 4 or 16 bytes of an IP address in text. No names, no zones, no port. */
export function addressBytes(host: string): Uint8Array | undefined {
  return host.includes(':') ? ipv6Bytes(host) : ipv4Bytes(host);
}

function ipv4Bytes(host: string): Uint8Array | undefined {
  const parts = host.split('.');
  if (parts.length !== 4 || !parts.every((part) => /^(?:0|[1-9]\d{0,2})$/.test(part) && Number(part) < 256)) return undefined;
  return new Uint8Array(parts.map(Number));
}

function ipv6Bytes(host: string): Uint8Array | undefined {
  const [head = '', tail, ...more] = host.split('::');
  if (more.length > 0) return undefined;
  const groups = (text: string) => (text ? text.split(':') : []);
  const before = groups(head);
  const after = groups(tail ?? '');
  const missing = 8 - before.length - after.length;
  if (tail === undefined ? missing !== 0 : missing < 1) return undefined;
  const all = [...before, ...new Array<string>(missing).fill('0'), ...after];
  if (!all.every((group) => /^[0-9a-f]{1,4}$/i.test(group))) return undefined;
  const bytes = new Uint8Array(16);
  all.forEach((group, index) => view(bytes).setUint16(2 * index, parseInt(group, 16)));
  return bytes;
}

/** The one text of an address (RFC 5952), so two of them can be compared. */
export function addressText(bytes: Uint8Array): string {
  if (bytes.length === 4) return bytes.join('.');
  const groups = Array.from({ length: 8 }, (_, index) => view(bytes).getUint16(2 * index));
  let start = 0;
  let longest = 0;
  for (let from = 0; from < 8; from += 1) {
    let to = from;
    while (to < 8 && groups[to] === 0) to += 1;
    if (to - from > longest) [start, longest] = [from, to - from];
  }
  const text = (part: number[]) => part.map((group) => group.toString(16)).join(':');
  return longest < 2 ? text(groups) : `${text(groups.slice(0, start))}::${text(groups.slice(start + longest))}`;
}

/**
 * True for an address no router passes on to the internet: private, link-local, and the range
 * Tailscale uses. A computer may offer only these and a device dials only these, so neither an
 * invitation nor an announcement can send a device elsewhere. Loopback is the device itself.
 */
export function isPrivateAddress(host: string): boolean {
  const bytes = addressBytes(host);
  if (!bytes) return false;
  const [a, b] = bytes as unknown as [number, number];
  if (bytes.length === 16) return (a & 0xfe) === 0xfc || (a === 0xfe && (b & 0xc0) === 0x80);
  return a === 10
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 169 && b === 254)
    || (a === 100 && b >= 64 && b <= 127);
}
