/** Does something at most once per `every` milliseconds: the first time at once, and the last time always. */
export class Pace {
  private timer?: ReturnType<typeof setTimeout>;
  private last = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly every: number,
    private readonly now: () => number,
    private readonly work: () => void,
  ) {}

  ask(): void {
    if (this.timer) return;
    const wait = this.last + this.every - this.now();
    if (wait <= 0) this.run();
    else this.timer = setTimeout(() => this.run(), wait);
  }

  cancel(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private run(): void {
    this.cancel();
    this.last = this.now();
    this.work();
  }
}
