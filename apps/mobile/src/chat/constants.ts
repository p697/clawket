export const TOOL_STREAM_LIMIT = 50;
export const TOOL_STREAM_THROTTLE_MS = 80;
export const HISTORY_PAGE_SIZE = 50;
/** How long without a sign of life before a running reply is looked at again. */
export const PENDING_RUN_INACTIVITY_MS = 22_000;
/** A run the history calls over ends only this long after its last sign of life. */
export const HISTORY_COMPLETION_IDLE_MS = 8_000;
/** The transcript is written a moment after the reply has ended. */
export const POST_STREAM_HISTORY_REFRESH_DELAY_MS = 300;
export const RUN_RECOVERY_MIN_INTERVAL_MS = 1_500;
/** The watchdog of a run in progress: how often it looks, when it asks, and when it reconnects. */
export const RUN_WATCHDOG_INTERVAL_MS = 4_000;
export const RUN_WATCHDOG_IDLE_MS = 15_000;
export const RUN_WATCHDOG_PROBE_INTERVAL_MS = 8_000;
export const RUN_WATCHDOG_RECONNECT_MS = 45_000;
export const RUN_PROBE_LIMIT = 12;
export const MAX_IMAGES = 6;
export const APPROVE_COMMAND = 'openclaw devices approve --latest';
