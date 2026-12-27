import { innerKey, itemKey, type Draft, type FromHost } from '@clawket/inbox';
import type { AppServices } from '../app/services-context';
import { sourceIdOf } from '../inbox-source/ids';
import { composerDraftStorage as store } from '../services/composer-drafts';
import { destination } from './pages';
import type { PageStore } from './kept';

/** Scope both ways by connection, Agent and session, including when returning from a native Thread. */
export class Drafts {
  private known?: Map<string, string>;
  private editing?: Set<string>;
  private shown = new Map<string, string>();
  constructor(private page: PageStore, private send: (m: FromHost) => void) {}

  write(services: AppServices, key: string, draft?: Draft) {
    const target = destination(services.connections, key);
    if (!target) {
      if (key === 'new') this.page.draft(key, draft, false);
      return;
    }
    const { connectionId, agentId, sessionKey } = target;
    if (!services.canAccessRosterAgent(connectionId, agentId)) return;
    this.editing?.add(key);
    this.page.draft(key, draft, true);
    if (draft?.text) this.shown.set(key, draft.text);
    else this.shown.delete(key);
    void store.setComposerDraft(agentId, sessionKey, draft?.text ?? '', connectionId).catch(() => undefined);
  }

  stop() {
    this.known = undefined;
    this.editing = undefined;
  }

  async restore({ connections, canAccessRosterAgent }: AppServices) {
    const names = new Map<string, string>();
    const targets = connections.roster.flatMap(({ connection, agents }) => {
      const connectionId = connection.id;
      return agents.flatMap(({ agent: { agentId, mainSessionKey }, sessions }) => {
        if (!canAccessRosterAgent(connectionId, agentId)) return [];
        return [...new Set([mainSessionKey, ...sessions.map(s => s.key)])].filter(Boolean).map(sessionKey => {
          const name = store._draftKey(agentId, sessionKey, connectionId);
          names.set(name, itemKey(sourceIdOf(connectionId), innerKey(connection.backendKind, sessionKey)));
          return { agentId, sessionKey, connectionId };
        });
      });
    });
    // Roster objects change for live status and sorting too. Only new destinations need another read.
    const known = this.known;
    if (known && known.size === names.size && [...names].every(([id, key]) => known.get(id) === key)) return;
    this.known = names;
    const editing = new Set<string>();
    this.editing = editing;
    const saved = await store.readScopedDrafts(targets).catch(() => undefined);
    if (this.known !== names) return;
    this.editing = undefined;
    if (!saved) {
      this.known = undefined;
      return;
    }
    const next = new Map<string, string>();
    for (const { agentId, sessionKey, connectionId, text } of saved) {
      const key = names.get(store._draftKey(agentId, sessionKey, connectionId));
      if (key) next.set(key, text);
    }
    for (const key of names.values()) {
      // A local edit wins only in its own conversation. A partial roster cannot erase the rest.
      if (editing.has(key) || this.shown.get(key) === next.get(key)) continue;
      const text = next.get(key) ?? '';
      const { pics, shares } = this.page.attachments(key) ?? {};
      this.send({ t: 'draft', key, draft: text || pics || shares ? { text, pics, shares } : undefined });
      if (text) this.shown.set(key, text);
      else this.shown.delete(key);
    }
  }
}
