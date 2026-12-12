import type { Host } from './model';
// The Electron build emits the CLI adapter as its own ESM entry.
export function createDesktopHost(listener: (id: string, event: unknown) => void): Host;
