// The type check sees neither Node nor DOM, so `Buffer`, `process` or `document` in this package fails it.
// Every runtime has these: addresses, which agent-protocol reads too, and timers.
declare class URL {
  constructor(url: string);
  readonly hash: string;
  readonly host: string;
  readonly hostname: string;
  readonly href: string;
  readonly password: string;
  readonly pathname: string;
  readonly protocol: string;
  readonly searchParams: { keys(): Iterable<string> };
  readonly username: string;
}
declare function setTimeout(run: () => void, ms: number): number;
declare function clearTimeout(timer: number | undefined): void;
