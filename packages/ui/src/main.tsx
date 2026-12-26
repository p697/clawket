import { connectHost } from './host/host';
import { sourcesOf } from './source/sources';
import { start } from './start';

void connectHost().then(async (host) => {
  let sources = sourcesOf(host);
  const opening = start(host, sources);
  host.on((message) => {
    if (message.t !== 'sources' && message.t !== 'links') return;
    sources = sourcesOf(host, sources);
    void opening.then((store) => store.use(sources));
  });
});
