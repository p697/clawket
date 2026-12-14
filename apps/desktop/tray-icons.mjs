// Draws the menu-bar and tray cat from the approved Companion geometry
// (apps/mobile/src/brand/companion.json). `node tray-icons.mjs` rewrites
// assets/tray; the PNGs are committed and build.mjs only copies them.
// sharp is Mobile's build tool, hoisted to the workspace root. It is not a
// dependency of the desktop app, and nothing here runs in the app.
import sharp from 'sharp';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import geometry from '../mobile/src/brand/companion.json' with { type: 'json' };

const out = fileURLToPath(new URL('assets/tray/', import.meta.url));
const parts = geometry.parts
  .map((p) => `<path d="${p.d}"${p.transform ? ` transform="${p.transform}"` : ''}/>`)
  .join('');
const eyes = geometry.eyes
  .map((e) => `<rect x="${e.x}" y="${e.y}" width="${e.width}" height="${e.height}" rx="${e.rx}"/>`)
  .join('');

// The cat centred in a square of `size` units, `inset` units from the edge.
function place(size, inset) {
  const scale = (size - 2 * inset) / geometry.width;
  const x = inset;
  const y = (size - geometry.height * scale) / 2;
  return `translate(${x} ${y}) scale(${scale})`;
}

// macOS template image: only alpha matters. Eyes are holes; "alert" adds a
// dot with a clear ring over the right ear; "away" is the cat at rest, faint.
function template(variant) {
  const size = 18;
  const dot = variant === 'alert' ? { cx: 14.4, cy: 3.9, r: 2.9, ring: 1.3 } : undefined;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <mask id="cut" maskUnits="userSpaceOnUse" x="0" y="0" width="${size}" height="${size}">
    <rect width="${size}" height="${size}" fill="#fff"/>
    <g transform="${place(size, 0.75)}" fill="#000">${eyes}</g>
    ${dot ? `<circle cx="${dot.cx}" cy="${dot.cy}" r="${dot.r + dot.ring}" fill="#000"/>` : ''}
  </mask>
  <g mask="url(#cut)" opacity="${variant === 'away' ? 0.42 : 1}">
    <g transform="${place(size, 0.75)}" fill="#000">${parts}</g>
  </g>
  ${dot ? `<circle cx="${dot.cx}" cy="${dot.cy}" r="${dot.r}" fill="#000"/>` : ''}
</svg>`;
}

// Windows and Linux: the launcher tile, readable on light and dark task
// bars. "alert" is the existing dark launcher variant; "away" fades the cat.
function tile(variant) {
  const size = 32;
  const ink = variant === 'alert' ? '#f8f8fa' : '#191b1d';
  const paper = variant === 'alert' ? '#191b1d' : '#ffffff';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <rect width="${size}" height="${size}" rx="7" fill="${paper}"/>
  <g transform="${place(size, 4.5)}" opacity="${variant === 'away' ? 0.35 : 1}">
    <g fill="${ink}">${parts}</g>
    <g fill="${paper}">${eyes}</g>
  </g>
</svg>`;
}

export const variants = ['calm', 'alert', 'away'];
export const files = variants.flatMap((name) => [
  { file: name + 'Template.png', svg: template(name), size: 18 },
  { file: name + 'Template@2x.png', svg: template(name), size: 36 },
  { file: name + '.png', svg: tile(name), size: 32 },
]);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await mkdir(out, { recursive: true });
  for (const { file, svg, size } of files) {
    await sharp(Buffer.from(svg), { density: 72 * 8 })
      .resize(size, size)
      .png({ compressionLevel: 9 })
      .toFile(out + file);
  }
  console.log(`Wrote ${files.length} tray icons to ${out}`);
}
