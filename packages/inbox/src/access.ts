import { splitKey } from './key';
import type { AgentId, Item } from './types';

/** preview: only the last two messages. locked: only title and time. */
export type Level = 'open' | 'preview' | 'locked';

/** What this account may open. Computed by the shell only; desktop and web pass `full: true`. */
export interface Access {
  /** The subscription is not known yet: nothing is drawn as locked, and opening waits. */
  loading?: true;
  full: boolean;
  /** These three are for wording only. */
  graceUntil?: number;
  nextSwitch?: number;
  canAdd: boolean;
  rules: {
    source: string;
    agent?: AgentId;
    /** `place.id` of an assistant as the page keeps it: `scopedId(source, id)`, never the source's own id. */
    person?: string;
    main?: true;
    /** Page keys of single conversations, such as those made in the app. */
    keys?: string[];
    level: 'open' | 'preview';
  }[];
}

/** Takes a row as the page holds it. The first rule that fits decides. Without one it is locked. */
export function levelOf(access: Access, item: Item): Level {
  if (access.full || access.loading) return 'open';
  const source = splitKey(item.key)?.source;
  const rule = access.rules.find(
    (candidate) =>
      candidate.source === source &&
      (candidate.agent === undefined || candidate.agent === item.agent) &&
      (candidate.person === undefined ||
        (item.place.kind === 'person' && item.place.id === candidate.person)) &&
      (!candidate.main || item.main === true) &&
      (candidate.keys === undefined || candidate.keys.includes(item.key)),
  );
  return rule?.level ?? 'locked';
}
