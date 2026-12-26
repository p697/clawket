import { isClientEnabled } from '../config/public';

/** Also runs when the user removed a connection from the previous interface. */
export async function clearPageData(action: 'reset' | 'cache' | 'remove', connectionId?: string) {
  if (!isClientEnabled()) return;
  const { pageStore, resetPage } = require('./page-disk') as typeof import('./page-disk');
  if (action === 'reset') resetPage();
  else if (action === 'cache') pageStore().clear();
  else if (connectionId) {
    const { sourceIdOf } = require('../inbox-source/ids') as typeof import('../inbox-source/ids');
    pageStore().clear(sourceIdOf(connectionId));
  }
}
