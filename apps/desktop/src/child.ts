import { createDesktopHost } from './host.mjs';
import type { Job } from './process-host';

function send(data: object) {
  if (process.connected) process.send?.(data, () => {});
}
const host = createDesktopHost((id, event) => send({ event, id }));
let closing: Promise<void> | undefined;
const close = () => (closing ??= host.close());
process.once('disconnect', () => {
  void close().finally(() => process.exit());
});
process.on('message', async ({ type, n, id, project, method, params }: Job) => {
  try {
    let value;
    switch (type) {
      case 'inventory':
        value = await host.inventory();
        break;
      case 'start':
        value = await host.start(id, project);
        break;
      case 'call':
        value = await host.call(id, method, params);
        break;
      case 'invite':
        value = await host.invite(id);
        break;
      case 'close':
        await close();
        break;
    }
    send({ n, value });
  } catch (e) {
    send({ n, error: (e as { code?: string })?.code || 'unavailable' });
  }
});
