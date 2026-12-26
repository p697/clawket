import { connectHost } from './host/host';
import { launch } from './launch';

void connectHost().then(launch);
