const operations = new Set([
  'start',
  'workspace',
  'history',
  'findMessages',
  'messageContext',
  'send',
  'queue',
  'receipt',
  'answer',
  'approve',
  'abort',
  'refresh',
  'invite',
  'grant',
  'revoke',
  'create',
]);
type Stage = 'window' | 'ready' | 'render_failed' | 'boot_failed' | 'host_exit' | 'accepted' | 'failed';

export function diagnostic(stage: Stage, action?: unknown) {
  if (process.env.CLAWKET_DESKTOP_DIAGNOSTICS !== '1') return;
  if (action !== undefined && (typeof action !== 'string' || !operations.has(action))) return;
  process.stderr.write('[clawket-desktop] ' + stage + (action ? ' ' + action : '') + '\n');
}
