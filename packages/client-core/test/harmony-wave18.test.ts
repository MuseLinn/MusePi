import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const HARMONY = join(import.meta.dir, "../../../apps/harmony");
const ENTRY_ETS = join(HARMONY, "entry/src/main/ets");
const LOCAL_RUNTIME = readFileSync(join(ENTRY_ETS, "common/local-runtime.ets"), "utf8");
const SETTINGS = readFileSync(join(ENTRY_ETS, "components/MuseSettings.ets"), "utf8");
const BASE_STRINGS = JSON.parse(
	readFileSync(join(HARMONY, "entry/src/main/resources/base/element/string.json"), "utf8"),
) as { string: Array<{ name: string; value: string }> };
const EN_STRINGS = JSON.parse(
	readFileSync(join(HARMONY, "entry/src/main/resources/en_US/element/string.json"), "utf8"),
) as { string: Array<{ name: string; value: string }> };

interface LocalRuntimeWave18Module {
	LOCAL_RUNTIME_EDITION_OPENEULER: string;
	LOCAL_RUNTIME_EDITION_UML: string;
	LOCAL_RUNTIME_CONTAINER_DISTRO: string;
	LOCAL_RUNTIME_CONTAINER_ARCH: string;
	LOCAL_RUNTIME_KERNEL_VERSION: string;
	LOCAL_RUNTIME_OPENEULER_BUNDLE: string;
	LOCAL_RUNTIME_HISHELL_BUNDLE: string;
	LOCAL_RUNTIME_UML_SEED_SHA256: string;
	resolveRuntimeFormFactor(
		deviceType: string,
		freeformWindow: boolean,
	): {
		formFactor: string;
		isPcMode: boolean;
		primaryEdition: string;
		secondaryEdition: string;
		editionOrder: string[];
		deviceType: string;
		freeformWindow: boolean;
	};
	buildOpenEulerBootstrapCommand(port: number): string;
	formatSha256Prefix(sha256: string, length?: number): string;
}

function loadLocalRuntimeWave18(): LocalRuntimeWave18Module {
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
	LOCAL_RUNTIME_EDITION_OPENEULER,
	LOCAL_RUNTIME_EDITION_UML,
	LOCAL_RUNTIME_CONTAINER_DISTRO,
	LOCAL_RUNTIME_CONTAINER_ARCH,
	LOCAL_RUNTIME_KERNEL_VERSION,
	LOCAL_RUNTIME_OPENEULER_BUNDLE,
	LOCAL_RUNTIME_HISHELL_BUNDLE,
	LOCAL_RUNTIME_UML_SEED_SHA256,
	resolveRuntimeFormFactor,
	buildOpenEulerBootstrapCommand,
	formatSha256Prefix,
};`,
	) as (...args: unknown[]) => LocalRuntimeWave18Module;
	return factory({}, {}, {}, { warn: () => {}, error: () => {} }, undefined, { get: () => "", set: () => {} });
}

const runtime = loadLocalRuntimeWave18();

describe("Wave-18/27: Dual-Mode HarmonyOS Local Linux Runtime Model", () => {
	test("detects PC / 2in1 / freeform computer mode vs phone / tablet touch mode and orders openEuler vs uml", () => {
		const pcNative = runtime.resolveRuntimeFormFactor("2in1", false);
		expect(pcNative.isPcMode).toBe(true);
		expect(pcNative.formFactor).toBe("pc");
		expect(pcNative.primaryEdition).toBe("openeuler");
		expect(pcNative.secondaryEdition).toBe("uml");
		expect(pcNative.editionOrder).toEqual(["openeuler", "uml"]);

		const matePadEdgePcMode = runtime.resolveRuntimeFormFactor("tablet", true);
		expect(matePadEdgePcMode.isPcMode).toBe(true);
		expect(matePadEdgePcMode.formFactor).toBe("pc");
		expect(matePadEdgePcMode.editionOrder).toEqual(["openeuler", "uml"]);

		const matePadEdgeTabletMode = runtime.resolveRuntimeFormFactor("tablet", false);
		expect(matePadEdgeTabletMode.isPcMode).toBe(false);
		expect(matePadEdgeTabletMode.formFactor).toBe("tablet");
		expect(matePadEdgeTabletMode.primaryEdition).toBe("uml");
		expect(matePadEdgeTabletMode.editionOrder).toEqual(["uml", "openeuler"]);

		const phoneMode = runtime.resolveRuntimeFormFactor("phone", false);
		expect(phoneMode.isPcMode).toBe(false);
		expect(phoneMode.formFactor).toBe("phone");
		expect(phoneMode.primaryEdition).toBe("uml");
		expect(phoneMode.editionOrder).toEqual(["uml", "openeuler"]);
	});

	test("pins openEuler + HiShell bundle IDs, Alpine 3.24.4 ARM64 UML 6.18 metadata, and bootstrap command", () => {
		expect(runtime.LOCAL_RUNTIME_CONTAINER_DISTRO).toBe("Alpine 3.24.4");
		expect(runtime.LOCAL_RUNTIME_CONTAINER_ARCH).toBe("arm64");
		expect(runtime.LOCAL_RUNTIME_KERNEL_VERSION).toBe("Linux 6.18.67 UML");
		expect(runtime.LOCAL_RUNTIME_OPENEULER_BUNDLE).toBe("com.huawei.developer.rgm.images_openeuler22.03");
		expect(runtime.LOCAL_RUNTIME_HISHELL_BUNDLE).toBe("com.huawei.hmos.hishell");
		expect(runtime.LOCAL_RUNTIME_UML_SEED_SHA256).toBe(
			"da848292db7bf97af5998b3e8f5f8e80624fc9b8395c0f9c6eac9a07026cecc9",
		);

		const openEulerDefault = runtime.buildOpenEulerBootstrapCommand(3113);
		expect(openEulerDefault).toContain("dnf install -y");
		expect(openEulerDefault).toContain("musepi-linux-arm64");
		expect(openEulerDefault).toContain("local-daemon.token");
		expect(openEulerDefault).toContain("hostname -I");
		expect(openEulerDefault).toContain(
			'~/.local/bin/musepi serve --port 3113 --host 0.0.0.0 --remote-token "$TOKEN"',
		);
		expect(runtime.buildOpenEulerBootstrapCommand(0)).toContain("--port 3113");

		expect(runtime.formatSha256Prefix(runtime.LOCAL_RUNTIME_UML_SEED_SHA256, 8)).toBe("da848292…");
		expect(runtime.formatSha256Prefix("invalid")).toBe("");
	});
});

describe("Wave-18/27: MuseSettings 2-Card Code Workbench UI Contract", () => {
	test("Hero card displays live detected form factor from deviceInfo.deviceType + windowState freeform signal", () => {
		expect(SETTINGS).toContain(
			"resolveRuntimeFormFactor(rawDeviceType, isFreeformWindowStatus(this.winState.windowStatus))",
		);
		expect(SETTINGS).toContain("app.string.runtime_form_pc");
		expect(SETTINGS).toContain("app.string.runtime_form_tablet_phone");
		expect(SETTINGS).toContain("app.string.runtime_probe_loopback_btn");
	});

	test("renders strictly 2 clean workbench cards (openEuler + built-in ARM64 UML) with zero Termony/Alpine container card", () => {
		expect(SETTINGS).toContain("workbenchOpenEulerCard()");
		expect(SETTINGS).toContain("workbenchBuiltinVmCard()");
		expect(SETTINGS).not.toContain("workbenchAlpineContainerCard");
		expect(SETTINGS).not.toContain("Termony");
		expect(SETTINGS).not.toContain("TinyEMU");
		expect(SETTINGS).toContain(
			"if (this.isPcFormFactor()) {\n\t\t\t\t\tthis.workbenchOpenEulerCard()\n\t\t\t\t\tthis.workbenchBuiltinVmCard()\n\t\t\t\t} else {\n\t\t\t\t\tthis.workbenchBuiltinVmCard()\n\t\t\t\t\tthis.workbenchOpenEulerCard()\n\t\t\t\t}",
		);
		expect(SETTINGS).toContain("this.handleOpenHishellTerminal()");
		expect(SETTINGS).toContain("buildOpenEulerBootstrapCommand(this.localActivePort())");
		expect(SETTINGS).toContain("this.copyOpenEulerCommand()");
	});
});

describe("Wave-18/27: Bilingual string parity (base vs en_US)", () => {
	test("all workbench and onboarding keys exist in both base and en_US with full 1:1 parity", () => {
		const baseMap = new Map(BASE_STRINGS.string.map(s => [s.name, s.value]));
		const enMap = new Map(EN_STRINGS.string.map(s => [s.name, s.value]));
		const requiredKeys = [
			"runtime_form_pc",
			"runtime_form_tablet_phone",
			"runtime_probe_loopback_btn",
			"runtime_ed1_overline",
			"runtime_ed1_title",
			"runtime_ed1_badge_pc",
			"runtime_ed1_badge_pc_only",
			"runtime_ed1_badge_tech",
			"runtime_ed1_desc",
			"runtime_ed1_cmd_label",
			"runtime_ed1_copy_btn",
			"onboarding_s2_sub",
			"onboarding_s2_local_title",
			"onboarding_s2_local_sub",
			"onboarding_mode_local_title",
			"onboarding_mode_local_desc",
		];
		for (const key of requiredKeys) {
			expect(baseMap.get(key), `base missing ${key}`).toBeTruthy();
			expect(enMap.get(key), `en_US missing ${key}`).toBeTruthy();
			expect(baseMap.get(key), `base has stale Termony in ${key}`).not.toContain("Termony");
			expect(enMap.get(key), `en_US has stale Termony in ${key}`).not.toContain("Termony");
		}
		const baseOnlyAllow = new Set(["module_desc", "ability_desc"]);
		const missingInEn = [...baseMap.keys()].filter(k => !enMap.has(k) && !baseOnlyAllow.has(k));
		const missingInBase = [...enMap.keys()].filter(k => !baseMap.has(k));
		expect(missingInEn).toEqual([]);
		expect(missingInBase).toEqual([]);
	});
});
