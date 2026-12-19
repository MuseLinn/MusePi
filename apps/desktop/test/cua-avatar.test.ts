import "./happy-dom-shim";
import { describe, expect, test } from "bun:test";
import {
	CUA_AVATAR_MAX_DATA_URL,
	CUA_AVATAR_PHOTO_INPUT_MAX,
	type CuaHolderEntry,
	cuaAvatarSignature,
	resolveCuaAvatar,
} from "../src/lib/cua-avatar";

const base: CuaHolderEntry = {
	botId: "bot-a",
	name: "鲸娘",
	appKey: "chrome",
	appName: "Chrome",
	level: "holding",
	color: "#4c8dff",
	botKnown: true,
};

const PHOTO = `data:image/png;base64,${"A".repeat(80)}`;

describe("CUA indicator avatar recipe (#W559)", () => {
	test("resolves a known default bot to the real orb preset, not monogram", () => {
		const spec = resolveCuaAvatar(base, { defaultPreset: "orbs" });
		expect(spec.capturable).toBe(true);
		expect(spec.preset).toBe("orbs");
		expect(spec.seed).toBe("bot-a");
		expect(spec.state).toBe("working");
		expect(spec.tint).toBe("#4c8dff");
		expect(spec.signals).toMatchObject({ phase: "tool", activity: "working" });
	});

	test("projects detailed bot activity into distinct running states", () => {
		const searching = resolveCuaAvatar(
			{ ...base, activity: { working: true, phase: "tool", tool: "grep", updatedAt: 1 } },
			{ defaultPreset: "orbs" },
		);
		expect(searching.state).toBe("searching");
		const writing = resolveCuaAvatar(
			{ ...base, activity: { working: true, phase: "tool", tool: "write", updatedAt: 2 } },
			{ defaultPreset: "orbs" },
		);
		expect(writing.state).toBe("composing");
		const approval = resolveCuaAvatar(
			{ ...base, activity: { working: false, phase: "awaiting-approval", tool: null, updatedAt: 3 } },
			{ defaultPreset: "orbs" },
		);
		expect(approval.state).toBe("waiting");
		expect(approval.signals.approvals).toBe(1);
	});

	test("a waiting holder is always waiting and overrides its working activity", () => {
		const spec = resolveCuaAvatar(
			{
				...base,
				level: "waiting",
				activity: { working: true, phase: "tool", tool: "bash", updatedAt: 1 },
			},
			{ defaultPreset: "orbs" },
		);
		expect(spec.waiting).toBe(true);
		expect(spec.state).toBe("waiting");
		expect(spec.signals.approvals).toBe(1);
		expect(spec.capturable).toBe(true);
	});

	test("maps Aora and pet identities to their pinned presets and styles", () => {
		const aora = resolveCuaAvatar({ ...base, avatar: "aora/pig" }, { defaultPreset: "orbs" });
		expect(aora).toMatchObject({ preset: "aora", style: "pig", capturable: true });
		const pet = resolveCuaAvatar(
			{ ...base, avatar: "pet/clover", material: "fluffy", mascotFaceColor: "black" },
			{ defaultPreset: "orbs" },
		);
		expect(pet).toMatchObject({
			preset: "pet",
			style: "clover",
			material: "fluffy",
			faceColor: "black",
			capturable: true,
		});
	});

	test("photo faces need a valid bounded image data URL; missing/bad photo falls back to monogram", () => {
		const ok = resolveCuaAvatar({ ...base, avatar: "photo" }, { photoSrc: PHOTO, defaultPreset: "orbs" });
		expect(ok).toMatchObject({ preset: "photo", photoSrc: PHOTO, capturable: true });
		expect(resolveCuaAvatar({ ...base, avatar: "photo" }, { defaultPreset: "orbs" }).capturable).toBe(false);
		expect(
			resolveCuaAvatar(
				{ ...base, avatar: "photo" },
				{ photoSrc: "data:image/svg+xml;base64,PHN2Zz4=", defaultPreset: "orbs" },
			).capturable,
		).toBe(false);
		expect(
			resolveCuaAvatar(
				{ ...base, avatar: "photo" },
				{
					photoSrc: `data:image/png;base64,${"A".repeat(CUA_AVATAR_PHOTO_INPUT_MAX + 1)}`,
					defaultPreset: "orbs",
				},
			).capturable,
		).toBe(false);
		// The output budget stays the indicator sanitizer's 160 KiB constant.
		expect(CUA_AVATAR_MAX_DATA_URL).toBe(160 * 1024);
	});

	test("unknown bots, empty bot ids and invalid identity fields fall back to monogram", () => {
		expect(resolveCuaAvatar({ ...base, botKnown: false }, { defaultPreset: "orbs" }).capturable).toBe(false);
		expect(resolveCuaAvatar({ ...base, botId: "" }, { defaultPreset: "orbs" }).capturable).toBe(false);
		// Invalid tint/preset metadata is dropped or normalized instead of leaking into CSS.
		const bad = resolveCuaAvatar({ ...base, color: "red; background:url(x)" }, { defaultPreset: "nope" });
		expect(bad.tint).toBeUndefined();
		expect(bad.preset).toBe("orbs");
	});

	test("capture signature changes with state/face/photo but not task/app title", () => {
		const sig = (entry: CuaHolderEntry, photoSrc?: string): string =>
			cuaAvatarSignature(entry, { photoSrc, defaultPreset: "orbs" });
		const initial = sig(base);
		expect(sig({ ...base, task: "整理发布说明", appName: "Finder", name: "改名" })).toBe(initial);
		expect(sig({ ...base, activity: { working: true, phase: "tool", tool: "bash" } })).not.toBe(initial);
		expect(sig({ ...base, level: "waiting" })).not.toBe(initial);
		expect(sig({ ...base, avatar: "aora/pig" })).not.toBe(initial);
		expect(sig({ ...base, avatar: "photo" }, PHOTO)).not.toBe(sig({ ...base, avatar: "photo" }));
		expect(sig({ ...base, avatar: "photo" }, PHOTO)).not.toBe(
			sig({ ...base, avatar: "photo" }, `${PHOTO.slice(0, -1)}B`),
		);
		expect(sig({ ...base, botKnown: false })).not.toBe(initial);
	});
});
