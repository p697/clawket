import type { UiHost } from '@clawket/inbox';
import { verifyUpgrade } from './source/pair';
import { sourcesOf } from './source/sources';
import { start } from './start';

export function launch(host: UiHost) {
  let sources = sourcesOf(host);
  const opening = start(host, sources);
  host.on((message) => {
    if (message.t === 'link/check') return void verifyUpgrade(host, message.link);
    if (message.t !== 'sources' && message.t !== 'links') return;
    sources = sourcesOf(host, sources);
    void opening.then((store) => store.use(sources));
  });
}
