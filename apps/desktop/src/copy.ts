import catalog from '../../mobile/src/i18n/locales/zh-Hans/chat.json';
import { unconfirmedSendCopy } from '../../mobile/src/chat/send-confirmation';
import { sendRefusalCopy } from '../../mobile/src/chat/sendFailureNotice';
import type { Translate } from '../../mobile/src/chat/turn-model';
import type { SendRefusal } from '@clawket/agent-protocol';

// Shared wording reads from the phone's Chinese catalog, so both clients say
// the same thing (root AGENTS.md, Cross-Client Consistency Rule).
const zh = catalog as Record<string, string>;

export const t: Translate = (key, options) =>
  (zh[key] ?? key).replace(/\{\{(\w+)\}\}/g, (match, name: string) =>
    options && options[name] !== undefined ? String(options[name]) : match,
  );

export const unconfirmedSendLabel = unconfirmedSendCopy(t).label;

// The phone's line for an outdated Bridge names the phone.
export const refusalText = (code: SendRefusal) =>
  code === 'send_bridge_outdated'
    ? '暂时无法在这里继续这条对话。请更新电脑上的 Clawket，或在电脑上打开 Codex。'
    : sendRefusalCopy(code, t);
