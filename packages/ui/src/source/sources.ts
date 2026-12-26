import type { Source, UiHost } from '@clawket/inbox';
import { LinkSource } from './link';
import { shellSources } from './shell';

/** Keep every source of the previous generation, including pending messages. Only Cover hides rows. */
export function sourcesOf(host: UiHost, before: readonly Source[] = []): Source[] {
  const sources = shellSources(host, before);
  for (const link of host.links) {
    if (sources.some(({ id }) => id === link.id)) continue;
    const current = before.find(s => s instanceof LinkSource && s.matches(link));
    try { sources.push(current ?? new LinkSource(host, link)); }
    catch { host.send({ t: 'log', code: 'source.link' }); }
  }
  return sources;
}
