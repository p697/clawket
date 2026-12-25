import { sessionActivityAt, type AgentAdapter, type BackendKind, type Capabilities, type ProjectDescriptor } from '@clawket/agent-protocol';
import type { ItemAction, Params, Project, Result, Say } from '@clawket/inbox';

import { forgetConversationSends } from '../chat/sendRecovery';
import { runtimeSettingsStatus } from '../connection/runtime-settings-status';
import { resetSessionHistory } from '../connection/session-reset';
import { ChatCacheService } from '../services/chat-cache';
import { composerDraftStorage } from '../services/composer-drafts';
import { FreshSessions } from '../services/fresh-sessions';
import type { Accepted } from './accepted';
import type { SourceBroker } from './broker';
import type { SavedConnection, SourceCoordinator } from './connection';
import type { Listing } from './listing';
import type { Post } from './post';
import type { QueueRunner } from './queue-runner';
import { OFFLINE, refuse, TOO_LARGE, UNCERTAIN, UNSUPPORTED, whyUnchanged, whyUnread } from './refusals';
import type { Row, Rows } from './rows';
import type { CacheScope } from './transcript';

/** The Bridges take no longer one. */
const LONGEST_TITLE = 200;

type Managed = 'archive' | 'mark' | 'projects' | 'remove' | 'rename' | 'reset';
type Handlers = { [C in Managed]: (params: Params<C>) => Promise<Result<C>> };

export interface ManageDeps {
  connectionId: string;
  backend: BackendKind;
  now: () => number;
  up: () => boolean;
  capabilities: () => Capabilities;
  broker: Pick<SourceBroker, 'withActive'>;
  coordinator: Pick<SourceCoordinator, 'markSessionOpened' | 'refreshRoster'>;
  connection: Pick<SavedConnection, 'cutOff' | 'group' | 'removed'>;
  listing: Pick<Listing, 'forget' | 'mark' | 'pin'>;
  post: Post;
  rows: Rows;
  runner: QueueRunner;
  accepted: Accepted;
  /** It is on screen no longer. */
  leave: (session: string) => void;
}

/** One change of one conversation. `go` sends the one request it takes. */
interface Change {
  action: ItemAction;
  /** Undefined: this Agent cannot do it. */
  go: (adapter: AgentAdapter, scope: CacheScope) => Promise<void> | undefined;
  /**
   * Right after the answer, before anything that waits can go out. `sure`: it was made. What it returns is
   * done on this phone alone, and nobody has to wait for it but the user.
   */
  then?: (row: Row, scope: CacheScope, sure: boolean) => Promise<unknown> | void;
}

/** What the user does to a conversation besides writing in it. */
export class Manage {
  readonly handlers: Handlers = {
    archive: (params) => this.archive(params),
    mark: (params) => this.mark(params),
    projects: (params) => this.projects(params),
    remove: (params) => this.remove(params),
    rename: (params) => this.rename(params),
    reset: (params) => this.reset(params),
  };

  constructor(private readonly deps: ManageDeps) {}

  private async projects({ agent }: Params<'projects'>): Promise<Project[]> {
    const { backend, broker, capabilities, connection, connectionId, up } = this.deps;
    if (agent !== backend || !capabilities().projects) return refuse(UNSUPPORTED);
    if (!up()) return refuse(OFFLINE);
    const projects = await broker.withActive(connectionId, async (loan): Promise<ProjectDescriptor[]> => {
      const { projects: known } = loan.adapter;
      if (!known) return refuse(UNSUPPORTED);
      const asked = known.list();
      loan.written();
      return asked.catch((error: unknown) => refuse(whyUnread(error)));
    }, { errand: 'command' });
    const usedAt = new Map<string, number>();
    for (const session of connection.group?.agents.flatMap(({ sessions }) => sessions) ?? []) {
      const { project } = session;
      if (project) usedAt.set(project.id, Math.max(usedAt.get(project.id) ?? 0, sessionActivityAt(session) ?? 0));
    }
    return projects
      .filter(({ available }) => available)
      .map(({ id, name, path }) => ({ id, name, path, at: usedAt.get(id) ?? 0 }));
  }

  private async rename({ key, title }: Params<'rename'>): Promise<Result<'rename'>> {
    const name = typeof title === 'string' ? title.trim() : '';
    if (!name) return refuse({ say: 'error.empty' });
    if (name.length > LONGEST_TITLE) return refuse(TOO_LARGE);
    return this.change(key, { action: 'rename', go: (adapter, { sessionKey }) => adapter.patchSession?.(sessionKey, { title: name }) });
  }

  /** Putting one away names a row. Taking it out again names one that is not in the list any more. */
  private archive({ key, on }: Params<'archive'>): Promise<Result<'archive'>> {
    const { cutOff } = this.deps.connection;
    return this.change(key, {
      action: 'archive',
      go: (adapter, { sessionKey }) => (adapter.capabilities.sessionArchive ? adapter.archiveSession?.(sessionKey, on) : undefined),
      then: ({ session }, _, sure) => {
        if (!on) cutOff.restore(session);
        else if (sure) cutOff.drop(session);
      },
    }, on ? undefined : () => this.deps.rows.away(key));
  }

  private remove({ key }: Params<'remove'>): Promise<Result<'remove'>> {
    const { accepted, connection, connectionId, leave, listing, now } = this.deps;
    return this.change(key, {
      action: 'remove',
      go: (adapter, { sessionKey }) => adapter.deleteSession?.(sessionKey),
      then: ({ session }, { agentId, sessionKey }, sure) => {
        if (!sure) return undefined;
        connection.removed(session, now());
        // What waits for it goes nowhere now, and nothing writes its saved copy again.
        leave(session);
        forgetConversationSends(connectionId, session);
        accepted.forget(session);
        runtimeSettingsStatus.confirm(connectionId, session, runtimeSettingsStatus.version(connectionId, session), true);
        return Promise.allSettled([
          ChatCacheService.deleteMessages(connectionId, agentId, sessionKey),
          composerDraftStorage.setComposerDraft(agentId, sessionKey, '', connectionId),
          listing.forget({ agentId, key: sessionKey, session }),
        ]);
      },
    });
  }

  /** What waits was written for the conversation as it was, also when nobody knows whether it still is. */
  private reset({ key }: Params<'reset'>): Promise<Result<'reset'>> {
    const { accepted, runner } = this.deps;
    return this.change(key, {
      action: 'reset',
      go: (adapter, { agentId, sessionKey }) => (adapter.resetSession ? resetSessionHistory(adapter, agentId, sessionKey) : undefined),
      then: ({ session }, _, sure) => {
        runner.hold(session, 'abort');
        if (sure) accepted.forget(session);
      },
    });
  }

  /** On this phone only, so it needs no computer. `at` is what the user has seen: something newer stays new. */
  private async mark({ at, key, what }: Params<'mark'>): Promise<Result<'mark'>> {
    const { connection, connectionId, coordinator, listing, rows, up } = this.deps;
    const row = rows.find(key) ?? refuse(up() ? { say: 'route.gone' } : OFFLINE);
    // Of a conversation the account may only look into it may only say that it did.
    if (row.level === 'locked' || (row.level !== 'open' && what !== 'read')) return refuse({ say: 'error.locked' });
    const { descriptor, item, session } = row;
    const time = Math.min(Number(at) || 0, item.at);
    switch (what) {
      case 'read':
      case 'put':
        if (what === 'put') await listing.mark(session, time);
        if (time >= item.at) connection.cutOff.seen(session);
        await coordinator.markSessionOpened({ connectionId, key: descriptor?.key ?? session, updatedAt: time, lastActivityAt: time }, time);
        return {};
      case 'back':
        await listing.mark(session, undefined);
        return {};
      case 'pin':
      case 'unpin': {
        const main = item.main === true;
        const { agentId } = rows.scopeOf(row).scope;
        if (!main && descriptor?.allowedActions.pin !== true) return refuse(UNSUPPORTED);
        FreshSessions.settle(connectionId, agentId, session);
        await listing.pin({ agentId, key: session, main }, what === 'pin');
        return {};
      }
      default:
        return refuse(UNSUPPORTED);
    }
  }

  /** `find`: where else than in the list the row can be. */
  private async change(key: string, { action, go, then }: Change, find?: () => Row | undefined): Promise<Record<string, never>> {
    const { backend, broker, connectionId, coordinator, post, rows } = this.deps;
    const allowed = (): Row => {
      const row = post.row(key, find);
      return rows.may(row, action) ? row : refuse(action === 'rename' ? { say: 'error.renameUnsupported' } : UNSUPPORTED);
    };
    allowed();
    let rest: Promise<unknown> | void = undefined;
    await broker.withActive(connectionId, async (loan) => {
      // The account, the list or a run may have changed while it waited for its turn.
      const row = allowed();
      const { scope } = rows.scopeOf(row);
      const going = go(loan.adapter, scope) ?? refuse(UNSUPPORTED);
      // Whoever does something with a new conversation wants to keep it.
      FreshSessions.settle(connectionId, scope.agentId, scope.sessionKey);
      const why = await going.then((): Say | undefined => undefined, (error: unknown) => whyUnchanged(error) ?? UNCERTAIN);
      if (!why || why === UNCERTAIN) rest = then?.(row, scope, !why);
      // Asking the Bridge of Claude Code for its list would start Claude. It tells of a change by itself.
      if (backend !== 'claude-code') void coordinator.refreshRoster().catch(() => undefined);
      if (why) refuse(why);
    }, { errand: 'command' });
    await rest;
    return {};
  }
}
