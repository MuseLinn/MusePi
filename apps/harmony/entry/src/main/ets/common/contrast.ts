/**
 * Ink colour for text drawn on an arbitrary background.
 *
 * The previous versions in this module averaged the sRGB channels
 * (`0.2126r + 0.7152g + 0.0722b / 255`) and compared the result to a threshold
 * between 0.58 and 0.6. That average is a gamma-encoded value, not a
 * perceptual lightness, and the two disagree exactly where the brand colour
 * lives: the brand gold `#d9a441` averages 0.659 — above 0.6 — while its WCAG
 * relative luminance is 0.369. Every gold button therefore took WHITE ink at
 * 2.25:1 contrast, below even the 3:1 large-text floor, while dark ink on the
 * same fill measures 7.87:1.
 *
 * This compares the two candidate inks by actual contrast ratio instead of
 * guessing from the background alone, so the chosen ink is the one that
 * measurement says is readable — for the brand gold, jade, ocean, and a user's
 * custom hex alike.
 */

const DARK_INK = '#1A171F';
const LIGHT_INK = '#FFFFFF';

/** WCAG 2.x relative luminance of an `#RGB`/`#RRGGBB` colour. */
export function relativeLuminance(hex: string): number {
	let value = hex.trim().replace('#', '');
	if (value.length === 3) {
		value = value[0] + value[0] + value[1] + value[1] + value[2] + value[2];
	}
	if (value.length !== 6) {
		return 0;
	}
	const channels: number[] = [];
	for (let i = 0; i < 3; i++) {
		const raw = parseInt(value.slice(i * 2, i * 2 + 2), 16);
		if (Number.isNaN(raw)) {
			return 0;
		}
		const c = raw / 255;
		channels.push(c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
	}
	return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

/** WCAG contrast ratio between two colours, 1..21. */
export function contrastRatio(a: string, b: string): number {
	const la = relativeLuminance(a);
	const lb = relativeLuminance(b);
	const hi = Math.max(la, lb);
	const lo = Math.min(la, lb);
	return (hi + 0.05) / (lo + 0.05);
}

/**
 * Dark or light ink, whichever measures more contrast on `background`.
 *
 * Both candidates clear 4.5:1 somewhere in the sRGB cube, so picking the
 * larger ratio is enough — no separate threshold to keep in sync with the
 * palette.
 */
export function inkOn(background: string): string {
	return contrastRatio(background, DARK_INK) >= contrastRatio(background, LIGHT_INK) ? DARK_INK : LIGHT_INK;
}

function clampChannel(value: number): number {
	return Math.max(0, Math.min(255, Math.round(value)));
}

function toHex(r: number, g: number, b: number): string {
	const pair = (v: number): string => clampChannel(v).toString(16).padStart(2, '0');
	return `#${pair(r)}${pair(g)}${pair(b)}`;
}

/**
 * The accent, moved toward black or white until it clears `target` contrast on
 * `background`, keeping its hue.
 *
 * Section tiles paint the accent at a low alpha over the page, so the glyph and
 * its own tile sit only a few percent apart: the light-theme brand accent on
 * its own 16% tile measured 3.4:1, under the 4.5:1 small-text floor. Replacing
 * the glyph with grey ink would meet the number and lose the section's colour
 * identity, so the colour is kept and only its lightness is pushed.
 */
export function readableOn(accent: string, background: string, target: number = 4.5): string {
	const value = accent.trim().replace('#', '');
	if (value.length !== 6) {
		return inkOn(background);
	}
	const channels = [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16));
	if (channels.some((c) => Number.isNaN(c))) {
		return inkOn(background);
	}
	const toward = relativeLuminance(background) > 0.5 ? 0 : 255;
	if (contrastRatio(accent, background) >= target) {
		return `#${value.toUpperCase()}`;
	}
	for (let step = 1; step <= 20; step++) {
		const t = step / 20;
		const candidate = toHex(
			channels[0] + (toward - channels[0]) * t,
			channels[1] + (toward - channels[1]) * t,
			channels[2] + (toward - channels[2]) * t,
		);
		if (contrastRatio(candidate, background) >= target) {
			return candidate;
		}
	}
	return toward === 0 ? '#000000' : '#FFFFFF';
}

