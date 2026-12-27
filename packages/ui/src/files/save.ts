import type { UiHost } from '@clawket/inbox';
import { encoded } from '../store/attachments';
import { newNonce } from '../store/bytes';
import type { Loaded } from './fetch';

const PIECE = 255 * 1024;
export async function save(host: UiHost, name: string, { url, blob }: Loaded, then: 'save' | 'preview' | 'share', check?: () => void) {
  check?.();
  if (host.kind !== 'phone') {
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    return;
  }
  const id = newNonce();
  const mime = blob.type.split(';')[0] || 'application/octet-stream';
  let at = 0;
  do {
    const chunk = blob.slice(at, at + PIECE);
    const data = await encoded(chunk);
    const more = at + chunk.size < blob.size;
    const ask = { t: 'file', id, mime, name, then, at, data, more } as const;
    check?.();
    await host.ask(ask);
    at += chunk.size;
  } while (at < blob.size);
}
