/**
 * Index window for a long, roughly uniform list. The owner mounts only
 * `[start, end)` and fills the rest with spacer height so the scrollbar
 * still covers the full list.
 */

export interface ListWindowBounds {
	start: number;
	end: number;
	padTop: number;
	padBottom: number;
}

export function listWindowBounds(
	count: number,
	scrollTop: number,
	viewH: number,
	rowH: number,
	buffer: number,
): ListWindowBounds {
	if (count <= 0 || rowH <= 0) return { start: 0, end: 0, padTop: 0, padBottom: 0 };
	const height = viewH > 0 ? viewH : 400;
	const start = Math.max(0, Math.floor(scrollTop / rowH) - buffer);
	const visible = Math.ceil(height / rowH) + buffer * 2;
	const end = Math.min(count, start + visible);
	return {
		start,
		end,
		padTop: start * rowH,
		padBottom: Math.max(0, (count - end) * rowH),
	};
}
