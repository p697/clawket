import { AGENT_INSTALL_GUIDES, formatDisplayUrl, getInstallMethods } from './install-guide';

describe('agent install guides', () => {
  it('offers a desktop app only where the Bridge uses its runtime, and recommends it first', () => {
    expect(getInstallMethods('codex')).toEqual(['desktop', 'cli']);
    expect(getInstallMethods('claude-code')).toEqual(['desktop', 'cli']);
    expect(getInstallMethods('deepseek-harness')).toEqual(['desktop', 'cli']);
    expect(getInstallMethods('openclaw')).toEqual(['cli']);
    expect(getInstallMethods('hermes')).toEqual(['cli']);
    expect(getInstallMethods('pi')).toEqual(['cli']);
  });

  it('gives every product one command, and a Windows guide exactly to the macOS and Linux installers', () => {
    expect(Object.keys(AGENT_INSTALL_GUIDES).sort()).toEqual(['claude-code', 'codex', 'deepseek-harness', 'hermes', 'openclaw', 'pi']);
    for (const guide of Object.values(AGENT_INSTALL_GUIDES)) {
      expect(guide.command).not.toBe('');
      expect(guide.command.trim()).toBe(guide.command);
      expect(Boolean(guide.unixOnly)).toBe(Boolean(guide.windowsGuideUrl));
      for (const url of [guide.desktopUrl, guide.windowsGuideUrl]) {
        if (url) expect(url).toMatch(/^https:\/\/[^\s]+$/u);
      }
    }
    // Pi moved to its new npm scope; the old one is deprecated.
    expect(AGENT_INSTALL_GUIDES.pi.command).toContain('@earendil-works/pi-coding-agent');
    expect(AGENT_INSTALL_GUIDES['deepseek-harness']).toEqual({ desktopUrl: 'https://www.deepseek.com/en/harness/', command: 'npm install -g @deepseek-ai/dsh' });
  });

  it('shortens a link to what a person types on the computer', () => {
    expect(formatDisplayUrl('https://chatgpt.com/download')).toBe('chatgpt.com/download');
    expect(formatDisplayUrl('http://example.test/a')).toBe('http://example.test/a');
  });
});
