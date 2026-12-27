export type Accent =
  'mono' | 'iceBlue' | 'jadeGreen' | 'oceanTeal' | 'sunsetOrange' | 'rosePink' | 'royalPurple';

/** How the client looks on this device. The shell resolves it from what the user set. */
export interface Look {
  mode: 'light' | 'dark' | 'system';
  /** What `mode` means right now. */
  scheme: 'light' | 'dark';
  accent: Accent;
  /** The system's text size, 0.85 to 1.6. */
  textScale: number;
  /** Text size of messages only. */
  chatFont: number;
  bubble: { style: 'solid' | 'soft' | 'glass'; opacity: number };
  /** The phone resolves these with the same theme and saved settings as the native reader. */
  chat?: {
    outgoing: string; ink: string; incoming: string; edge: string; stroke: number;
    gradient: readonly [string, string, string]; doodle: string; doodleOpacity: number;
  };
  avatars: boolean;
  usage: boolean;
  reduceMotion: boolean;
  wallpaper: { kind: 'pattern' | 'photo' | 'plain'; id?: string; blur: number; dim: number };
}
