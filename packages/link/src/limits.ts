const KB = 1024;
const MB = 1024 * KB;

/** One frame on any route, with its type byte and seal. */
export const FRAME_BYTES = 65_536;
/** What one frame carries of a message. */
export const PIECE_BYTES = 60_000;
/** The JSON head of a message. */
export const HEAD_BYTES = 16 * KB;
/** One message, head included. */
export const TO_ENGINE_BYTES = 32 * MB;
export const TO_DEVICE_BYTES = 48 * MB;
/** Messages under way at once in one direction, and their bytes together. */
export const PARTIAL_MESSAGES = 16;
export const PARTIAL_BYTES = 64 * MB;
/** A packed body may unpack to this many times the message limit of its direction. */
export const UNPACK_TIMES = 4;
/** Bulk bytes are asked for in ranges of this size, so other messages pass in between. */
export const RANGE_BYTES = 400_000;
/**
 * The sealed part of a notification, as text. With everything beside it that fits into the 4096
 * bytes Apple takes and the 4000 we give Google, and it holds 11 blocks, which is 2816 bytes of JSON.
 */
export const NOTICE_CHARS = 3_800;
/** Why the room closes a socket. A hint like every other word outside the encryption: it never changes what is stored. */
export const ROOM_CLOSE = {
  stranger: 4001, // the proof does not fit the room
  removed: 4003, // the computer dropped this device
  limited: 4008,
  replaced: 4011, // the same computer connected again
  slow: 4012, // no proof, no recognition or no ping in time
} as const;
/** What a line gets before its device is recognised. */
export const STRANGER = { bytes: 4 * KB, hellos: 3, ms: 10_000 } as const;
/** Lines of devices a computer keeps: the recognised ones, and apart from them the rest. */
export const LINES = { recognised: 32, unrecognised: 8 } as const;
/** Handshakes a computer computes at once. */
export const HANDSHAKES = 4;
/** The wrong code of this number closes its line. */
export const WRONG_CODES = 3;
/** Requests of one device a computer works on at once, over all its lines. One more is answered `busy`. */
export const REQUESTS = 128;
/** A device counts as in front until this long after its last ping. */
export const FRONT_MS = 45_000;
/** Local addresses in an invitation or an announcement. */
export const ADDRESSES = 4;
/** How long a device waits before it dials again, doubled each time. */
export const RETRY = { min: 500, max: 30_000 } as const;
