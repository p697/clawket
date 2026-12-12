import type { Host, Device } from './model';
// The Electron build emits the CLI adapter as its own ESM entry.
export function createDesktopHost(
  listener: (id: string, event: unknown) => void,
  onDisconnect: (id: string) => void,
): Host & { current(id: string): Promise<Device> };
