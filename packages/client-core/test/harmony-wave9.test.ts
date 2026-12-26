import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const HARMONY = join(import.meta.dir, "../../../apps/harmony");
const MODULE_JSON5 = readFileSync(join(HARMONY, "entry/src/main/module.json5"), "utf8");
const INDEX = readFileSync(join(HARMONY, "entry/src/main/ets/pages/Index.ets"), "utf8");
const SETTINGS = readFileSync(join(HARMONY, "entry/src/main/ets/components/MuseSettings.ets"), "utf8");
const LOCAL_RUNTIME = readFileSync(join(HARMONY, "entry/src/main/ets/common/local-runtime.ets"), "utf8");
const BASE_STRINGS = JSON.parse(
	readFileSync(join(HARMONY, "entry/src/main/resources/base/element/string.json"), "utf8"),
) as { string: Array<{ name: string; value: string }> };
const EN_STRINGS = JSON.parse(
	readFileSync(join(HARMONY, "entry/src/main/resources/en_US/element/string.json"), "utf8"),
) as { string: Array<{ name: string; value: string }> };

interface LocalRuntimePureModule {
	DEFAULT_MIRROR_PROBE_TIMEOUT_MS: number;
	LOCAL_RUNTIME_DIR_NAME: string;
	LOCAL_RUNTIME_IMAGE_FILENAME: string;
	LOCAL_RUNTIME_MIRRORS: Array<{ id: string; region: string; label: string; probeUrl: string; imageBaseUrl: string }>;
	parseCustomMirrorUrl(raw: string): string | null;
	resolveMirrorPresets(
		customMirrorUrl: string | null,
	): Array<{ id: string; region: string; label: string; probeUrl: string; imageBaseUrl: string }>;
	resolveLocalRuntimeImageUrl(baseUrl: string, artifactName?: string): string;
	pickFastestMirrorId(probes: Array<{ id: string; reachable: boolean; latencyMs: number | null }>): string | null;
	normalizeSha256(raw: string): string;
	bytesToHex(bytes: Uint8Array): string;
	localRuntimeDirOf(filesDir: string): string;
	parseLocalLinuxPort(raw: string): number | null;
	resolveLocalLinuxPorts(customPort: number | null): number[];
}

function loadLocalRuntimePure(): LocalRuntimePureModule {
	// Strip ArkTS kit imports + PrefsStore import so pure logic executes in Bun.
	const stripped = LOCAL_RUNTIME.replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, "").replace(
		/^export\s+/gm,
		"",
	);
	const transpiler = new Bun.Transpiler({ loader: "ts" });
	const js = transpiler.transformSync(stripped);
	const factory = new Function(
		"http",
		"fs",
		"cryptoFramework",
		"hilog",
		"PrefsStore",
		`${js}
return {
	DEFAULT_MIRROR_PROBE_TIMEOUT_MS,
	LOCAL_RUNTIME_DIR_NAME,
	LOCAL_RUNTIME_IMAGE_FILENAME,
	LOCAL_RUNTIME_MIRRORS,
	parseCustomMirrorUrl,
	resolveMirrorPresets,
	resolveLocalRuntimeImageUrl,
	pickFastestMirrorId,
	normalizeSha256,
	bytesToHex,
	localRuntimeDirOf,
	parseLocalLinuxPort,
	resolveLocalLinuxPorts,
};`,
	) as (...args: unknown[]) => LocalRuntimePureModule;
	return factory({}, {}, {}, { warn: () => {} }, { get: () => "", set: () => {} });
}

const runtimePure = loadLocalRuntimePure();

describe("Wave-9 Stream 9B: Unified Multi-Form HAP (phone + tablet + 2in1)", () => {
	test("module.json5 declares phone, tablet, and 2in1 deviceTypes", () => {
		expect(MODULE_JSON5).toContain('"deviceTypes": ["phone", "tablet", "2in1"]');
	});
});

describe("Wave-9 Stream 9B: Native SymbolGlyph + SymbolEffect tab & rail icons", () => {
	test("Index.ets no longer renders static app.media.tab_* SVGs", () => {
		expect(INDEX).not.toContain("app.media.tab_connect");
		expect(INDEX).not.toContain("app.media.tab_chat");
		expect(INDEX).not.toContain("app.media.tab_settings");
	});

	test("side rail uses outlined/filled SymbolGlyph pairs with BounceSymbolEffect and springMotion", () => {
		expect(INDEX).toContain("$r('sys.symbol.desktop')");
		expect(INDEX).toContain("$r('sys.symbol.desktop_fill')");
		expect(INDEX).toContain("$r('sys.symbol.message')");
		expect(INDEX).toContain("$r('sys.symbol.message_fill')");
		expect(INDEX).toContain("$r('sys.symbol.gearshape')");
		expect(INDEX).toContain("$r('sys.symbol.gearshape_fill')");
		expect(INDEX).toContain("@Local tabTriggerConnect: number = -1;");
		expect(INDEX).toContain("@Local tabTriggerChat: number = -1;");
		expect(INDEX).toContain("@Local tabTriggerSettings: number = -1;");
		expect(INDEX).not.toContain("new ReplaceSymbolEffect(EffectScope.WHOLE, ReplaceEffectType.CROSS_FADE)");
		expect(INDEX).toContain("new BounceSymbolEffect(EffectScope.WHOLE, EffectDirection.UP)");
		expect(INDEX).toContain("curves.springMotion(");
	});

	test("floating bottom tab bar uses TabBarSymbol + SymbolGlyphModifier + BounceSymbolEffect", () => {
		expect(INDEX).toContain("SymbolGlyphModifier");
		expect(INDEX).toContain("const tabSymbol: TabBarSymbol = {");
		expect(INDEX).toContain("BottomTabBarStyle.of(tabSymbol, text)");
		expect(INDEX).toContain("new BounceSymbolEffect(EffectScope.WHOLE, EffectDirection.UP)");
	});
});

describe("Wave-9 Stream 9B: MuseSettings refactored to Code Workbench native standard", () => {
	test("no crude single-character Chinese tile placeholders remain in sectionList or hubPage", () => {
		for (const glyph of ["'外'", "'语'", "'通'", "'声'", "'电'", "'帮'", "'关'", "'存'"]) {
			expect(SETTINGS, `found legacy glyph ${glyph}`).not.toContain(glyph);
		}
	});

	test("all 10 settings destinations use verified SymbolGlyph icons and semantic tile colors", () => {
		for (const symbol of [
			"sys.symbol.paintbrush_fill",
			"sys.symbol.square_stack_3d_fill",
			"sys.symbol.translate",
			"sys.symbol.bell_fill",
			"sys.symbol.mic_fill",
			"sys.symbol.pc_fill",
			"sys.symbol.desktop_fill",
			"sys.symbol.externaldrive_fill",
			"sys.symbol.wrench_and_screwdriver_fill",
			"sys.symbol.info_circle_fill",
		]) {
			expect(SETTINGS, `missing symbol ${symbol}`).toContain(symbol);
		}
	});

	test("all 9 consolidated subpages (with Interface Material merged into Appearance) and core native controls exist", () => {
		for (const builder of [
			"appearancePage()",
			"languagePage()",
			"notificationsPage()",
			"voicePage()",
			"workbenchPage()",
			"computersPage()",
			"diagnosticsPage()",
			"aboutPage()",
			"storagePage()",
		]) {
			expect(SETTINGS, `missing ${builder}`).toContain(builder);
		}
		expect(SETTINGS).toContain("Toggle({ type: ToggleType.Switch, isOn: this.notificationsOn })");
		expect(SETTINGS).toContain("Toggle({ type: ToggleType.Switch, isOn: this.notifyOnFinish })");
		expect(SETTINGS).toContain("Toggle({ type: ToggleType.Switch, isOn: this.notifyDnd })");
		expect(SETTINGS).toContain("Slider({");
		expect(SETTINGS).toContain("HdsColorPicker({");
		expect(SETTINGS).toContain("CapsuleSegmentButtonV2({");
		expect(SETTINGS).toContain("Progress({");
		expect(SETTINGS).toContain("$r('app.media.brand_42')");
	});
});

describe("Wave-9 Stream 9B: Smart Mirror Race & On-Demand Local Linux Image Manager", () => {
	test("built-in mirrors include Global (GitHub, Cloudflare) and China (TUNA, Aliyun, Huawei) with 1.5s timeout", () => {
		expect(runtimePure.DEFAULT_MIRROR_PROBE_TIMEOUT_MS).toBe(1500);
		const ids = runtimePure.LOCAL_RUNTIME_MIRRORS.map(m => m.id);
		expect(ids).toEqual(["github", "cloudflare", "tuna", "aliyun", "huawei"]);
		expect(LOCAL_RUNTIME).toContain("method: http.RequestMethod.HEAD");
		expect(LOCAL_RUNTIME).toContain("Promise.all(tasks)");
	});

	test("custom mirror URL validation and preset merging work cleanly", () => {
		expect(runtimePure.parseCustomMirrorUrl("https://mirror.example.com/alpine///")).toBe(
			"https://mirror.example.com/alpine",
		);
		expect(runtimePure.parseCustomMirrorUrl("http://192.168.1.9:8080/rootfs")).toBe("http://192.168.1.9:8080/rootfs");
		expect(runtimePure.parseCustomMirrorUrl("ftp://invalid.example.com")).toBeNull();
		expect(runtimePure.parseCustomMirrorUrl("not-a-url")).toBeNull();

		const presets = runtimePure.resolveMirrorPresets("https://mirror.example.com/alpine/");
		expect(presets.map(p => p.id)).toContain("custom");
		expect(presets.find(p => p.id === "custom")?.imageBaseUrl).toBe("https://mirror.example.com/alpine");
	});

	test("fastest mirror picker selects lowest-latency reachable mirror", () => {
		expect(
			runtimePure.pickFastestMirrorId([
				{ id: "github", reachable: false, latencyMs: null },
				{ id: "tuna", reachable: true, latencyMs: 140 },
				{ id: "aliyun", reachable: true, latencyMs: 58 },
				{ id: "huawei", reachable: true, latencyMs: 92 },
			]),
		).toBe("aliyun");
		expect(runtimePure.pickFastestMirrorId([{ id: "github", reachable: false, latencyMs: null }])).toBeNull();
	});

	test("image URL, sandbox path, SHA-256 normalization, and streaming downloader contract", () => {
		expect(runtimePure.localRuntimeDirOf("/data/storage/el2/base/files/")).toBe(
			"/data/storage/el2/base/files/linux-runtime",
		);
		expect(runtimePure.LOCAL_RUNTIME_IMAGE_FILENAME).toBe("rootfs.ext4");
		expect(runtimePure.resolveLocalRuntimeImageUrl("https://mirror.example.com/alpine/")).toBe(
			"https://mirror.example.com/alpine/alpine-minirootfs-3.21.3-aarch64.tar.gz",
		);
		expect(runtimePure.resolveLocalRuntimeImageUrl("https://mirror.example.com/rootfs.ext4")).toBe(
			"https://mirror.example.com/rootfs.ext4",
		);
		expect(runtimePure.normalizeSha256("A".repeat(64))).toBe("a".repeat(64));
		expect(runtimePure.normalizeSha256("short")).toBe("");
		expect(runtimePure.bytesToHex(new Uint8Array([0, 15, 16, 255]))).toBe("000f10ff");

		expect(LOCAL_RUNTIME).toContain("import { cryptoFramework } from '@kit.CryptoArchitectureKit';");
		expect(LOCAL_RUNTIME).toContain("cryptoFramework.createMd('SHA256')");
		expect(LOCAL_RUNTIME).toContain("request.requestInStream(");
		expect(LOCAL_RUNTIME).toContain("export function getLocalRuntimeStorageInfo(");
		expect(LOCAL_RUNTIME).toContain("export async function downloadLocalRuntimeImage(");
		expect(LOCAL_RUNTIME).toContain("export function clearLocalRuntimeImage(");
		expect(LOCAL_RUNTIME).toContain("export async function probeLocalRuntimeMirrors(");
	});
});

describe("Wave-9 Stream 9B: String resource parity (base vs en_US)", () => {
	test("base and en_US string.json have matching Wave-9 keys and no missing translations", () => {
		const baseKeys = new Set(BASE_STRINGS.string.map(s => s.name));
		const enKeys = new Set(EN_STRINGS.string.map(s => s.name));
		// Check every key added in base exists in en_US (ignoring module_desc/ability_desc which base-only declares)
		const baseOnlyAllow = new Set(["module_desc", "ability_desc"]);
		const missingInEn = [...baseKeys].filter(k => !enKeys.has(k) && !baseOnlyAllow.has(k));
		const missingInBase = [...enKeys].filter(k => !baseKeys.has(k));
		expect(missingInEn).toEqual([]);
		expect(missingInBase).toEqual([]);
	});
});
