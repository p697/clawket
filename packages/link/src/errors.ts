export type LinkErrorCode =
  | 'bad_key' // wrong length, a low-order point, or an all-zero secret
  | 'no_key' // the key store did not answer
  | 'bad_handshake'
  | 'bad_version'
  | 'bad_frame' // does not open: forged, replayed, out of order or malformed
  | 'bad_message'
  | 'bad_invite'
  | 'bad_seal'
  | 'too_large' // one message is over its limit
  | 'limited' // too much at once, or too much before this device was recognised
  | 'slow' // the other side takes nothing, so nothing more is buffered for it
  | 'unconfirmed' // sending before the device proved that the handshake is its own
  | 'broken'; // the socket or the receiver of messages threw

/**
 * The only error this package throws. It carries a code and nothing else: an error from below
 * can quote the input it failed on, and that input can be a key, a code or a message.
 */
export class LinkError extends Error {
  readonly code: LinkErrorCode;

  constructor(code: LinkErrorCode) {
    super(code);
    this.name = 'LinkError';
    this.code = code;
  }
}

/** The code of an error of this package; `otherwise` for any other, whose text is dropped. */
export function codeOf(error: unknown, otherwise: LinkErrorCode): LinkErrorCode {
  return error instanceof LinkError ? error.code : otherwise;
}
