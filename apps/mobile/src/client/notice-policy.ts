import { splitScoped, type Access, type LinkRef, type PushReg } from '@clawket/inbox';

export function audience(access: Access, link: LinkRef) {
  const rules = access.rules.filter(rule => rule.source === link.id && rule.level === 'open'
    && !rule.keys && !rule.person && !rule.main);
  const all = access.full || rules.some(rule => !rule.agent);
  const agents = Array.from(new Set(rules.flatMap(rule => rule.agent ? [rule.agent] : [])));
  return access.loading || (!all && !agents.length) ? undefined : all ? {} : { agents };
}

export function registration(access: Access, link: LinkRef, lang: string, token: string,
  platform: 'ios' | 'android', env: 'production' | 'sandbox', pair: { key: string; kid: string }, body = true): PushReg {
  const allowed = audience(access, link);
  if (!allowed) return { on: false };
  return {
    on: true, platform, ...(platform === 'ios' && { env }), token, ...pair, lang,
    need: true, done: true, body, ...allowed,
  };
}

export function noticeKeys(links: readonly LinkRef[], keys: string[]) {
  const bySource = new Map(links.map(link => [link.id, link.room]));
  return keys.flatMap(key => {
    const parts = splitScoped(key);
    const room = parts && bySource.get(parts.source);
    return parts && room ? [{ room, key: parts.id }] : [];
  });
}
