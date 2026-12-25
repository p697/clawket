/** What goes wrong with one connection stays with it: neither the coordinator nor another source sees it. */
export function contain(work: () => void): void {
  try {
    work();
  } catch (error) {
    if (typeof __DEV__ !== 'undefined' && __DEV__) console.warn('A connection of the inbox failed', error);
  }
}
