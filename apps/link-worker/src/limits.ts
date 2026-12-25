import { FRAME_BYTES, ROOM_CLOSE } from '@clawket/link/limits';

const KB = 1024;
const MB = 1024 * KB;
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
export const DAY_MS = 24 * HOUR;

/** Computers that have not proved the room is theirs. A further one takes the place of the oldest. */
export const UNPROVEN = { sockets: 4, ms: 10 * SECOND } as const;
/** Devices the computer has not recognised. The time runs while the computer is there to do it. */
export const UNKEPT = { sockets: 6, ms: 20 * SECOND, bytes: FRAME_BYTES } as const;
/** Devices the computer recognised. */
export const KEPT_SOCKETS = 24;
/** All sockets of a room, with those it closed whose other side never answers. At 32,768 the runtime takes no more. */
export const ROOM_SOCKETS = 2_000;

/** What a device may send, and separately be sent. */
export const BURST_BYTES = 64 * MB;
export const BYTES_PER_MS = MB / SECOND;
/** Counted for each frame beside its bytes, so that a flood of empty ones runs out as well. */
export const FRAME_COST = 256;

/** A computer pings every 25 s. After three missed ones it is away. */
export const AWAY_MS = 75 * SECOND;

export const NEW_ROOMS = { limit: 10, ms: HOUR } as const;
/** After this long without its computer a room is deleted. */
export const ROOM_UNUSED_MS = 90 * DAY_MS;

/** Push key ids one computer registers. The list lives in its socket, where 16 KB is all there is. */
export const KEY_IDS = 256;
export const KEY_ID_BYTES = 8;
export const ACTS_PER_KEY = { limit: 10, ms: MINUTE } as const;
export const ACTS_PER_ADDRESS = { limit: 30, ms: MINUTE } as const;
/** An action: key id, nonce, at least the tag, and room for a typed answer. */
export const ACT_BYTES = { min: KEY_ID_BYTES + 12 + 16, max: 16 * KB } as const;
/** How long the computer has to answer an action. */
export const ACT_MS = 20 * SECOND;

/** Notifications of one room: so many at once, then one each `ms`. */
export const PUSHES = { burst: 60, ms: 6 * SECOND } as const;
export const PUSHES_PER_TOKEN = { limit: 30, ms: MINUTE } as const;
/** Google holds a notification for four weeks at most. */
export const NOTICE_KEEP_S = (28 * DAY_MS) / SECOND;
/** How long Apple and Google have for each answer. */
export const ANSWER_MS = 10 * SECOND;
/**
 * How long nobody signs in again after it failed. When they were busy it is as long as they ask, up
 * to `most`; without a time it is `busy`.
 */
export const SIGN_IN_AGAIN_MS = { busy: 10 * SECOND, most: 10 * MINUTE, denied: MINUTE } as const;

/** Every reason the room itself ends a socket, and its close code. */
export const ENDS = { ...ROOM_CLOSE, big: 1009, failed: 1011 } as const;
export type End = keyof typeof ENDS;
