import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { coverCrop, mountBreezeMotion, parseObjectPosition } from '../src/breeze-motion';
// @ts-expect-error Plain build script without type declarations.
import { bundleBreezeMotion, generatedPath, renderGeneratedModule } from '../breeze-motion-script.mjs';

describe('living welcome painting', () => {
  it('maps a covered box to the visible part of the painting', () => {
    // The 1.5 painting in a 1.32 box loses width; 30% keeps the cat side.
    const crop = coverCrop(1320, 1000, 1200, 800, 0.3, 0.5);
    expect(crop.height).toBeCloseTo(1);
    expect(crop.y).toBeCloseTo(0);
    expect(crop.width).toBeCloseTo(1.32 / 1.5);
    expect(crop.x).toBeCloseTo((1 - 1.32 / 1.5) * 0.3);
    // A wide strip loses height and stays centred.
    const strip = coverCrop(2320, 1000, 1200, 800);
    expect(strip.width).toBeCloseTo(1);
    expect(strip.height).toBeCloseTo(1.5 / 2.32);
    expect(strip.y).toBeCloseTo((1 - 1.5 / 2.32) / 2);
    // Unmeasured boxes and images show the whole painting rather than dividing by zero.
    expect(coverCrop(0, 0, 1200, 800)).toEqual({ x: 0, y: 0, width: 1, height: 1 });
    expect(coverCrop(100, 100, 0, 0)).toEqual({ x: 0, y: 0, width: 1, height: 1 });
  });

  it('reads percentage object positions and centres anything else', () => {
    expect(parseObjectPosition('30% 50%')).toEqual([0.3, 0.5]);
    expect(parseObjectPosition('0% 100%')).toEqual([0, 1]);
    expect(parseObjectPosition('150% -20%')).toEqual([1, 0]);
    for (const other of ['', 'left top', '12px 4px', undefined, null]) {
      expect(parseObjectPosition(other)).toEqual([0.5, 0.5]);
    }
  });

  it('stays a static picture without a browser', () => {
    const stop = mountBreezeMotion({} as HTMLElement, {} as HTMLImageElement);
    expect(stop).toBeTypeOf('function');
    // Gusts and scroll drift fed to a static picture change nothing.
    expect(() => stop.gust(1)).not.toThrow();
    expect(() => stop.drift(1200)).not.toThrow();
    expect(() => stop()).not.toThrow();
  });

  it('ships the current engine to the Mobile WebView', async () => {
    const script = await bundleBreezeMotion();
    expect(script).toContain('mountBreezeMotion');
    // Regenerate with `node apps/desktop/breeze-motion-script.mjs` after changing the engine.
    expect(await readFile(generatedPath, 'utf8')).toBe(renderGeneratedModule(script));
  });
});
