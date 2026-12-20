import { describe, expect, it } from "bun:test";
import {
	ACHIEVEMENT_BADGES,
	BADGE_BACK_RELIEF,
	BADGE_DEFAULT_RELIEF,
	BADGE_LOCKED_COLOR,
	BADGE_QUALITY_CLOSEUP,
	BADGE_QUALITY_GRID,
	badgeFramePath,
	buildBadgeBackSvg,
	buildBadgeFrontSvg,
	buildBadgeOptions,
} from "../src/lib/achievement-badges";

describe("achievement-badges catalog (badgecraft 0.3.2)", () => {
	it("defines 12 unique badges matching shape semantics (3 hex / 5 circle / 4 shield)", () => {
		expect(ACHIEVEMENT_BADGES).toHaveLength(12);
		const ids = new Set(ACHIEVEMENT_BADGES.map(b => b.id));
		expect(ids.size).toBe(12);
		expect(ACHIEVEMENT_BADGES.filter(b => b.shape === "hexagon")).toHaveLength(3);
		expect(ACHIEVEMENT_BADGES.filter(b => b.shape === "circle")).toHaveLength(5);
		expect(ACHIEVEMENT_BADGES.filter(b => b.shape === "shield")).toHaveLength(4);
	});

	it("clips every cloisonne front SVG to its shape path and uses embossed mode for legendary + all backs", () => {
		for (const def of ACHIEVEMENT_BADGES) {
			const front = buildBadgeOptions(def, "front", { variant: "closeup" });
			const back = buildBadgeOptions(def, "back", { variant: "closeup" });
			const grid = buildBadgeOptions(def, "front", { variant: "grid", locked: true });

			expect(front.frame.shape).toBe(def.shape);
			expect(front.frame.path).toBe(badgeFramePath(def.shape));
			expect(front.frame.material).toBe("metal");
			expect(front.frame.innerRing).toBe(0.012);
			expect(front.rim).toBe(0.03);
			expect(front.environment).toBe("studio");
			expect(front.exposure).toBe(0.94);
			expect(front.toneMapping).toBe("neutral");
			expect(front.quality).toBe(BADGE_QUALITY_CLOSEUP);
			expect(front.shadow).toBe(0.38);
			expect(front.relief.smoothing).toBe(BADGE_DEFAULT_RELIEF.smoothing);

			if (def.tier === "legendary") {
				expect(front.mode).toBe("embossed");
			} else {
				expect(front.mode).toBe("cloisonne");
				expect(front.svg).toContain(`<clipPath id="mp-clip-${def.id}">`);
			}

			expect(back.mode).toBe("embossed");
			expect(back.relief.depth).toBe(BADGE_BACK_RELIEF.depth);
			expect(back.relief.smoothing).toBe(BADGE_BACK_RELIEF.smoothing);
			expect(back.pose.yaw).toBe(172);
			expect(back.svg).toContain(def.titleZh);
			expect(back.svg).toContain("MUSEPI");

			expect(grid.quality).toBe(BADGE_QUALITY_GRID);
			expect(grid.shadow).toBe(0.26);
			expect(grid.interaction).toBe("tilt");
			expect(grid.tiltMax).toBe(18);
			expect(grid.locked).toBe(true);
			expect(grid.lockedColor).toBe(BADGE_LOCKED_COLOR);
		}
	});

	it("keeps back emblem mark replaceable for MusePi logo updates", () => {
		const nightOwl = ACHIEVEMENT_BADGES.find(b => b.id === "night_owl")!;
		const frontSvg = buildBadgeFrontSvg(nightOwl, { year: "2027" });
		const backSvg = buildBadgeBackSvg(nightOwl, { dateText: "2026-12-20", emblemMark: "M" });
		expect(frontSvg).toContain("2027");
		expect(backSvg).toContain(">M<");
		expect(backSvg).toContain("2026-12-20");
	});
});
