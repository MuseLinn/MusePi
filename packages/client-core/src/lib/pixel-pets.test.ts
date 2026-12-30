import { describe, expect, test } from "bun:test";
import {
	buildPixelPetCycleFrames,
	buildPixelPetDesignPrompt,
	BUILTIN_PIXEL_PETS,
	clonePixelPetAsCustom,
	compilePixelFrameToSvg,
	compilePixelPetToSvgStates,
	createBlankPixelPet,
	deleteCustomPixelPet,
	integerPixelPetSize,
	loadCustomPixelPets,
	parsePixelPetFromText,
	PIXEL_PET_DEFAULT_ID,
	pixelFrameFromCompanion,
	quantizeRgbaGridToPixelPet,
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
		const svg = compilePixelFrameToSvg({ width: 4, height: 2, palette: { a: "#112233", b: "#445566" } }, [
			"aa.b",
			".aa.",
		]);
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
		expect(pixelFrameFromCompanion({ mood: "waiting" })).toBe("idle");
		expect(pixelFrameFromCompanion({ mood: "error" })).toBe("idle");
		expect(pixelFrameFromCompanion({ mood: "waiting", state: "drowsy" })).toBe("idle");
		expect(pixelFrameFromCompanion({ mood: "error", state: "drowsy" })).toBe("idle");
		expect(pixelFrameFromCompanion({ state: "writing" })).toBe("working");
		expect(pixelFrameFromCompanion({ state: "searching" })).toBe("working");
		expect(pixelFrameFromCompanion({ state: "drowsy" })).toBe("sleep");
		expect(pixelFrameFromCompanion({ state: "celebrate" })).toBe("happy");
		expect(pixelFrameFromCompanion({ mood: "hover" })).toBe("happy");
		expect(pixelFrameFromCompanion({ mood: "working", interaction: "startled" })).toBe("happy");
		expect(integerPixelPetSize({ width: 16, height: 14 }, 48)).toEqual({ scale: 3, width: 48, height: 42 });
		expect(PIXEL_PET_DEFAULT_ID).toBe("pixel:musepi");
		expect(BUILTIN_PIXEL_PETS.some(p => p.id === "pixel:musepi" && p.source === "musepi" && p.name === "缪灵")).toBe(
			true,
		);
		expect(BUILTIN_PIXEL_PETS.some(p => p.id === "pixel:deepy" && p.source === "mit")).toBe(true);

		for (const pet of BUILTIN_PIXEL_PETS) {
			for (const state of ["idle", "working", "happy", "sleep"] as const) {
				expect(pet.frames[state].length).toBe(pet.height);
				// Every built-in frame must rest flush on the bottom baseline (no floating blank air).
				expect(/[^.]/.test(pet.frames[state][pet.height - 1]!)).toBe(true);
				for (const row of pet.frames[state]) {
					expect(row.length).toBe(pet.width);
					for (const ch of row) {
						expect(ch === "." || ch in pet.palette).toBe(true);
					}
				}
				const cycle = buildPixelPetCycleFrames(pet, state);
				expect(cycle.urls.length).toBeGreaterThanOrEqual(4);
				if (state === "working") {
					expect(cycle.urls.length).toBeGreaterThanOrEqual(6);
				}
				expect(cycle.durationsMs.length).toBe(cycle.urls.length);
			}
			const compiled = compilePixelPetToSvgStates(pet);
			expect(compiled.spritesheet.startsWith("data:image/svg+xml")).toBe(true);
			expect(compiled.svgStates.idle).toBe(compiled.spritesheet);
			expect(compiled.svgStates.working.startsWith("data:image/svg+xml")).toBe(true);
		}

		const prompt = buildPixelPetDesignPrompt({ brief: "蓝白小海獭", name: "海獭" });
		expect(prompt.startsWith("/skill:companion-design ")).toBe(true);
		expect(prompt).toContain("16x14");
		expect(prompt).toContain("蓝白小海獭");
		expect(prompt).toContain("缪灵");
		expect(prompt).toContain("1x2");
		const refPrompt = buildPixelPetDesignPrompt({ brief: "参考这只柴犬", hasReferenceImage: true });
		expect(refPrompt.startsWith("/skill:companion-design ")).toBe(true);
		expect(refPrompt).toContain("附上一张参考图");
		expect(refPrompt).toContain("不要机械缩图");
		const parsed = parsePixelPetFromText(`Here it is:\n\`\`\`json\n${JSON.stringify(BUILTIN_PIXEL_PETS[0])}\n\`\`\``);
		expect(parsed?.custom).toBe(true);
		expect(parsed?.width).toBe(16);
		expect(parsePixelPetFromText("not json")).toBeNull();

		const mem = installMemoryStorage();
		try {
			const blank = createBlankPixelPet(12);
			expect(blank.width).toBe(12);
			const copy = clonePixelPetAsCustom(BUILTIN_PIXEL_PETS[0]!, "My Mascot");
			upsertCustomPixelPet(copy);
			expect(loadCustomPixelPets().map(p => p.name)).toEqual(["My Mascot"]);
			deleteCustomPixelPet(copy.id);
			expect(loadCustomPixelPets()).toEqual([]);
		} finally {
			mem.restore();
		}
	});

	test("quantizes an RGBA reference image into a grounded minimal-palette 16x14 pixel draft", () => {
		const w = 16;
		const h = 14;
		const rgba = new Uint8ClampedArray(w * h * 4);
		for (let y = 0; y < h; y += 1) {
			for (let x = 0; x < w; x += 1) {
				const i = (y * w + x) * 4;
				// Solid white outer background, blue body inside rows 3..10, internal white eyes at (5,6) and (10,6).
				let col: [number, number, number] = [255, 255, 255];
				if (y >= 3 && y <= 10 && x >= 3 && x <= 12) {
					col = [78, 111, 255];
				}
				if ((x === 5 || x === 10) && (y === 6 || y === 7)) {
					col = [255, 255, 255];
				}
				rgba[i] = col[0];
				rgba[i + 1] = col[1];
				rgba[i + 2] = col[2];
				rgba[i + 3] = 255;
			}
		}
		const draft = quantizeRgbaGridToPixelPet(rgba, w, h, { name: "蓝宝" });
		expect(draft).not.toBeNull();
		expect(draft!.name).toBe("蓝宝");
		expect(draft!.width).toBe(16);
		expect(draft!.height).toBe(14);
		expect(Object.keys(draft!.palette).length).toBeLessThanOrEqual(4);
		expect(draft!.frames.idle[0]).toBe("................");
		// Grounded flush onto row 13 after shifting down from row 10.
		expect(/[^.]/.test(draft!.frames.idle[13]!)).toBe(true);
		// Border flood-fill keeps corners transparent while preserving internal white eye pixels.
		expect(draft!.frames.idle[13]!.startsWith("...")).toBe(true);
		const eyeKey = Object.entries(draft!.palette).find(([, hex]) => hex === "#ffffff")?.[0];
		expect(eyeKey).toBeDefined();
		expect(draft!.frames.idle[9]![5]).toBe(eyeKey!);
	});
});
