// Recolour a grayscale orb canvas so the ink itself carries a host tint,
// instead of drawing a coloured frame around the art.

/** Parse a CSS hex colour into 0–255 RGB. `#rgb` and `#rrggbb` are accepted. */
export function parseHexRgb(hex: string): [number, number, number] | null {
  const raw = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(raw)) {
    return [
      parseInt(raw[0]! + raw[0], 16),
      parseInt(raw[1]! + raw[1], 16),
      parseInt(raw[2]! + raw[2], 16)
    ];
  }
  if (/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(raw)) {
    return [parseInt(raw.slice(0, 2), 16), parseInt(raw.slice(2, 4), 16), parseInt(raw.slice(4, 6), 16)];
  }
  return null;
}

/**
 * Paint the existing grayscale ink with `tint`. Light themes treat dark
 * pixels as ink; dark themes treat bright pixels as ink. Alpha is rebuilt
 * from that ink amount so the paper (the transparent canvas) stays clear.
 */
export function applyInkTint(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  tint: string,
  dark: boolean
): void {
  const rgb = parseHexRgb(tint);
  if (!rgb || width < 1 || height < 1) return;
  const [tr, tg, tb] = rgb;
  const image = ctx.getImageData(0, 0, width, height);
  const data = image.data;
  for (let index = 0; index < data.length; index += 4) {
    const alpha = data[index + 3]!;
    if (alpha === 0) continue;
    const lum = data[index]! / 255;
    const ink = dark ? lum : 1 - lum;
    data[index] = tr;
    data[index + 1] = tg;
    data[index + 2] = tb;
    data[index + 3] = Math.round(alpha * ink);
  }
  ctx.putImageData(image, 0, 0);
}
