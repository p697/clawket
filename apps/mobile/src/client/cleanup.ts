import { isClientEnabled } from '../config/public';

/** Also runs when the user removed a connection from the previous interface. */
export async function clearPageData(action: 'reset' | 'cache' | 'remove', connectionId?: string) {
  if (!isClientEnabled()) return;
  const { pageStore, resetPage } = require('./page-disk') as typeof import('./page-disk');
  if (action === 'reset') {
    const { phoneVault } = require('../link/vault') as typeof import('../link/vault');
    const { pruneUnits } = require('../link/slots') as typeof import('../link/slots');
    await phoneVault.reset();
    await pruneUnits([]);
    resetPage();
  } else if (action === 'cache') pageStore().clear();
  else if (connectionId) {
    const { sourceIdOf } = require('../inbox-source/ids') as typeof import('../inbox-source/ids');
    pageStore().clear(sourceIdOf(connectionId));
  }
}
