/**
 * Build value of the 4.0 engine (docs/4.0/unified-architecture.md, section 21). `build-bundle.mjs`
 * writes it in, so nothing on a user's computer can change it, and `verify-package.mjs` reads this
 * line back from the bundle and refuses to package anything but "0".
 */
const CLAWKET_ENGINE = process.env.CLAWKET_ENGINE;

const ENGINE_COMMANDS = ['link', 'engine', 'open'];

/** With the engine off, its commands answer without reading state or starting anything. */
export function refuseEngineCommand(command: string): void {
  if (CLAWKET_ENGINE !== '1' && ENGINE_COMMANDS.includes(command)) {
    throw new Error(`clawket ${command} is not available in this version.`);
  }
}
