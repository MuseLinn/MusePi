import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { capsuleWindowSize, PET_CAPSULE_WINDOW_PAD } from "../src/lib/pet-capsule-frame";

const require = createRequire(import.meta.url);
interface PetBounds {
	x: number;
	y: number;
	width: number;
	height: number;
}
interface PetAnchor {
	centerX: number;
	bottom: number;
}
const { anchoredPetFrame, createPetFrameAnchor, petAnchorFromBounds, placeBubblesStackY } =
	require("../electron/pet-frame.cjs") as {
		anchoredPetFrame(input: {
			current: PetBounds;
			size: { width: number; height: number };
			workArea: { x: number; y: number; width: number; height: number };
			anchor?: PetAnchor;
		}): PetBounds;
		petAnchorFromBounds(bounds: PetBounds): PetAnchor;
		placeBubblesStackY(input: {
			petTop: number;
			petBottom: number;
			stackHeight: number;
			workAreaY: number;
			workAreaBottom: number;
			gap: number;
		}): number;
		createPetFrameAnchor(): {
			current(): PetAnchor | null;
			capture(bounds: PetBounds): PetAnchor | null;
			clear(): void;
			resize(input: {
				current: PetBounds;
				size: { width: number; height: number };
				workArea: { x: number; y: number; width: number; height: number };
			}): PetBounds;
		};
	};

function box(left: number, top: number, width: number, height: number) {
	return { left, top, right: left + width, bottom: top + height, width, height };
}

describe("W526 capsule window sizing", () => {
	test("rest pill uses the shadow-safe pad (never the classic panel box)", () => {
		const size = capsuleWindowSize({ pill: box(100, 40, 148, 48) });
		expect(size).toEqual({
			width: 148 + PET_CAPSULE_WINDOW_PAD.x * 2,
			height: 48 + PET_CAPSULE_WINDOW_PAD.top + PET_CAPSULE_WINDOW_PAD.bottom,
		});
		// W568: the pad is sized to the visible shadow, not a thin 10px inset.
		expect(PET_CAPSULE_WINDOW_PAD.x).toBeGreaterThanOrEqual(25);
		expect(PET_CAPSULE_WINDOW_PAD.top).toBeGreaterThanOrEqual(17);
		expect(PET_CAPSULE_WINDOW_PAD.bottom).toBeGreaterThanOrEqual(33);
		expect(size!.height).toBeLessThan(290);
	});

	test("expanded quickbar adds its height; a right-overhanging badge widens both sides around the pill center", () => {
		const rest = capsuleWindowSize({ pill: box(100, 40, 148, 48) })!;
		const expanded = capsuleWindowSize({
			pill: box(100, 40, 176, 48),
			quickbar: box(116, 96, 144, 24),
		})!;
		expect(expanded.width).toBe(176 + PET_CAPSULE_WINDOW_PAD.x * 2);
		expect(expanded.height).toBe(48 + 8 + 24 + PET_CAPSULE_WINDOW_PAD.top + PET_CAPSULE_WINDOW_PAD.bottom);
		expect(expanded.height - rest.height).toBe(32);

		const withBadge = capsuleWindowSize({
			pill: box(100, 40, 148, 48),
			badge: box(240, 40, 28, 22), // 8px beyond the pill's right edge (248)
		})!;
		// Center stays at pill center (174); right extent is 268 → half = 94.
		expect(withBadge.width).toBe(94 * 2 + PET_CAPSULE_WINDOW_PAD.x * 2);
		expect(withBadge.width).toBeGreaterThan(rest.width);
	});

	test("a zero-height hidden quickbar and an unlaid pill report nothing / ignore the hidden bar", () => {
		expect(capsuleWindowSize({ pill: box(0, 0, 0, 0) })).toBeNull();
		const size = capsuleWindowSize({ pill: box(0, 0, 148, 48), quickbar: box(0, 50, 140, 0) })!;
		expect(size.height).toBe(48 + PET_CAPSULE_WINDOW_PAD.top + PET_CAPSULE_WINDOW_PAD.bottom);
	});

	test("W568/W573 reserved quickbar slot keeps rest/hover window height identical and measures popovers", () => {
		const pill = box(100, 40, 148, 48);
		const slot = box(74, 96, 200, 160); // pill centre 174; pill bottom 88 + 8 gap; fixed slot
		const rest = capsuleWindowSize({ pill, quickbar: slot })!;
		const hover = capsuleWindowSize({ pill, quickbar: slot })!;
		expect(hover).toEqual(rest);
		expect(rest.height).toBe(96 + 160 - 40 + PET_CAPSULE_WINDOW_PAD.top + PET_CAPSULE_WINDOW_PAD.bottom);
		expect(rest.width).toBe(200 + PET_CAPSULE_WINDOW_PAD.x * 2);
		// An add menu open above the pill grows the window upward; the bottom
		// extent (slot bottom) is unchanged so the anchored pill stays put.
		const menu = box(78, 20, 156, 50);
		const withMenu = capsuleWindowSize({ pill, quickbar: slot, popover: menu })!;
		expect(withMenu.height).toBe(96 + 160 - 20 + PET_CAPSULE_WINDOW_PAD.top + PET_CAPSULE_WINDOW_PAD.bottom);
		expect(withMenu.height).toBeGreaterThan(rest.height);
	});

	test("W573 fractional DPI viewport noise never rounds an integer extent up by one", () => {
		// Chromium reports float coordinates inside a 1.75-scale transparent
		// window (stage 201.143 CSS px tall). This pair subtracts to
		// 292.00000000000006; a plain Math.ceil returned 293, resized the
		// window, and alternated back forever.
		const pill = box(36.982, 296.468, 112.321, 48);
		const bottom = 512.4680000000001;
		const slot = { left: 50.643, top: 344.468, right: 210.643, bottom, width: 160, height: bottom - 344.468 };
		const size = capsuleWindowSize({ pill, quickbar: slot })!;
		const rawHeight = slot.bottom - pill.top + PET_CAPSULE_WINDOW_PAD.top + PET_CAPSULE_WINDOW_PAD.bottom;
		expect(rawHeight).toBeGreaterThan(274);
		expect(Math.ceil(rawHeight)).toBe(275);
		expect(size.height).toBe(274);
		// A genuine non-integer extent still rounds up.
		const bigger = capsuleWindowSize({ pill, quickbar: slot, popover: box(0, 290, 10, 54.5) })!;
		expect(bigger.height).toBeGreaterThan(274);
	});

	test("W568 CSS safe-area vars match the frame pad and cover the full capsule/quickbar shadows", () => {
		const css = readFileSync(new URL("../src/styles/pet-window.css", import.meta.url), "utf8");
		const capsule = css.match(/\.pet-window--capsule\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(capsule).toContain(`--pet-capsule-pad-x: ${PET_CAPSULE_WINDOW_PAD.x}px;`);
		expect(capsule).toContain(`--pet-capsule-pad-top: ${PET_CAPSULE_WINDOW_PAD.top}px;`);
		expect(capsule).toContain(`--pet-capsule-pad-bottom: ${PET_CAPSULE_WINDOW_PAD.bottom}px;`);
		expect(capsule).toContain("--pet-quickbar-slot-height: 32px;");
		expect(css).toContain(".pet-window--capsule.pet-window--capsule-composing .pet-window__quickbar-slot");
		const capsuleShadows = [...css.matchAll(/--pet-capsule-shadow:\s*([\s\S]*?);/g)].map(match => match[1]);
		expect(capsuleShadows.length).toBe(3);
		for (const token of capsuleShadows) {
			const shadow = /0\s+(\d+)px\s+(\d+)px/.exec(token);
			expect(shadow).not.toBeNull();
			const offsetY = Number(shadow![1]);
			const blur = Number(shadow![2]);
			// expanded 1px accent hairline is part of the capsule shadow stack
			expect(PET_CAPSULE_WINDOW_PAD.x).toBeGreaterThanOrEqual(blur + 1);
			expect(PET_CAPSULE_WINDOW_PAD.top).toBeGreaterThanOrEqual(blur - offsetY + 1);
			expect(PET_CAPSULE_WINDOW_PAD.bottom).toBeGreaterThanOrEqual(blur + offsetY + 1);
		}
		const quickShadows = [...css.matchAll(/--pet-bubble-shadow:\s*([\s\S]*?);/g)].map(match => match[1]);
		expect(quickShadows.length).toBeGreaterThanOrEqual(2);
		for (const token of quickShadows) {
			const shadow = /0\s+(\d+)px\s+(\d+)px/.exec(token);
			if (!shadow) continue;
			expect(PET_CAPSULE_WINDOW_PAD.x).toBeGreaterThanOrEqual(Number(shadow[2]));
		}
	});
});

describe("W526 pet window anchoring", () => {
	const workArea = { x: 0, y: 0, width: 1920, height: 1040 };

	test("resizes keep the bottom-center anchored", () => {
		const current = { x: 1584, y: 734, width: 320, height: 290 };
		const next = anchoredPetFrame({ current, size: { width: 172, height: 68 }, workArea });
		expect(next).toEqual({ x: 1658, y: 956, width: 172, height: 68 });
		expect(next.x + next.width / 2).toBe(current.x + current.width / 2);
		expect(next.y + next.height).toBe(current.y + current.height);
	});

	test("expansion grows upward without leaving the work area; clamping never pushes past an edge", () => {
		const current = { x: 1658, y: 956, width: 172, height: 68 };
		const expanded = anchoredPetFrame({ current, size: { width: 200, height: 108 }, workArea });
		expect(expanded).toEqual({ x: 1644, y: 916, width: 200, height: 108 });
		const bottomEdge = anchoredPetFrame({
			current: { x: 1660, y: 980, width: 200, height: 60 },
			size: { width: 240, height: 130 },
			workArea,
		});
		expect(bottomEdge.y + bottomEdge.height).toBe(1040);
		expect(bottomEdge.x + bottomEdge.width).toBeLessThanOrEqual(1920);
		const rightEdge = anchoredPetFrame({
			current: { x: 1820, y: 900, width: 90, height: 60 },
			size: { width: 160, height: 72 },
			workArea,
		});
		expect(rightEdge.x + rightEdge.width).toBe(1920);
	});

	test("multi-display negative origins and oversized requests stay inside the display", () => {
		const leftDisplay = { x: -1280, y: 0, width: 1280, height: 1024 };
		const placed = anchoredPetFrame({
			current: { x: -200, y: 900, width: 172, height: 68 },
			size: { width: 300, height: 80 },
			workArea: leftDisplay,
		});
		expect(placed.x).toBeGreaterThanOrEqual(-1280);
		expect(placed.x + placed.width).toBeLessThanOrEqual(0);
		expect(placed.y + placed.height).toBe(968);
		expect(placed.y).toBeGreaterThanOrEqual(leftDisplay.y);
		expect(placed.y + placed.height).toBeLessThanOrEqual(leftDisplay.y + leftDisplay.height);
		const capped = anchoredPetFrame({
			current: { x: 100, y: 100, width: 320, height: 290 },
			size: { width: 4000, height: 4000 },
			workArea,
		});
		expect(capped).toEqual({ x: 0, y: 0, width: 1920, height: 1040 });
	});
});

describe("W550 capsule anchor stability across morphs", () => {
	const workArea = { x: 0, y: 0, width: 1920, height: 1040 };
	const rest = { width: 173, height: 58 };
	const expanded = { width: 190, height: 90 };

	test("repeated hover expand/rest with odd/even widths never accumulates centre or bottom drift", () => {
		const initial = { x: 1584, y: 774, ...rest };
		const initialCenter = initial.x + initial.width / 2;
		const initialBottom = initial.y + initial.height;

		// Stateless callers that only carry integer bounds must also be safe.
		let current = initial;
		for (let cycle = 0; cycle < 100; cycle++) {
			current = anchoredPetFrame({ current, size: expanded, workArea });
			expect(Math.abs(current.x + current.width / 2 - initialCenter)).toBeLessThanOrEqual(0.5);
			expect(current.y + current.height).toBe(initialBottom);
			current = anchoredPetFrame({ current, size: rest, workArea });
			expect(current).toEqual(initial);
		}

		// Main-process state: the floating anchor stays exact while bounds round.
		const tracker = createPetFrameAnchor();
		expect(tracker.capture(initial)).toEqual({ centerX: initialCenter, bottom: initialBottom });
		let framed = initial;
		for (let cycle = 0; cycle < 100; cycle++) {
			framed = tracker.resize({ current: framed, size: expanded, workArea });
			expect(Math.abs(framed.x + framed.width / 2 - initialCenter)).toBeLessThanOrEqual(0.5);
			expect(framed.y + framed.height).toBe(initialBottom);
			framed = tracker.resize({ current: framed, size: rest, workArea });
			expect(framed).toEqual(initial);
			expect(tracker.current()).toEqual({ centerX: initialCenter, bottom: initialBottom });
		}
	});

	test("intermediate animation sizes reported every frame remain stable and return to rest", () => {
		const initial = { x: 1584, y: 774, ...rest };
		const initialCenter = initial.x + initial.width / 2;
		const initialBottom = initial.y + initial.height;
		const tracker = createPetFrameAnchor();
		tracker.capture(initial);
		const sequence = [
			{ width: 176, height: 62 },
			{ width: 179, height: 70 },
			{ width: 183, height: 78 },
			{ width: 186, height: 84 },
			{ width: 189, height: 89 },
			expanded,
			{ width: 187, height: 86 },
			{ width: 184, height: 80 },
			{ width: 180, height: 72 },
			{ width: 177, height: 65 },
			rest,
		];
		let framed = initial;
		for (let cycle = 0; cycle < 20; cycle++) {
			for (const size of sequence) {
				framed = tracker.resize({ current: framed, size, workArea });
				expect(Math.abs(framed.x + framed.width / 2 - initialCenter)).toBeLessThanOrEqual(0.5);
				expect(framed.y + framed.height).toBe(initialBottom);
				expect(tracker.current()).toEqual({ centerX: initialCenter, bottom: initialBottom });
			}
			expect(framed).toEqual(initial);
		}
	});

	test("dragging re-anchors the capsule at the new bottom-centre", () => {
		const tracker = createPetFrameAnchor();
		tracker.capture({ x: 1584, y: 774, ...rest });
		let framed = tracker.resize({ current: { x: 1584, y: 774, ...rest }, size: expanded, workArea });
		// User drags the expanded window to a new spot; main captures live bounds.
		const dragged = { ...framed, x: 400, y: 500 };
		expect(tracker.capture(dragged)).toEqual({ centerX: 495, bottom: 500 + dragged.height });
		framed = tracker.resize({ current: dragged, size: rest, workArea });
		expect(Math.abs(framed.x + framed.width / 2 - 495)).toBeLessThanOrEqual(0.5);
		expect(framed.y + framed.height).toBe(500 + dragged.height);
		framed = tracker.resize({ current: framed, size: expanded, workArea });
		expect(framed.x).toBe(400);
		expect(framed.y).toBe(500);
	});

	test("clamping against work-area edges never overwrites the stored anchor", () => {
		// Right edge: expanded 240px-wide frame cannot fit at the stored centre,
		// but shrinking back to rest must return to the original rect.
		const rightRest = { x: 1740, y: 900, width: 173, height: 58 };
		const rightAnchor = petAnchorFromBounds(rightRest);
		const right = createPetFrameAnchor();
		right.capture(rightRest);
		const clampedRight = right.resize({
			current: rightRest,
			size: { width: 240, height: 120 },
			workArea,
		});
		expect(clampedRight.x).toBe(1920 - 240);
		expect(clampedRight.x + clampedRight.width).toBe(1920);
		expect(right.current()).toEqual(rightAnchor);
		expect(right.resize({ current: clampedRight, size: { width: 173, height: 58 }, workArea })).toEqual(rightRest);

		// Top edge: a tall expansion clamps y to 0; shrinking restores the anchor.
		const topRest = { x: 414, y: 2, width: 172, height: 58 };
		const top = createPetFrameAnchor();
		top.capture(topRest);
		const clampedTop = top.resize({ current: topRest, size: { width: 172, height: 120 }, workArea });
		expect(clampedTop.y).toBe(0);
		expect(top.current()).toEqual(petAnchorFromBounds(topRest));
		expect(top.resize({ current: clampedTop, size: { width: 172, height: 58 }, workArea })).toEqual(topRest);
	});

	test("main process wires the persistent anchor across resize and re-captures only on moves/reconcile", () => {
		const main = readFileSync(new URL("../electron/main.cjs", import.meta.url), "utf8");
		expect(main).toContain("const petFrameAnchor = createPetFrameAnchor();");
		expect(main).toContain(
			"const frame = petFrameAnchor.resize({ current: petWindow.getBounds(), size, workArea });",
		);
		expect(main).not.toContain("anchoredPetFrame({ current: petWindow.getBounds()");
		const setPositionStart = main.indexOf("function setPetPosition(x, y)");
		expect(setPositionStart).toBeGreaterThanOrEqual(0);
		const setPosition = main.slice(setPositionStart, main.indexOf("\n}", setPositionStart));
		expect(setPosition).toContain("petFrameAnchor.capture(petWindow.getBounds())");
		const reconcileStart = main.indexOf("function reconcilePetWindow(reason)");
		expect(reconcileStart).toBeGreaterThanOrEqual(0);
		const reconcile = main.slice(reconcileStart, main.indexOf("\n}\n", reconcileStart));
		expect(reconcile).toContain("petFrameAnchor.capture(");
		expect(main).toContain("petFrameAnchor.clear();");
	});

	test("placeBubblesStackY sits above the pet, then parks below when the work-area top is tight", () => {
		expect(
			placeBubblesStackY({
				petTop: 400,
				petBottom: 690,
				stackHeight: 120,
				workAreaY: 0,
				workAreaBottom: 800,
				gap: 8,
			}),
		).toBe(272);
		expect(
			placeBubblesStackY({
				petTop: 20,
				petBottom: 310,
				stackHeight: 120,
				workAreaY: 0,
				workAreaBottom: 800,
				gap: 8,
			}),
		).toBe(318);
	});
});
