import { describe, expect, test } from "bun:test";
import {
	BUILTIN_PIXEL_PETS,
	clonePixelPetAsCustom,
	compilePixelFrameToSvg,
	compilePixelPetToSvgStates,
	createBlankPixelPet,
	deleteCustomPixelPet,
	loadCustomPixelPets,
	sanitizePixelPet,
	upsertCustomPixelPet,
} from "./pixel-pets";

function installMemoryStorage(): { restore(): void } {
	const store = new Map<string, string>();
	const prev = globalThis.localStorage;
	Object.defineProperty(globalThis, "localStorage", {
		configurable: true,
		value: {
			getItem: (key: string) => store.get(key) ?? null,
			setItem: (key: string, val: string) => {
				store.set(key, val);
			},
			removeItem: (key: string) => {
				store.delete(key);
			},
		},
	});
	return {
		restore() {
			Object.defineProperty(globalThis, "localStorage", { configurable: true, value: prev });
		},
	};
}

describe("pixel-pets", () => {
	test("merges horizontal runs into compact crispEdges SVG rects", () => {
		const svg = compilePixelFrameToSvg(
			{ width: 4, height: 2, palette: { a: "#112233", b: "#445566" } },
			["aa.b", ".aa."],
		);
		expect(svg).toContain('shape-rendering="crispEdges"');
		expect(svg).toContain('<rect x="0" y="0" width="2" height="1" fill="#112233"/>');
		expect(svg).toContain('<rect x="3" y="0" width="1" height="1" fill="#445566"/>');
		expect(svg).toContain('<rect x="1" y="1" width="2" height="1" fill="#112233"/>');
		expect(svg).not.toContain("<script");
	});

	test("sanitizes invalid colors, clamps grid dimensions, and drops unknown keys safely", () => {
		const clean = sanitizePixelPet({
			id: "test-bot",
			name: "Test",
			width: 4,
			height: 2,
			palette: { a: "#ff0000", x: "javascript:alert(1)" },
			frames: { idle: ["axz.", "aaaa"] },
		});
		expect(clean?.id).toBe("pixel:test-bot");
		expect(clean?.width).toBe(8);
		expect(clean?.height).toBe(8);
		expect(clean?.palette.x).toBeUndefined();
		expect(clean?.frames.idle[0]).toBe("a.......");
		expect(clean?.frames.idle[1]).toBe("aaaa....");
		expect(clean?.frames.working[0]).toBe("a.......");
		expect(sanitizePixelPet({ id: "bad", name: "" })).toBeNull();
	});

	test("persists custom pixel pets and compiles all built-in pets to svgset data URLs", () => {
		for (const pet of BUILTIN_PIXEL_PETS) {
			const compiled = compilePixelPetToSvgStates(pet);
			expect(compiled.spritesheet.startsWith("data:image/svg+xml")).toBe(true);
			expect(compiled.svgStates.idle).toBe(compiled.spritesheet);
			expect(compiled.svgStates.working.startsWith("data:image/svg+xml")).toBe(true);
		}

		const mem = installMemoryStorage();
		try {
			const blank = createBlankPixelPet(12);
			expect(blank.width).toBe(12);
			const copy = clonePixelPetAsCustom(BUILTIN_PIXEL_PETS[0]!, "My Cat");
			upsertCustomPixelPet(copy);
			expect(loadCustomPixelPets().map(p => p.name)).toEqual(["My Cat"]);
			deleteCustomPixelPet(copy.id);
			expect(loadCustomPixelPets()).toEqual([]);
		} finally {
			mem.restore();
		}
	});
});
