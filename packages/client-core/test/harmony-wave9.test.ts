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
	LOCAL_RUNTIME_DIR_NAME: string;
	LOCAL_RUNTIME_UML_SUBDIR: string;
	LOCAL_RUNTIME_UML_SEED_FILENAME: string;
	LOCAL_RUNTIME_UML_DISK_FILENAME: string;
	LOCAL_RUNTIME_UML_SEED_SHA256: string;
	LOCAL_RUNTIME_CONTAINER_DISTRO: string;
	LOCAL_RUNTIME_CONTAINER_ARCH: string;
	LOCAL_RUNTIME_KERNEL_VERSION: string;
	localRuntimeDirOf(filesDir: string): string;
	builtinVmDirOf(filesDir: string): string;
	parseLocalLinuxPort(raw: string): number | null;
	resolveLocalLinuxPorts(customPort: number | null): number[];
}

function loadLocalRuntimePure(): LocalRuntimePureModule {
	// Strip ArkTS kit imports + native/PrefsStore imports so pure logic executes in Bun.
	const stripped = LOCAL_RUNTIME.replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, "").replace(
		/^export\s+/gm,
		"",
	);
	const transpiler = new Bun.Transpiler({ loader: "ts" });
	const js = transpiler.transformSync(stripped);
	const factory = new Function(
		"common",
		"http",
		"fs",
		"hilog",
		"linuxVm",
		"PrefsStore",
		`${js}
return {
	LOCAL_RUNTIME_DIR_NAME,
	LOCAL_RUNTIME_UML_SUBDIR,
	LOCAL_RUNTIME_UML_SEED_FILENAME,
	LOCAL_RUNTIME_UML_DISK_FILENAME,
	LOCAL_RUNTIME_UML_SEED_SHA256,
	LOCAL_RUNTIME_CONTAINER_DISTRO,
	LOCAL_RUNTIME_CONTAINER_ARCH,
	LOCAL_RUNTIME_KERNEL_VERSION,
	localRuntimeDirOf,
	builtinVmDirOf,
	parseLocalLinuxPort,
	resolveLocalLinuxPorts,
};`,
	) as (...args: unknown[]) => LocalRuntimePureModule;
	return factory({}, {}, {}, { warn: () => {} }, {}, { get: () => "", set: () => {} });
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

	test("side rail uses outlined/filled SymbolGlyph pairs with BounceSymbolEffect and motionSpatialFast", () => {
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
		expect(INDEX).toContain("motionSpatialFast()");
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

describe("Wave-9 Stream 9B: Built-in ARM64 UML Linux Runtime Contract", () => {
	test("sandbox paths, seed digest metadata, and distro constants are declared", () => {
		expect(runtimePure.localRuntimeDirOf("/data/storage/el2/base/files/")).toBe(
			"/data/storage/el2/base/files/linux-runtime",
		);
		expect(runtimePure.builtinVmDirOf("/data/storage/el2/base/files/")).toBe(
			"/data/storage/el2/base/files/linux-runtime/uml",
		);
		expect(runtimePure.LOCAL_RUNTIME_DIR_NAME).toBe("linux-runtime");
		expect(runtimePure.LOCAL_RUNTIME_UML_SUBDIR).toBe("uml");
		expect(runtimePure.LOCAL_RUNTIME_UML_SEED_FILENAME).toBe("seed.extents.gz");
		expect(runtimePure.LOCAL_RUNTIME_UML_DISK_FILENAME).toBe("rootfs.img");
		expect(runtimePure.LOCAL_RUNTIME_UML_SEED_SHA256).toMatch(/^[0-9a-f]{64}$/);
		expect(runtimePure.LOCAL_RUNTIME_CONTAINER_ARCH).toBe("arm64");
		expect(runtimePure.LOCAL_RUNTIME_KERNEL_VERSION).toContain("Linux 6.18");
		expect(runtimePure.LOCAL_RUNTIME_CONTAINER_DISTRO).toContain("Alpine");
	});

	test("loopback port parsing and deduplication remain strict", () => {
		expect(runtimePure.parseLocalLinuxPort("3113")).toBe(3113);
		expect(runtimePure.parseLocalLinuxPort("0")).toBeNull();
		expect(runtimePure.parseLocalLinuxPort("70000")).toBeNull();
		expect(runtimePure.parseLocalLinuxPort("abc")).toBeNull();
		expect(runtimePure.resolveLocalLinuxPorts(8301)).toEqual([8301, 3113, 8399]);
		expect(runtimePure.resolveLocalLinuxPorts(9000)).toEqual([9000, 3113, 8301, 8399]);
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
