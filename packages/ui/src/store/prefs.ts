import type { UiHost } from '@clawket/inbox';
import type { Keep } from './keep';

/** What the page remembers of a choice. Ids in a name or a value are the page's, because two computers have equal ones. */
export type PrefName =
  /** Scoped id of the seat a new conversation starts with. */
  | 'new.agent'
  | 'new.claudeInfo'
  /** By source: where it starts. */
  | `new.place/${string}`
  /** By source and Agent. */
  | `new.model/${string}/${string}`
  /** What the user has searched for, as a list in JSON. */
  | 'searches'
  /** By source: the link that stands in for it, empty while none does. Set: its marks have gone over once. */
  | `covered/${string}`;

export class Prefs {
  private all: Readonly<Record<string, string>>;

  constructor(host: UiHost, private readonly keep: Keep, private readonly changed: (all: Readonly<Record<string, string>>) => void) {
    this.all = host.prefs;
  }

  get = (name: PrefName): string | undefined => this.all[name];

  /** Without a value it is forgotten. */
  set(name: PrefName, value?: string): void {
    if (this.all[name] === value) return;
    this.hear(name, value);
    this.keep.pref(name, value);
  }

  /** Changed in another window. */
  hear(name: string, value?: string): void {
    const { [name]: _, ...others } = this.all;
    this.all = value === undefined ? others : { ...others, [name]: value };
    this.changed(this.all);
  }
}
