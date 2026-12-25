// The type check sees neither Node nor DOM, so `Buffer`, `process` or `document` in this package fails it.
// agent-protocol is compiled from source here and reads addresses with the one global every runtime has.
declare class URL {
  constructor(url: string);
  readonly host: string;
}
