import type { BackendKind } from '@clawket/agent-protocol';

/**
 * Backends with a product to install; a local model is a server the user already
 * runs, so it has no "No agent yet?" entry.
 */
export type InstallableBackendKind = Exclude<BackendKind, 'local-model'>;

/** How a product gets onto the computer: its desktop app, or its terminal installer. */
export type InstallMethod = 'desktop' | 'cli';

export type InstallGuide = Readonly<{
  /** Desktop download page, offered only where the Bridge finds the app's bundled runtime. */
  desktopUrl?: string;
  /** One-line terminal installer. */
  command: string;
  /** The command runs only on macOS and Linux; Windows follows the product's own guide. */
  unixOnly?: true;
  /** That Windows guide, opened on the phone for reading. */
  windowsGuideUrl?: string;
}>;

/**
 * Install steps for "No agent yet?" (owner decision 2026-12-01: an in-app sheet with Desktop app /
 * Command line tabs, the desktop app first, and a download link to copy rather than open, because
 * the download is for the computer, not the phone).
 *
 * Desktop apps are listed only where `bridge-runtime` uses the app's own runtime: Codex inside the
 * ChatGPT desktop app on macOS (Windows needs the CLI), and Claude Desktop's Code runtime on macOS and
 * Windows. The npm installers work on every desktop OS and need the Node.js that pairing needs anyway;
 * OpenClaw and Hermes use their official installers, which set up their own runtimes.
 */
export const AGENT_INSTALL_GUIDES: Readonly<Record<InstallableBackendKind, InstallGuide>> = Object.freeze({
  openclaw: {
    command: 'curl -fsSL https://openclaw.ai/install.sh | bash',
    unixOnly: true,
    windowsGuideUrl: 'https://docs.openclaw.ai/install',
  },
  hermes: {
    command: 'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash',
    unixOnly: true,
    windowsGuideUrl: 'https://hermes-agent.nousresearch.com/docs/getting-started/installation',
  },
  codex: {
    desktopUrl: 'https://chatgpt.com/download',
    command: 'npm install -g @openai/codex',
  },
  'claude-code': {
    desktopUrl: 'https://claude.com/download',
    command: 'npm install -g @anthropic-ai/claude-code',
  },
  pi: {
    command: 'npm install -g --ignore-scripts @earendil-works/pi-coding-agent',
  },
  // The Bridge finds the desktop app's bundled CLI on macOS only.
  'deepseek-harness': {
    desktopUrl: 'https://www.deepseek.com/en/harness/',
    command: 'npm install -g @deepseek-ai/dsh',
  },
});

/** The methods a product offers, the recommended one first. */
export function getInstallMethods(backendKind: InstallableBackendKind): readonly InstallMethod[] {
  return AGENT_INSTALL_GUIDES[backendKind].desktopUrl ? ['desktop', 'cli'] : ['cli'];
}

/** A link short enough to type on the computer: the scheme is implied by every browser. */
export function formatDisplayUrl(url: string): string {
  return url.replace(/^https:\/\//u, '');
}
