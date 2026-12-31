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

test('what the shell can open itself never waits for the page, and keeps its turn', () => {
  const queue = new OpenQueue(jest.fn());
  const send = jest.fn(), opened = jest.fn();
  let known = false;
  const route = (open: { do: string }) => open.do !== 'home' ? 'page' as const : known ? opened : 'wait' as const;
  queue.shell(route, true);
  expect(queue.mayOfferShare).toBe(true);
  expect(queue.atRest).toBe(true);
  queue.push({ do: 'home' });
  queue.push({ do: 'conv', key: 'coding' });
  expect(opened).not.toHaveBeenCalled();
  expect(queue.wantsPage).toBe(false);
  expect(queue.atRest).toBe(false);
  known = true;
  queue.shell(route, true);
  expect(opened).toHaveBeenCalledTimes(1);
  expect(queue.wantsPage).toBe(true);
  queue.page(send, true, true);
  expect(send).toHaveBeenCalledWith({ t: 'open', open: { do: 'conv', key: 'coding' } });
  queue.opened(send);
  queue.page(send, false, false);
  expect(queue.atRest).toBe(true);
  queue.shell(route, false);
  expect(queue.atRest).toBe(false);
});

test('starts a page with the conversation of a notification, again after its renderer died, and nothing else', () => {
  const queue = new OpenQueue(jest.fn());
  const old = jest.fn(), current = jest.fn();
  const first = { do: 'conv', key: 'first' } as const;
  queue.push(first);
  queue.push({ do: 'pair', link: 'local-test' });
  expect(queue.claim(old)).toBe(first);
  // It says hello again until it is answered.
  expect(queue.claim(old)).toBe(first);
  expect(queue.claim(current)).toBeUndefined();
  queue.page(old, true, true);
  expect(old).not.toHaveBeenCalled();
  queue.detach(old);
  expect(queue.claim(current)).toBe(first);
  queue.opened(current);
  expect(queue.claim(current)).toBeUndefined();
  queue.page(current, true, true);
  expect(current).toHaveBeenCalledWith({ t: 'open', open: { do: 'pair', link: 'local-test' } });
});

test('an invitation reaches the sheet that a page without a computer starts with, and nothing else does', () => {
  const queue = new OpenQueue(jest.fn());
  const send = jest.fn();
  queue.page(send, true, false, true);
  queue.push({ do: 'pair', link: 'local-test' });
  expect(send).toHaveBeenCalledWith({ t: 'open', open: { do: 'pair', link: 'local-test' } });
  queue.opened(send);
  queue.push({ do: 'conv', key: 'first' });
  expect(send).toHaveBeenCalledTimes(1);
  expect(queue.atRest).toBe(false);
  queue.page(send, true, true);
  expect(send).toHaveBeenCalledTimes(2);

  const linked = new OpenQueue(jest.fn());
  const busy = jest.fn();
  linked.setLinks([{ id: 'desk', name: 'Studio', key: '', room: 'sample', relay: 'https://relay.invalid', near: [], pub: '', invited: '' }]);
  linked.page(busy, true, false, true);
  linked.push({ do: 'pair', link: 'local-test' });
  expect(busy).not.toHaveBeenCalled();
  linked.page(busy, true, true);
  expect(busy).toHaveBeenCalledTimes(1);
});

test('never starts a page with what the shell opens, or beneath a share', () => {
  const queue = new OpenQueue(jest.fn());
  const send = jest.fn();
  queue.shell(() => 'wait', false);
  queue.push({ do: 'conv', key: 'native' });
  expect(queue.claim(send)).toBeUndefined();
  queue.shell(() => 'page', false);
  queue.showShare(true);
  expect(queue.claim(send)).toBeUndefined();
  queue.showShare(false);
  expect(queue.claim(send)).toEqual({ do: 'conv', key: 'native' });
});
