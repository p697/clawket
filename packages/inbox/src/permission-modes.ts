import type { Modes } from './commands';

/** Presets ordered from the least to the most a user may allow. */
export const PERMISSION_MODE_ORDER = ['read-only', 'workspace', 'full-access'] as const;
const names = { 'read-only': 'ask.readOnly', workspace: 'ask.workspace', 'full-access': 'ask.fullAccess' } as const;
type State = {
  mode: string | null;
  available: boolean;
  availableModes?: readonly string[];
  requiresConfirmation?: boolean;
  unencryptedTransport?: boolean;
};

/** Ignore unknown ids, not least because a new preset may grant more access. */
export function permissionModes(state: State, legacy = false): Modes {
  const reported = state.availableModes === undefined && legacy ? PERMISSION_MODE_ORDER : state.availableModes;
  const ids = state.available && Array.isArray(reported) ? PERMISSION_MODE_ORDER.filter(id => reported.includes(id)) : [];
  const now = state.requiresConfirmation || !state.mode ? undefined :
    state.mode === 'custom' || PERMISSION_MODE_ORDER.some(id => id === state.mode) ? state.mode : undefined;
  return {
    ...(now && { now }),
    ...(state.requiresConfirmation && { requiresConfirmation: true as const }),
    ...(state.unencryptedTransport && { unencrypted: true as const }),
    modes: ids.map(id => ({
      id, name: { say: names[id] }, ...(id === 'full-access' && { full: true as const }),
    })),
  };
}
