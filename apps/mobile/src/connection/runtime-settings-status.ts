import type { ModelSelectionState } from '@clawket/agent-protocol';

/** In-memory write uncertainty survives screen/adapter replacement, never a message log. */
export class RuntimeSettingsStatus {
  private scopes = new Map<string, { connectionId: string; revision: number; permissionsRequired?: boolean }>();
  private nextRevision = 0;

  constructor(private readonly maxScopes = 128) {}

  /** `isShared`: one selection answers every conversation of the connection, so it is the newest of any of them. */
  version(connectionId: string, sessionKey: string | null, isShared = false): number | undefined {
    if (!isShared) return this.scopes.get(JSON.stringify([connectionId, sessionKey]))?.revision;
    const revisions = [...this.scopes.values()].flatMap((scope) => (scope.connectionId === connectionId ? scope.revision : []));
    return revisions.length ? Math.max(...revisions) : undefined;
  }

  begin(connectionId: string, sessionKey: string): number {
    const key = JSON.stringify([connectionId, sessionKey]);
    if (!this.scopes.has(key) && this.scopes.size >= this.maxScopes) {
      // Never evict an unresolved permission write just to admit another one.
      throw new Error('Refresh conversations with unconfirmed settings before changing more settings.');
    }
    const revision = ++this.nextRevision;
    this.scopes.set(key, { connectionId, revision, permissionsRequired: this.scopes.get(key)?.permissionsRequired });
    return revision;
  }

  requirePermissions(connectionId: string, sessionKey: string): void {
    const key = JSON.stringify([connectionId, sessionKey]);
    if (!this.scopes.has(key)) this.begin(connectionId, sessionKey);
    this.scopes.get(key)!.permissionsRequired = true;
  }

  requiresPermissions(connectionId: string, sessionKey: string | null): boolean {
    return this.scopes.get(JSON.stringify([connectionId, sessionKey]))?.permissionsRequired === true;
  }

  confirm(connectionId: string, sessionKey: string | null, revision: number | undefined, permissionsConfirmed = false): void {
    const key = JSON.stringify([connectionId, sessionKey]);
    const scope = this.scopes.get(key);
    if (scope?.revision === revision && (!scope?.permissionsRequired || permissionsConfirmed)) this.scopes.delete(key);
  }

  /**
   * What the computer told of the settings, read when the uncertainty was at `revision`. `required`: they have to
   * be chosen again. `unknown`: it names no permissions, which does not prove that an interrupted change failed.
   * `isShared`: as in `version`. It told those of every conversation.
   */
  told(
    connectionId: string,
    sessionKey: string | null,
    { permissions }: Pick<ModelSelectionState, 'permissions'>,
    { isShared = false, revision, sessionPermissions }: { isShared?: boolean; revision: number | undefined; sessionPermissions: boolean | undefined },
  ): 'required' | 'unknown' | 'told' {
    if (sessionPermissions && permissions?.requiresConfirmation === true) {
      if (sessionKey) this.requirePermissions(connectionId, sessionKey);
      return 'required';
    }
    if (sessionPermissions && permissions?.mode == null) return 'unknown';
    if (isShared) this.confirmAll(connectionId, revision);
    else this.confirm(connectionId, sessionKey, revision, permissions?.requiresConfirmation === false);
    return 'told';
  }

  private confirmAll(connectionId: string, revision = 0): void {
    for (const [key, scope] of this.scopes) {
      if (scope.connectionId === connectionId && scope.revision <= revision && !scope.permissionsRequired) this.scopes.delete(key);
    }
  }

  clearConnection(connectionId: string): void {
    for (const [key, scope] of this.scopes) {
      if (scope.connectionId === connectionId) this.scopes.delete(key);
    }
  }
}

export const runtimeSettingsStatus = new RuntimeSettingsStatus();
