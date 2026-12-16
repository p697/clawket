type QueueOwner<Epoch> = Readonly<{ epoch: Epoch; source?: string | null }>;

/** A queue belongs to one connection lifetime, even when the same transcript
 * comes back. A missing catalog read is different from a confirmed replacement. */
export function sameQueueOwner<Epoch extends number | object>(
  original: QueueOwner<Epoch>,
  current: QueueOwner<Epoch> | null,
): boolean {
  return current !== null && original.epoch === current.epoch
    && (!original.source || current.source === undefined || original.source === current.source);
}
