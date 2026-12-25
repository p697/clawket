import { closeSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { artifactDownloadUrl } from '@clawket/bridge-runtime/engine';
import type { Attachment } from '../backend';
import { openSafely } from '../platform/safe-open';
import { INBOUND } from './history';
import type { Local } from './local';
import { count, json, text } from './read';
import { GatewayError, type Wire } from './wire';

const LARGEST = 60 * 1024 * 1024;
const LIMIT = 45_000;
const OCTETS = 'application/octet-stream';

/** A file that a person sent, from the folder where the Gateway keeps those. */
function received(media: string, name: string): Attachment | undefined {
  // One name, never a way out of the folder.
  if (!/^[^/\\\0]+$/.test(name) || name === '.' || name === '..') return undefined;
  let path: string;
  try {
    path = realpathSync.native(join(media, 'inbound', name));
    // The folder itself may be a link that the user made, but nothing in it leads out of it.
    if (path !== join(realpathSync.native(join(media, 'inbound')), name)) return undefined;
  } catch {
    return undefined;
  }
  const file = openSafely(path);
  if (!file) return undefined;
  try {
    return file.size <= LARGEST ? { name, mime: OCTETS, data: readFileSync(file.fd) } : undefined;
  } finally {
    closeSync(file.fd);
  }
}

/** Only an address of the Gateway itself, with a ticket for this one file in it. */
async function fetched(address: unknown, gateway: string): Promise<Uint8Array | undefined> {
  const response = await fetch(artifactDownloadUrl(address, gateway), { redirect: 'error', signal: AbortSignal.timeout(LIMIT) });
  if (!response.ok || !response.body || Number(response.headers.get('content-length') ?? 0) > LARGEST) {
    await response.body?.cancel();
    return undefined;
  }
  const parts: Uint8Array[] = [];
  const reader = response.body.getReader();
  for (let size = 0; ;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(parts);
    size += value.length;
    if (size > LARGEST) {
      await reader.cancel();
      return undefined;
    }
    parts.push(value);
  }
}

/** What `artifactId` of an attachment stands for. Undefined when it is gone or too large. */
export async function fileOf({ local, wire }: { local: Local; wire: Pick<Wire, 'request'> }, session: string, id: string): Promise<Attachment | undefined> {
  if (id.startsWith(INBOUND)) return received(local.media, id.slice(INBOUND.length));
  try {
    const answer = await wire.request('artifacts.download', { sessionKey: session, artifactId: id }, LIMIT);
    const { mimeType, sizeBytes, title } = json(answer.artifact);
    if ((count(sizeBytes) ?? 0) > LARGEST) return undefined;
    const gateway = local.gateway();
    const data = answer.encoding === 'base64' && typeof answer.data === 'string' ? Buffer.from(answer.data, 'base64')
      : gateway && await fetched(answer.url, gateway.url);
    return data && { name: text(title) ?? 'file', mime: text(mimeType) ?? OCTETS, data };
  } catch (error) {
    if (error instanceof GatewayError && error.code !== 'UNAVAILABLE') return undefined;
    throw error;
  }
}
