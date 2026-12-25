/** The time ran out. Whether the work was done is not known, and it may still be done. */
export class NoAnswer extends Error {
  constructor() {
    super('No answer in time');
  }
}

/** Starts work that nobody waits for, and logs its error: one that nobody catches ends the process and every run in it. */
export type Aside = (what: string, work: Promise<unknown>) => void;

/** Waits this long. The work goes on, so whoever needs its end keeps the promise. */
export async function inTime<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new NoAnswer()), ms);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}
