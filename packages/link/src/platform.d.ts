// The few globals every host has: a browser, a WebView, Electron and Node. The package compiles
// without the DOM and Node libraries, so anything else is a type error here.
declare class TextDecoder {
  constructor(encoding?: string, options?: { fatal?: boolean });
  decode(input?: Uint8Array): string;
}
declare function setTimeout(run: () => void, ms: number): number;
declare function clearTimeout(timer: number | undefined): void;
