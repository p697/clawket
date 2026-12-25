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
/** What a line gets before its device is recognised. */
export const STRANGER = { bytes: 4 * KB, hellos: 3, ms: 10_000 } as const;
