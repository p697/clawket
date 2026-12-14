import { isKey, isPacket } from '../../mobile/src/web-access/channel';
import type { Guest } from '../../mobile/src/web-access/guest';

// Only a non-exportable signing key survives a reload. The independent
// per-visit grant, conversation data and rendezvous key never go to disk.
async function storage(mode: 'get' | 'delete' | 'put', key?: CryptoKey): Promise<CryptoKey | undefined> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('clawket-devices', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('keys');
    request.onerror = request.onblocked = () => reject(Error());
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('keys', mode === 'get' ? 'readonly' : 'readwrite');
      const store = tx.objectStore('keys');
      const job = mode === 'get' ? store.get('primary') : mode === 'put' ? store.put(key, 'primary') : store.delete('primary');
      tx.oncomplete = () => resolve(mode === 'get' ? job.result : undefined);
      tx.onabort = () => reject(Error());
      db.close();
    };
  });
}
export async function remember(guest: Guest) {
  const res = await guest.call('remember');
  if (res.status !== 200 || !isPacket(res.data) || !isKey(res.data.key)) throw Error();
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(res.data.key),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  await storage('put', key);
}
export const forget = () => storage('delete');
export async function recall() {
  const key = await storage('get');
  if (!key || key.extractable) return;
  const bytes = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode('clawket.browser.v1'));
  return Array.from(new Uint8Array(bytes), b => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b & 31]).join('');
}
