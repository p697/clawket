import type { Access, FromHost, HostCan, HostState, Insets, ToHost, UiHost } from '@clawket/inbox';
import { webHost } from '../../src/host/web';

export interface Setting {
  kind: HostState['kind'];
  language: string;
  scheme: 'light' | 'dark';
  textScale: number;
  calm: boolean;
  insets: Partial<Insets>;
  /** What the plan of the user opens. Everything by default. */
  access?: Partial<Access>;
  can?: Partial<HostCan>;
  /** The user buys what the shell offers. */
  buys?: boolean;
}
export interface ScriptedHost extends UiHost {
  set(change: Partial<Setting>): void;
  tell(message: FromHost): void;
  /** What the page has said and asked, in this order. */
  readonly heard: { t: string }[];
}

/** A shell whose every setting the test decides, on top of the browser's own, which answers for the rest. */
export function scriptedHost(setting: Setting): ScriptedHost {
  const listeners = new Set<(message: FromHost) => void>();
  const host = webHost() as ScriptedHost & HostState;
  const tell = (message: FromHost) => listeners.forEach((listener) => listener(message));
  const heard: { t: string }[] = [];
  let buys = false;
  const apply = (change: Partial<Setting>) => {
    if (change.access) host.access = { full: false, canAdd: false, rules: [], ...change.access };
    if (change.can) host.can = { ...host.can, ...change.can };
    if (change.buys !== undefined) buys = change.buys;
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
    heard,
    send: (message: ToHost) => void heard.push(message),
    ask: (async (request) => {
      heard.push(request);
      if (request.t === 'pro') return { open: buys };
      throw new Error(`Nobody answers ${request.t}`);
    }) as UiHost['ask'],
    tell,
    set(change: Partial<Setting>) {
      apply(change);
      tell({ t: 'look', look: host.look });
      tell({ t: 'insets', insets: host.insets });
      if (change.access) tell({ t: 'access', access: host.access });
      if (change.can) tell({ t: 'can', can: host.can });
      if (change.language) tell({ t: 'language', language: host.language, rtl: host.rtl });
    },
  });
}
