import { connectHost } from './host/host';
import { start } from './start';

// The sources arrive with src/source. Until then the page has an empty list.
void connectHost().then((host) => start(host, []));
