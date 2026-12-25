/** The only place that knows how macOS, Linux and Windows differ, and that starts one of their programs. */
export { proxyFor, userEnvironment } from './env';
export { computerName, nearName } from './name';
export { lanAddresses } from './net';
export { canOpen, openFile, openUrl } from './open';
export { makePrivate } from './private';
export { isAlive, startedAt, terminalPrograms, type TerminalProgram } from './process';
export { openSafely } from './safe-open';
export { system, type System } from './system';
export { preview, type Preview } from './thumbs';
