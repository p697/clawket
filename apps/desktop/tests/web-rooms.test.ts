import { afterEach, expect, it, vi } from 'vitest';
import { forget, recall, remember } from '../src/browser-key';

afterEach(() => {
  vi.unstubAllGlobals();
});

// The browser can reject an IndexedDB operation after opening the database.
// Run the callbacks explicitly, including a late success after onblocked.
function opening(transaction: () => unknown) {
  const db = { close: vi.fn(), transaction: vi.fn(transaction) };
  const request = {
    result: db,
    onsuccess: undefined as (() => void) | undefined,
    onblocked: undefined as (() => void) | undefined,
  };
  vi.stubGlobal('indexedDB', { open: () => request });
  return { request, db };
}

it('rejects a synchronous transaction failure so the first visit can continue without storage', async () => {
  const { request, db } = opening(() => { throw Error('store missing'); });
  const result = recall();
  request.onsuccess!();
  await expect(result).rejects.toThrow();
  expect(db.close).toHaveBeenCalledTimes(1);
});

it('rejects a failed delete and closes the connection without claiming success', async () => {
  const { request, db } = opening(() => ({
    objectStore: () => ({ delete() { throw Error('read only'); } }),
  }));
  const result = forget();
  request.onsuccess!();
  await expect(result).rejects.toThrow();
  expect(db.close).toHaveBeenCalledTimes(1);
});

it('never deletes the saved computer after a blocked request has already failed', async () => {
  const { request, db } = opening(() => { throw Error('late transaction'); });
  const result = forget();
  request.onblocked!();
  await expect(result).rejects.toThrow();
  request.onsuccess!();
  expect(db.transaction).not.toHaveBeenCalled();
  expect(db.close).toHaveBeenCalledTimes(1);
});

it('does not request a desktop credential when browser storage is already denied', async () => {
  vi.stubGlobal('indexedDB', { open() { throw Error('denied'); } });
  const guest = { close: vi.fn(), call: vi.fn() };
  await expect(remember(guest)).rejects.toThrow();
  expect(guest.call).not.toHaveBeenCalled();
});

it('preserves a key saved by another tab before asking the desktop to remember this browser', async () => {
  const tx = {
    objectStore: () => ({ get: () => ({ result: { extractable: false } }) }),
    oncomplete: undefined as (() => void) | undefined,
  };
  const { request } = opening(() => tx);
  const guest = { close: vi.fn(), call: vi.fn() };
  const result = remember(guest);
  request.onsuccess!();
  tx.oncomplete!();
  await expect(result).rejects.toThrow();
  expect(guest.call).not.toHaveBeenCalled();
});
