import type { FromHost, HostState, Insets, UiHost } from '@clawket/inbox';
import { webHost } from '../../src/host/web';

export interface Setting {
  kind: HostState['kind'];
  language: string;
  scheme: 'light' | 'dark';
  textScale: number;
  calm: boolean;
  insets: Partial<Insets>;
}
export interface ScriptedHost extends UiHost {
  set(change: Partial<Setting>): void;
  tell(message: FromHost): void;
}

/** A shell whose every setting the test decides, on top of the browser's own, which answers for the rest. */
export function scriptedHost(setting: Setting): ScriptedHost {
  const listeners = new Set<(message: FromHost) => void>();
  const host = webHost() as ScriptedHost & HostState;
  const tell = (message: FromHost) => listeners.forEach((listener) => listener(message));
  const apply = (change: Partial<Setting>) => {
    if (change.kind) host.kind = change.kind;
    if (change.language) {
      host.language = change.language;
      host.rtl = CLAWKET_LANGUAGES.some(({ code, rtl }) => code === change.language && rtl === true);
    }
    host.insets = { ...host.insets, ...change.insets };
    host.look = {
      ...host.look,
      ...(change.scheme && { scheme: change.scheme }),
      ...(change.textScale && { textScale: change.textScale }),
      ...(change.calm !== undefined && { reduceMotion: change.calm }),
    };
  };
  apply(setting);
  return Object.assign(host, {
    on(listener: (message: FromHost) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    tell,
    set(change: Partial<Setting>) {
      apply(change);
      tell({ t: 'look', look: host.look });
      tell({ t: 'insets', insets: host.insets });
      if (change.language) tell({ t: 'language', language: host.language, rtl: host.rtl });
    },
  });
}
