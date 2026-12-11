/** Silence trim contracts: speech kept with padding, edges cut, conservative on short/quiet clips. */
import { describe, expect, test } from "bun:test";
import { trimSilence } from "./silence-trim";

function clip(blocks: { level: number; frames: number }[]): Float32Array {
	const frame = 160;
	const out = new Float32Array(blocks.reduce((sum, b) => sum + b.frames * frame, 0));
	let offset = 0;
	for (const block of blocks) {
		for (let i = 0; i < block.frames * frame; i++) {
			out[offset++] = block.level * Math.sin(i / 3);
		}
	}
	return out;
}

describe("trimSilence", () => {
	test("cuts leading and trailing silence, keeps padding", () => {
		const audio = clip([
			{ level: 0.001, frames: 50 },
			{ level: 0.4, frames: 20 },
			{ level: 0.001, frames: 50 },
		]);
		const trimmed = trimSilence(audio);
		// 20 speech frames + 12 pad frames each side = 44 frames.
		expect(trimmed.length).toBe(44 * 160);
	});

	test("returns the original when speech spans the whole clip", () => {
		const audio = clip([{ level: 0.3, frames: 40 }]);
		expect(trimSilence(audio)).toBe(audio);
	});

	test("returns the original for very short clips", () => {
		const audio = clip([
			{ level: 0.001, frames: 2 },
			{ level: 0.4, frames: 1 },
		]);
		expect(trimSilence(audio)).toBe(audio);
	});

	test("returns the original when nothing rises above threshold", () => {
		const audio = clip([{ level: 0.002, frames: 30 }]);
		expect(trimSilence(audio)).toBe(audio);
	});

	test("quiet speech above the absolute floor still trims", () => {
		const audio = clip([
			{ level: 0.0005, frames: 30 },
			{ level: 0.03, frames: 12 },
			{ level: 0.0005, frames: 30 },
		]);
		const trimmed = trimSilence(audio);
		expect(trimmed.length).toBe((12 + 24) * 160);
	});
});
