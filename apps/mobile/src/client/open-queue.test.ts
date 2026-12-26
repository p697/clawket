import { OpenQueue } from './open-queue';

test('retains a cold opening across renderer death and refuses stale acknowledgements', () => {
  const queue = new OpenQueue(jest.fn());
  const old = jest.fn(), current = jest.fn();
  queue.push({ do: 'pair', link: 'local-test' });
  queue.push({ do: 'pair', link: 'local-test' });
  queue.push({ do: 'conv', key: 'second' });
  queue.page(old, false, false);
  expect(old).not.toHaveBeenCalled();
  queue.page(old, true, true);
  queue.page(old, true, false);
  expect(old).toHaveBeenCalledTimes(1);
  queue.detach(old);
  queue.page(current, true, true);
  queue.opened(old);
  expect(current).toHaveBeenCalledTimes(1);
  expect(current).toHaveBeenCalledWith({ t: 'open', open: { do: 'pair', link: 'local-test' } });
  expect(queue.atRest).toBe(false);
  queue.opened(current);
  expect(current).toHaveBeenLastCalledWith({ t: 'open', open: { do: 'conv', key: 'second' } });
  queue.opened(current);
  expect(queue.atRest).toBe(true);
});

test('does not resend across a modal and consumes each share only on a matching receipt', () => {
  const queue = new OpenQueue(jest.fn());
  const send = jest.fn();
  queue.page(send, true, true);
  queue.showShare(true);
  queue.push({ do: 'share', id: 'picked', text: 'review', pics: [] });
  expect(send).not.toHaveBeenCalled();
  queue.showShare(false);
  queue.page(send, false, false);
  queue.page(send, true, true);
  queue.opened(send);
  expect(send).toHaveBeenCalledTimes(1);
  expect(queue.done('other')).toBe(false);
  expect(queue.sent('picked')).toBe(false);
  expect(queue.done('picked')).toBe(true);
  expect(queue.sent('picked')).toBe(true);
  expect(queue.sent('picked')).toBe(false);
  expect(queue.done('picked')).toBe(false);
});

test('resolves cold taps only against the saved room, never the current computer', () => {
  const queue = new OpenQueue(jest.fn());
  const send = jest.fn();
  queue.notice({ room: 'removed', key: 'openclaw:same', draft: 'obsolete' });
  queue.notice({ room: 'second', key: 'openclaw:same', draft: 'check first' });
  queue.page(send, true, true);
  expect(send).not.toHaveBeenCalled();
  const link = { room: 'second', id: 'labcdef0011223344', name: 'saved', pub: 'test', key: 'test', near: [], invited: 'example.org', relay: 'example.org' };
  queue.setLinks([{ ...link, id: 'l1234567812345678', room: 'first' }, link]);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith({ t: 'open', open: { do: 'conv', key: link.id + '/openclaw:same', draft: 'check first' } });
});

test('keeps an incoming attachment while a pairing is on top', async () => {
  const queue = new OpenQueue(jest.fn());
  const send = jest.fn();
  const pics = [{ name: 'receipt.pdf', mime: 'application/pdf', id: 'new', size: 123 }];
  const importer = jest.fn(async () => pics);
  queue.setLinks([{ room: 'known', id: 'labcdef0011223344', name: 'local', pub: 'test', key: 'test', near: [], invited: 'example.org', relay: 'example.org' }], importer);
  queue.page(send, true, true);
  queue.push({ do: 'pair', link: 'local-test' });
  const files = [{ uri: 'file:///kept.pdf', mimeType: 'application/pdf', name: 'receipt.pdf', size: 123 }];
  await queue.shareTarget?.({ id: 's', fingerprint: 'test', createdAt: 1, files, text: 'check' });
  expect(importer).toHaveBeenCalledWith(files);
  expect(send).toHaveBeenCalledTimes(1);
  queue.opened(send);
  expect(send).toHaveBeenLastCalledWith({ t: 'open', open: { do: 'share', pics, id: 's', text: 'check' } });
});
