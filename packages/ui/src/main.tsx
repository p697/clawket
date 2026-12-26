import { connectHost } from './host/host';
import { shellSources } from './source/shell';
import { start } from './start';

void connectHost().then(async (host) => {
  let sources = shellSources(host);
  const opening = start(host, sources);
  host.on((message) => {
    if (message.t !== 'sources') return;
    sources = shellSources(host, sources);
    void opening.then((store) => store.use(sources));
  });
});
