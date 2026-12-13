import { builtInAccents, defaultAccentId } from './accents';
import { agentPalette, buildTheme, buildInterfaceTheme, resolveChatTheme } from './theme';
import {
  ControlSize,
  FontSize,
  FontWeight,
  LineHeight,
  Motion,
  Radius,
  Shadow,
  Space,
} from './tokens';

function relativeLuminance(hex: string): number {
  const channels = hex
    .slice(1)
    .match(/.{2}/g)
    ?.map((channel) => Number.parseInt(channel, 16) / 255);
  if (!channels || channels.length !== 3 || channels.some(Number.isNaN)) {
    throw new Error(`Expected a six-digit hex color, received ${hex}`);
  }
  const [red = 0, green = 0, blue = 0] = channels.map((channel) => (
    channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4
  ));
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrastRatio(foreground: string, background: string): number {
  const foregroundLuminance = relativeLuminance(foreground);
  const backgroundLuminance = relativeLuminance(background);
  const lighter = Math.max(foregroundLuminance, backgroundLuminance);
  const darker = Math.min(foregroundLuminance, backgroundLuminance);
  return (lighter + 0.05) / (darker + 0.05);
}

describe('Clawket 4.0 theme tokens', () => {
  it('exposes the canonical light and dark semantic palettes', () => {
    const accent = builtInAccents[defaultAccentId];
    const light = buildTheme('light', 'dark', accent);
    const dark = buildTheme('dark', 'light', accent);

    expect(light.colors).toMatchObject({
      canvas: '#FFFFFF',
      canvasGrouped: '#F4F4F3',
      surface: '#F2F2F1',
      surfaceFloating: '#FFFFFF',
      ink: '#171718',
      inkSecondary: '#616164',
      inkTertiary: '#69696B',
      line: '#DEDEDD',
      accent: '#171718',
      accentSoft: 'rgba(23,23,24,0.1)',
      onAccent: '#FFFFFF',
      scrim: 'rgba(0,0,0,0.4)',
      good: '#178A6A',
      goodSoft: 'rgba(23,138,106,0.12)',
      warn: '#D9791C',
      warnSoft: 'rgba(217,121,28,0.12)',
      bad: '#D64545',
      badSoft: 'rgba(214,69,69,0.12)',
    });
    expect(dark.colors).toMatchObject({
      canvas: '#19191A',
      canvasGrouped: '#111112',
      surface: '#29292B',
      surfaceFloating: '#252526',
      ink: '#F7F7F6',
      inkSecondary: '#B1B1B4',
      inkTertiary: '#A4A4A7',
      line: '#39393B',
      accent: '#F7F7F6',
      accentSoft: 'rgba(247,247,246,0.16)',
      onAccent: '#111112',
      scrim: 'rgba(0,0,0,0.4)',
      good: '#2FA07C',
      goodSoft: 'rgba(47,160,124,0.2)',
      warn: '#D07F30',
      warnSoft: 'rgba(208,127,48,0.2)',
      bad: '#E06060',
      badSoft: 'rgba(224,96,96,0.2)',
    });
    expect(agentPalette).toEqual([
      '#1F5EFF',
      '#D9791C',
      '#178A6A',
      '#E2477B',
      '#7A5AF8',
      '#1C8FA3',
      '#8A5A3C',
      '#5B6673',
    ]);
  });

  it('exposes only canonical semantic colors', () => {
    const expectedKeys = [
      'accent',
      'accentSoft',
      'bad',
      'badSoft',
      'canvas',
      'canvasGrouped',
      'good',
      'goodSoft',
      'ink',
      'inkSecondary',
      'inkTertiary',
      'line',
      'onAccent',
      'scrim',
      'surface',
      'surfaceFloating',
      'warn',
      'warnSoft',
    ];
    for (const scheme of ['light', 'dark'] as const) {
      const colors = buildTheme(scheme, scheme, builtInAccents[defaultAccentId]).colors;
      expect(Object.keys(colors).sort()).toEqual(expectedKeys);
    }
  });

  it('keeps every built-in link accent readable on its canvas', () => {
    for (const accent of Object.values(builtInAccents)) {
      const light = buildTheme('light', 'light', accent).colors;
      const dark = buildTheme('dark', 'dark', accent).colors;
      expect(contrastRatio(light.accent, light.canvas)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(dark.accent, dark.canvas)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps canonical text colors readable on each canvas', () => {
    const accent = builtInAccents[defaultAccentId];
    for (const scheme of ['light', 'dark'] as const) {
      const colors = buildTheme(scheme, scheme, accent).colors;
      expect(contrastRatio(colors.ink, colors.canvas)).toBeGreaterThanOrEqual(4.5);
      for (const surface of [colors.canvas, colors.canvasGrouped, colors.surface, colors.surfaceFloating]) {
        expect(contrastRatio(colors.inkSecondary, surface)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(colors.inkTertiary, surface)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('limits typography, spacing, weight, shape, and motion to the 3.0 values', () => {
    expect([FontSize.display, FontSize.title, FontSize.body, FontSize.secondary, FontSize.caption])
      .toEqual([28, 20, 17, 15, 13]);
    // Bubble meta (clock and delivery glyphs) is one step under the caption (A+ chat design, 2026-09-30).
    expect([FontSize.meta, LineHeight.meta]).toEqual([12, 16]);
    expect([...new Set(Object.values(FontSize))].sort((a, b) => a - b))
      .toEqual([12, 13, 15, 17, 20, 28]);
    expect([LineHeight.display, LineHeight.title, LineHeight.body, LineHeight.secondary, LineHeight.caption])
      .toEqual([34, 26, 24, 20, 18]);
    expect([...new Set(Object.values(LineHeight))].sort((a, b) => a - b))
      .toEqual([16, 18, 20, 24, 26, 34]);
    // Android's CJK fallback metrics clip Latin descenders in a 34-point display line.
    jest.isolateModules(() => {
      const { Platform } = require('react-native') as { Platform: { OS: string } };
      Platform.OS = 'android';
      const android = require('./tokens') as typeof import('./tokens');
      expect([android.LineHeight.display, android.LineHeight.title, android.LineHeight.body, android.LineHeight.secondary, android.LineHeight.caption])
        .toEqual([38, 26, 24, 20, 18]);
    });
    expect([...new Set(Object.values(FontWeight))].sort()).toEqual(['400', '600']);
    expect([...new Set(Object.values(Space))].sort((a, b) => a - b))
      .toEqual([4, 8, 12, 16, 24, 32]);
    expect(Radius).toEqual({
      bubble: 18,
      bubbleJoined: 6,
      bubbleTail: 0,
      card: 16,
      settingsGroup: 14,
      avatarRoster: 18,
      avatarHeader: 9,
      avatarSettings: 14,
      avatarSheet: 10,
      xl: 22,
      bottomSheet: 28,
      sheet: 36,
      full: 9999,
    });
    expect(ControlSize).toEqual({
      pill: 40,
      floatingButton: 44,
      settingsRow: 52,
      settingsRowComfortable: 64,
      rosterRow: 88,
    });
    expect(Motion).toEqual({
      duration: { fast: 120, normal: 200, slow: 320 },
      easing: 'easeOut',
      pressedScale: 0.96,
      pressedOpacity: 0.72,
      messageEnterOffset: 4,
      avatarWorkingLoop: 1_200,
      activityShimmer: 1_800,
      avatarDoneFade: 3_000,
      companionBreath: 1_400,
      companionGaze: 1_200,
      companionBlinkPause: 3_200,
      companionCuriosity: 9_600,
      loadingGrace: 400,
      loadingSlowHint: 6_000,
      loadingSceneRotate: 9_000,
      loadingExit: 260,
      voiceRipple: 2_600,
      send: {
        duration: 300,
        offsetX: 118,
        offsetY: 148,
        startScale: 0.94,
        startOpacity: 0.35,
        curveX: [0.23, 1, 0.32, 1],
        curveY: [0.199, 0.011, 0.279, 0.91],
      },
      morph: { duration: 150, startScale: 0.6 },
      step: { duration: 160, rise: 6 },
      status: { duration: 200, rise: 4 },
      wallpaper: { duration: 600, curve: [0.2, 0.01, 0.28, 0.91] },
    });
    expect(Shadow.floating).toEqual({
      shadowColor: '#111113',
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.04,
      shadowRadius: 5,
      elevation: 2,
    });
  });
});


describe('conversation color scope', () => {
  it.each(['light', 'dark'] as const)('keeps %s interface controls unchanged across all chat colors', (scheme) => {
    const baseline = buildInterfaceTheme(scheme, scheme, builtInAccents.iceBlue);
    for (const accent of Object.values(builtInAccents)) {
      const theme = buildInterfaceTheme(scheme, scheme, accent);
      expect(theme.colors).toEqual(baseline.colors);
      expect(resolveChatTheme(theme).colors.accent).toBe(accent[scheme].accent500);
      expect(theme.colors.onAccent).toBe(theme.colors.canvas);
    }
  });
});
