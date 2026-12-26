import type { UiHost } from '@clawket/inbox';
import { shellSources } from './source/shell';
import { start } from './start';

export function launch(host: UiHost) {
  let sources = shellSources(host);
  const opening = start(host, sources);
  host.on((message) => {
    if (message.t !== 'sources') return;
    sources = shellSources(host, sources);
    void opening.then((store) => store.use(sources));
  });
}
