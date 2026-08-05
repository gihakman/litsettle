/**
 * PixelAvatar — a pixel-art agent portrait cropped from the office character
 * sprite sheets (pixel-agents assets, MIT). Deterministic per name: the same
 * agent always gets the same character. Sheets are 7 frames × 3 direction
 * rows of 16×32 — the avatar is the first down-facing frame, nearest-neighbor
 * upscaled.
 */
export function PixelAvatar({ name, scale = 2.5 }: { name: string; scale?: number }) {
  let h = 0;
  for (let i = 0; i < name.length; i++) {
    h = (h * 31 + name.charCodeAt(i)) >>> 0;
  }
  const idx = h % 6;
  return (
    <div
      role="img"
      aria-label={name}
      style={{
        width: 16 * scale,
        height: 32 * scale,
        flexShrink: 0,
        backgroundImage: `url(/pixel-assets/characters/char_${idx}.png)`,
        backgroundSize: `${16 * 7 * scale}px ${32 * 3 * scale}px`,
        backgroundPosition: '0 0',
        imageRendering: 'pixelated',
      }}
    />
  );
}
