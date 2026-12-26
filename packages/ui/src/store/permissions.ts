import { isSay, type Modes, PERMISSION_MODE_ORDER, Refused, type Route, type Text } from '@clawket/inbox';
import type { Row } from './merge';
import type { State } from './state';
import type { Store } from './store';

type Mode = Modes['modes'][number];

export const needsConfirmation = (route: Route): boolean =>
  route.how === 'no' && isSay(route.why) && route.why.say === 'route.confirmSettings';

export function canChoose(row: Row, route: Route) {
  return row.level === 'open' && row.asOf === undefined && !!row.me?.write &&
    (route.how === 'send' || needsConfirmation(route)) && !!row.host.can.permissions &&
    row.host.agents.some((seat) => seat.id === row.item.agent && seat.modes === true);
}

const unavailable = () => new Refused({ say: 'error.unsupported' });
const expired = () => new Refused({ say: 'route.confirmSettings' });
const valid = (text: Text) => typeof text === 'string' ? !!text.trim() : isSay(text) && !!text.say.trim();

/** No implied mode, including when the computer reports a custom setting. An ambiguous choice is never writable. */
function checked(result: Modes): Modes {
  if (!Array.isArray(result?.modes) || !result.modes.length || (result.now !== undefined && typeof result.now !== 'string')) {
    throw unavailable();
  }
  const ids = new Set<string>();
  const choices: Modes['modes'] = [];
  for (const mode of result.modes) {
    if (!mode || !PERMISSION_MODE_ORDER.some((id) => id === mode.id)) continue;
    if (ids.has(mode.id) || !valid(mode.name) || (mode.about !== undefined && !valid(mode.about))
        || (mode.id === 'full-access' ? mode.full !== true : mode.full !== undefined)) throw unavailable();
    ids.add(mode.id);
    choices.push(mode);
  }
  if (!choices.length) throw unavailable();
  return {
    modes: choices, now: result.requiresConfirmation ? undefined : result.now,
    requiresConfirmation: result.requiresConfirmation, unencrypted: result.unencrypted,
  };
}

function scope(state: State, key: string) {
  const { opened: row, sources, convs, access, openKey } = state;
  const conv = convs[key];
  if (openKey !== key || !row || row.key !== key || access.loading || !row.me?.write) throw new Refused({ say: 'error.viewOnly' });
  const origin = sources.find((one) => one.source === row.source);
  if (origin?.phase !== 'live' || !conv || conv.old || conv.gone || conv.epoch !== origin.epoch) throw expired();
  if (!canChoose(row, conv.route) || (conv.live && !conv.ended)) throw unavailable();
  return { source: origin.source, epoch: origin.epoch, gate: needsConfirmation(conv.route) };
}

/** A review belongs to one open conversation and one uninterrupted connection. It never changes the draft or sends. */
export async function reviewPermissions(store: Store, key: string, closed: () => boolean) {
  const start = scope(store.now(), key);
  const current = () => {
    if (closed()) throw expired();
    const now = scope(store.now(), key);
    if (now.source !== start.source || now.epoch !== start.epoch || now.gate !== start.gate) throw expired();
  };
  const read = async () => {
    current();
    const result = checked(await store.ask(start.source.id, 'permissions', { key }));
    current();
    return result;
  };
  const offered = await read();
  const snapshot = JSON.stringify(offered);
  let used = false;
  const choose = async (mode: Mode, confirmed = false) => {
    if (used || !offered.modes.includes(mode) || (mode.full && !confirmed)) throw expired();
    used = true;
    // Another client could have changed the setting since the user opened this sheet.
    const fresh = await read();
    current();
    if (JSON.stringify(fresh) !== snapshot || JSON.stringify(offered) !== snapshot) throw expired();
    const applied = checked(await store.ask(start.source.id, 'permissions', { key, mode: mode.id }));
    if (applied.requiresConfirmation || applied.now !== mode.id || !applied.modes.some((one) => one.id === mode.id && one.full === mode.full)) {
      throw new Refused({ say: 'error.uncertain' });
    }
    // A late response can refresh only the same open session. The fresh conversation owns its sending route.
    const state = store.now();
    if (state.openKey === key && state.opened?.source === start.source && state.opened.me?.write &&
        state.opened.level === 'open' && !state.access.loading && state.convs[key]?.epoch === start.epoch
        && state.sources.some((one) => one.source === start.source && one.epoch === start.epoch && one.phase === 'live')) {
      await store.refresh(key);
    }
  };
  return { ...offered, choose };
}
