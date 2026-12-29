import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const HARMONY = join(import.meta.dir, "../../../apps/harmony");
const INDEX = readFileSync(join(HARMONY, "entry/src/main/ets/pages/Index.ets"), "utf8");
const BASE_STRINGS = JSON.parse(
	readFileSync(join(HARMONY, "entry/src/main/resources/base/element/string.json"), "utf8"),
) as { string: Array<{ name: string; value: string }> };
const EN_STRINGS = JSON.parse(
	readFileSync(join(HARMONY, "entry/src/main/resources/en_US/element/string.json"), "utf8"),
) as { string: Array<{ name: string; value: string }> };

interface TestSessionRow {
	id: string;
	title: string;
	cwd: string;
	meta: string;
	when: string;
	current: boolean;
	working: boolean;
	lane?: string;
	ownerId?: string;
	orphan?: boolean;
	avatar?: string;
	color?: string;
	photoUrl?: string;
}

interface Wave11PureHelpers {
	HARMONY_WORKBENCH_AVATAR_HEX: string;
	HARMONY_BOT_AVATAR_PALETTE: string[];
	HARMONY_LANE_FILTERS: string[];
	isSafeAvatarPhotoUrl(url?: string): boolean;
	normalizeAvatarHexColor(raw?: string): string;
	hashAvatarSeed(seed: string): number;
	resolveAvatarAccentHex(row: TestSessionRow): string;
	applyHexAlpha(hex: string, alpha: number): string;
	resolveAvatarSymbolKey(row: TestSessionRow): string;
	matchesLaneFilter(lane: string | undefined, filter: string): boolean;
}

function loadWave11PureHelpers(): Wave11PureHelpers {
	const start = INDEX.indexOf("const HARMONY_WORKBENCH_AVATAR_HEX");
	const end = INDEX.indexOf("/** One destination in the side rail", start);
	expect(start).toBeGreaterThan(-1);
	expect(end).toBeGreaterThan(start);

	const snippet = INDEX.slice(start, end).replace(/function buildSessionLaneItems[\s\S]*?\n\}\n/, "");
	const transpiler = new Bun.Transpiler({ loader: "ts" });
	const js = transpiler.transformSync(snippet);
	const factory = new Function(
		`${js}\nreturn { HARMONY_WORKBENCH_AVATAR_HEX, HARMONY_BOT_AVATAR_PALETTE, HARMONY_LANE_FILTERS, isSafeAvatarPhotoUrl, normalizeAvatarHexColor, hashAvatarSeed, resolveAvatarAccentHex, applyHexAlpha, resolveAvatarSymbolKey, matchesLaneFilter };`,
	) as () => Wave11PureHelpers;
	return factory();
}

const helpers = loadWave11PureHelpers();

function makeRow(overrides: Partial<TestSessionRow> = {}): TestSessionRow {
	return {
		id: "sess_1",
		title: "MusePi",
		cwd: "~/Projects/MusePi",
		meta: "12 messages",
		when: "2m",
		current: false,
		working: false,
		...overrides,
	};
}

describe("Wave-11 Stream 11D: Avatar URL safety, color palette & symbol resolution", () => {
	test("accepts only safe data:image/ or local file:// / resource:// photo URLs", () => {
		expect(helpers.isSafeAvatarPhotoUrl("data:image/png;base64,iVBORw0KGgo=")).toBe(true);
		expect(helpers.isSafeAvatarPhotoUrl("file:///data/storage/el2/base/avatar.png")).toBe(true);
		expect(helpers.isSafeAvatarPhotoUrl("resource://rawfile/avatar.png")).toBe(true);
		expect(helpers.isSafeAvatarPhotoUrl("")).toBe(false);
		expect(helpers.isSafeAvatarPhotoUrl(undefined)).toBe(false);
		expect(helpers.isSafeAvatarPhotoUrl("javascript:alert(1)")).toBe(false);
		expect(helpers.isSafeAvatarPhotoUrl("https://evil.example/avatar.png")).toBe(false);
		expect(helpers.isSafeAvatarPhotoUrl("http://127.0.0.1/avatar.png")).toBe(false);
	});

	test("resolves explicit hex color, warm gold for Workbench, and deterministic vibrant palette for Bots", () => {
		expect(helpers.normalizeAvatarHexColor("#abc")).toBe("#AABBCC");
		expect(helpers.normalizeAvatarHexColor("#8b5cf6")).toBe("#8B5CF6");
		expect(helpers.normalizeAvatarHexColor("not-a-color")).toBe("");

		expect(helpers.resolveAvatarAccentHex(makeRow())).toBe("#D9A441");
		expect(helpers.resolveAvatarAccentHex(makeRow({ color: "#14b8a6" }))).toBe("#14B8A6");

		const botA1 = helpers.resolveAvatarAccentHex(makeRow({ id: "s_b1", lane: "bot", ownerId: "bot-alpha" }));
		const botA2 = helpers.resolveAvatarAccentHex(makeRow({ id: "s_b2", lane: "bot", ownerId: "bot-alpha" }));
		expect(botA1).toBe(botA2);
		expect(helpers.HARMONY_BOT_AVATAR_PALETTE).toContain(botA1);
		expect(helpers.applyHexAlpha("#8B5CF6", 0.5)).toBe("#808B5CF6");
	});

	test("maps Workbench, Bot, and Group rows strictly to SDK-verified HarmonyOS symbol keys", () => {
		const verifiedSymbols = new Set([
			"person_crop_circle_fill",
			"person_2_fill",
			"wand_and_stars",
			"robot",
			"pc_fill",
			"wrench_and_screwdriver_fill",
		]);
		expect(helpers.resolveAvatarSymbolKey(makeRow())).toBe("pc_fill");
		expect(helpers.resolveAvatarSymbolKey(makeRow({ avatar: "build-tool" }))).toBe("wrench_and_screwdriver_fill");
		expect(helpers.resolveAvatarSymbolKey(makeRow({ lane: "group" }))).toBe("person_2_fill");
		expect(helpers.resolveAvatarSymbolKey(makeRow({ lane: "bot", avatar: "spark-muse" }))).toBe("wand_and_stars");
		expect(helpers.resolveAvatarSymbolKey(makeRow({ lane: "bot", avatar: "code-robot" }))).toBe("robot");
		expect(helpers.resolveAvatarSymbolKey(makeRow({ lane: "bot", avatar: "person-face" }))).toBe(
			"person_crop_circle_fill",
		);
		for (const id of ["bot-1", "bot-2", "bot-3", "bot-4", "bot-5"]) {
			expect(verifiedSymbols.has(helpers.resolveAvatarSymbolKey(makeRow({ id, lane: "bot", ownerId: id })))).toBe(
				true,
			);
		}
		// Never reference unverified non-existent OpenHarmony symbols
		expect(INDEX).not.toContain("sys.symbol.sparkles");
		expect(INDEX).not.toContain("sys.symbol.terminal");
		expect(INDEX).not.toContain("sys.symbol.cpu");
	});

	test("filters lanes cleanly across all, workbench, and bot stops", () => {
		expect(helpers.HARMONY_LANE_FILTERS).toEqual(["all", "workbench", "bot"]);
		expect(helpers.matchesLaneFilter(undefined, "all")).toBe(true);
		expect(helpers.matchesLaneFilter("bot", "all")).toBe(true);
		expect(helpers.matchesLaneFilter("group", "all")).toBe(true);

		expect(helpers.matchesLaneFilter(undefined, "workbench")).toBe(true);
		expect(helpers.matchesLaneFilter("project", "workbench")).toBe(true);
		expect(helpers.matchesLaneFilter("bot", "workbench")).toBe(false);
		expect(helpers.matchesLaneFilter("group", "workbench")).toBe(false);

		expect(helpers.matchesLaneFilter(undefined, "bot")).toBe(false);
		expect(helpers.matchesLaneFilter("bot", "bot")).toBe(true);
		expect(helpers.matchesLaneFilter("group", "bot")).toBe(true);
	});
});

describe("Wave-11 Stream 11D: Native avatar builders & All | Workbench | Bot lane switcher contracts", () => {
	test("extends HarmonySessionRow and HarmonyOrphanRow with avatar/color/photoUrl and forwards them in filteredOrphans", () => {
		const rowBlock = INDEX.slice(
			INDEX.indexOf("interface HarmonySessionRow"),
			INDEX.indexOf("const HARMONY_WORKBENCH_AVATAR_HEX"),
		);
		expect(rowBlock).toContain("avatar?: string;");
		expect(rowBlock).toContain("color?: string;");
		expect(rowBlock).toContain("photoUrl?: string;");

		const orphanBlock = INDEX.slice(
			INDEX.indexOf("interface HarmonyOrphanRow"),
			INDEX.indexOf("interface ConnectHostRow"),
		);
		expect(orphanBlock).toContain("avatar?: string;");
		expect(orphanBlock).toContain("color?: string;");
		expect(orphanBlock).toContain("photoUrl?: string;");

		const filteredOrphansBlock = INDEX.slice(
			INDEX.indexOf("private filteredOrphans("),
			INDEX.indexOf("private dialogMaterial("),
		);
		expect(filteredOrphansBlock).toContain("avatar: row.avatar,");
		expect(filteredOrphansBlock).toContain("color: row.color,");
		expect(filteredOrphansBlock).toContain("photoUrl: row.photoUrl,");
	});

	test("implements sessionAvatarBadge and orphanAvatarBadge with 32vp squircle, photo Image, SymbolGlyph, and live green working dot", () => {
		const start = INDEX.indexOf("sessionAvatarBadge(row: HarmonySessionRow)");
		const end = INDEX.indexOf("sessionLaneSwitcher()", start);
		expect(start).toBeGreaterThan(-1);
		expect(end).toBeGreaterThan(start);
		const block = INDEX.slice(start, end);
		expect(block).toContain("if (isSafeAvatarPhotoUrl(row.photoUrl))");
		expect(block).toContain("Image(row.photoUrl ?? '')");
		expect(block).toContain(".width(32)");
		expect(block).toContain(".height(32)");
		expect(block).toContain(".borderRadius(10)");
		expect(block).toContain("SymbolGlyph(this.avatarSymbolOf(row))");
		expect(block).toContain("if (row.working)");
		expect(block).toContain(".backgroundColor('#22C55E')");
		expect(block).toContain("orphanAvatarBadge(orphan: HarmonyOrphanRow)");
	});

	test("mounts native CapsuleSegmentButtonV2 lane switcher with tick haptic in BOTH sessionPane and sessionsSheetBody", () => {
		const switcherStart = INDEX.indexOf("sessionLaneSwitcher()");
		const switcherEnd = INDEX.indexOf("paneRowBody(row: HarmonySessionRow)", switcherStart);
		const switcherBlock = INDEX.slice(switcherStart, switcherEnd);
		expect(switcherBlock).toContain("CapsuleSegmentButtonV2({");
		expect(switcherBlock).toContain("app.string.sessions_lane_all");
		expect(switcherBlock).toContain("app.string.sessions_lane_workbench");
		expect(switcherBlock).toContain("app.string.sessions_lane_bot");

		const selectBlock = INDEX.slice(
			INDEX.indexOf("private selectLaneFilter("),
			INDEX.indexOf("private totalSessionIdentityCount("),
		);
		expect(selectBlock).toContain("triggerHaptic('tick')");

		const paneStart = INDEX.indexOf("sessionPane() {");
		const paneEnd = INDEX.indexOf("private listPaneWidth()", paneStart);
		const paneBlock = INDEX.slice(paneStart, paneEnd > paneStart ? paneEnd : paneStart + 12000);
		expect(paneBlock).toContain("this.sessionLaneSwitcher()");
		expect(paneBlock).toContain("this.paneRowBody(row)");
		expect(paneBlock).toContain("app.string.sessions_empty_modes_hint");
		expect(paneBlock).toContain("row.lane === 'group' ? 'openGroup' : 'openBot'");

		const sheetStart = INDEX.indexOf("sessionsSheetBody() {");
		const sheetEnd = INDEX.indexOf("private primaryTextColor()", sheetStart);
		const sheetBlock = INDEX.slice(sheetStart, sheetEnd);
		expect(sheetBlock).toContain("this.sessionLaneSwitcher()");
		expect(sheetBlock).toContain("this.sessionRowBody(row)");

		// paneRowBody renders the badge from the live-mirrored row; sessionRowBody renders it from the row itself
		expect(INDEX.slice(INDEX.indexOf("paneRowBody(row: HarmonySessionRow)"), paneStart)).toContain(
			"this.sessionAvatarBadge(this.liveSessionRow(row))",
		);
		expect(INDEX.slice(INDEX.indexOf("sessionRowBody(row: HarmonySessionRow)"), sheetStart)).toContain(
			"this.sessionAvatarBadge(row)",
		);
	});

	test("setSessions updates the live mirror unconditionally for wide sessionPane and desktop card", () => {
		const start = INDEX.indexOf("setSessions(payload: string): void {");
		const end = INDEX.indexOf("setConnectInfo(payload: string): void {", start);
		const block = INDEX.slice(start, end);
		expect(block).not.toContain("if (!this.sessionSheetOpen)");
		expect(block).toContain("this.sessionRows = parsed.sessions;");
		expect(block).toContain("this.sessionOrphans = parsed.orphans ?? [];");
		expect(block).toContain("this.publishCard();");
	});
});

describe("Wave-11 Stream 11D: Bilingual string parity (base vs en_US)", () => {
	test("every Wave-11 lane & avatar copy key exists in both base and en_US string.json", () => {
		const baseMap = new Map(BASE_STRINGS.string.map(s => [s.name, s.value]));
		const enMap = new Map(EN_STRINGS.string.map(s => [s.name, s.value]));
		const requiredKeys = [
			"sessions_lane_all",
			"sessions_lane_workbench",
			"sessions_lane_bot",
			"sessions_lane_empty_workbench",
			"sessions_lane_empty_bot",
			"sessions_orphan_hint",
			"sessions_empty_modes_hint",
		];
		for (const key of requiredKeys) {
			expect(baseMap.get(key)).toBeTruthy();
			expect(enMap.get(key)).toBeTruthy();
		}
		expect(baseMap.get("sessions_lane_all")).toBe("全部");
		expect(baseMap.get("sessions_lane_workbench")).toBe("工作台");
		expect(baseMap.get("sessions_lane_bot")).toBe("Bot");
		expect(enMap.get("sessions_lane_all")).toBe("All");
		expect(enMap.get("sessions_lane_workbench")).toBe("Workbench");
		expect(enMap.get("sessions_lane_bot")).toBe("Bot");

		const baseOnlyAllow = new Set(["module_desc", "ability_desc"]);
		const missingInEn = [...baseMap.keys()].filter(k => !enMap.has(k) && !baseOnlyAllow.has(k));
		const missingInBase = [...enMap.keys()].filter(k => !baseMap.has(k));
		expect(missingInEn).toEqual([]);
		expect(missingInBase).toEqual([]);
	});
});
