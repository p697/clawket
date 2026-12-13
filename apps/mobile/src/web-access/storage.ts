import * as SecureStore from 'expo-secure-store';
import { maxComputers, parseComputer, parseComputers, type Computer } from './phone';

// Short-lived controller keys never join profile backups, navigation state
// or analytics. The host rechecks its own deadline and grants independently.
const id = 'clawket.web.computers.v1';
const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
let pending = Promise.resolve();

function update(change: (current: Computer[]) => Computer[]) {
  const work = pending.then(async () => {
    const raw = await SecureStore.getItemAsync(id, options);
    const next = change(parseComputers(raw, Date.now()));
    const encoded = JSON.stringify(next);
    if (next.length > maxComputers) throw Error('list_full');
    if (!next.length) {
      if (raw !== null) await SecureStore.deleteItemAsync(id, options);
    } else if (encoded !== raw) await SecureStore.setItemAsync(id, encoded, options);
    return next;
  });
  pending = work.then(
    () => {},
    () => {},
  );
  return work;
}

export const computers = () => update((current) => current);
export const removeComputer = (key: string) =>
  update((current) => current.filter((item) => item.key !== key));
export const rememberComputer = (value: Computer) =>
  update((current) => {
    const computer = parseComputer(value, Date.now());
    if (!computer) throw Error('invalid_computer');
    return [computer, ...current.filter((item) => item.key !== computer.key)];
  });
