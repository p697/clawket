import { closeSync, readFileSync, realpathSync } from 'node:fs';
import { get as getPlainly, type IncomingMessage, type RequestOptions } from 'node:http';
import { get as getSecurely } from 'node:https';
import { join } from 'node:path';
import { connect } from 'node:tls';
import { artifactDownloadUrl } from '@clawket/bridge-runtime/engine';
import type { Attachment } from '../backend';
import { openSafely } from '../platform/safe-open';
import { INBOUND } from './history';
import type { Gateway, Local } from './local';
import { count, json, text } from './read';
import { GatewayError, hasCertificate, type Wire } from './wire';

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

/** The address holds a ticket for the file, so nothing is sent before the certificate is known to be the right one. */
const connectTo = (certificate: string): NonNullable<RequestOptions['createConnection']> => ({ host, port }, ready) => {
  const socket = connect({ host: host ?? undefined, port: Number(port), rejectUnauthorized: false });
  socket.once('error', (error) => ready(error, socket));
  socket.once('secureConnect', () => {
    if (hasCertificate(socket, certificate)) ready(null, socket);
    else socket.destroy(new Error('another certificate'));
  });
  return undefined;
};

/** Only from an address of the Gateway itself, with a ticket for this one file in it. */
async function fetched(address: unknown, { certificate, url }: Gateway): Promise<Uint8Array | undefined> {
  const from = artifactDownloadUrl(address, url);
  if (certificate === null) throw new Error('unknown certificate');
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const get = from.protocol === 'https:' ? getSecurely : getPlainly;
    get(from, { signal: AbortSignal.timeout(LIMIT), ...(certificate ? { createConnection: connectTo(certificate) } : {}) }, resolve).on('error', reject);
  });
  if (response.statusCode !== 200 || Number(response.headers['content-length'] ?? 0) > LARGEST) {
    response.destroy();
    return undefined;
  }
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of response as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > LARGEST) return undefined;
    parts.push(part);
  }
  return Buffer.concat(parts);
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
      : gateway && await fetched(answer.url, gateway);
    return data && { name: text(title) ?? 'file', mime: text(mimeType) ?? OCTETS, data };
  } catch (error) {
    if (error instanceof GatewayError && error.code !== 'UNAVAILABLE') return undefined;
    throw error;
  }
}
