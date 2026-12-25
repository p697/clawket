/** Waits for something the connection will tell. */
export class Until {
  private readonly waiting = new Set<() => void>();

  /** Something has changed that a condition may depend on. */
  look(): void {
    for (const wake of [...this.waiting]) wake();
  }

  /** Resolves once `isDone`, or after `limit` milliseconds. Rejects with what `isDone` throws. */
  wait(isDone: () => boolean, limit: number): Promise<void> {
    return new Promise((resolve, reject) => {
      if (isDone()) {
        resolve();
        return;
      }
      const end = () => {
        clearTimeout(timer);
        this.waiting.delete(wake);
      };
      const wake = () => {
        try {
          if (!isDone()) return;
          end();
          resolve();
        } catch (error) {
          end();
          reject(error);
        }
      };
      const timer = setTimeout(() => {
        end();
        resolve();
      }, limit);
      this.waiting.add(wake);
    });
  }
}
