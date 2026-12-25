import type { AskCode, Say } from '@clawket/inbox';

/** What `UiHost.ask` rejects with. */
export class NoAnswer extends Error {
  constructor(
    readonly code: AskCode,
    readonly why?: Say,
  ) {
    super(code);
    this.name = 'NoAnswer';
  }
}
