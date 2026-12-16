import catalog from '../../mobile/src/i18n/locales/zh-Hans/chat.json';
import { unconfirmedSendCopy } from '../../mobile/src/chat/send-confirmation';
import type { Translate } from '../../mobile/src/chat/turn-model';

// Shared wording reads from the phone's Chinese catalog, so both clients say
// the same thing (root AGENTS.md, Cross-Client Consistency Rule).
const zh = catalog as Record<string, string>;

export const t: Translate = (key, options) =>
  (zh[key] ?? key).replace(/\{\{(\w+)\}\}/g, (match, name: string) =>
    options && options[name] !== undefined ? String(options[name]) : match,
  );

export const unconfirmedSendLabel = unconfirmedSendCopy(t).label;
