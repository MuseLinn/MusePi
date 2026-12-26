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
	LOCAL_RUNTIME_EDITION_ALPINE: string;
	LOCAL_RUNTIME_CONTAINER_DISTRO: string;
	LOCAL_RUNTIME_CONTAINER_ARCH: string;
	LOCAL_RUNTIME_ALPINE_SHA256: string;
	LOCAL_RUNTIME_OPENEULER_BUNDLE: string;
	LOCAL_RUNTIME_REMOTE_ARTIFACT: string;
	LOCAL_RUNTIME_MIRRORS: Array<{ id: string; region: string; label: string; probeUrl: string; imageBaseUrl: string }>;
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
	buildLocalLinuxBootstrapCommand(distro: string, port: number): string;
	expectedSha256ForMirror(mirrorId: string, imageUrl: string): string;
	formatSha256Prefix(sha256: string, length?: number): string;
	resolveLocalRuntimeImageUrl(baseUrl: string, artifactName?: string): string;
}

function loadLocalRuntimeWave18(): LocalRuntimeWave18Module {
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
	LOCAL_RUNTIME_EDITION_OPENEULER,
	LOCAL_RUNTIME_EDITION_ALPINE,
	LOCAL_RUNTIME_CONTAINER_DISTRO,
	LOCAL_RUNTIME_CONTAINER_ARCH,
	LOCAL_RUNTIME_ALPINE_SHA256,
	LOCAL_RUNTIME_OPENEULER_BUNDLE,
	LOCAL_RUNTIME_REMOTE_ARTIFACT,
	LOCAL_RUNTIME_MIRRORS,
	resolveRuntimeFormFactor,
	buildOpenEulerBootstrapCommand,
	buildLocalLinuxBootstrapCommand,
	expectedSha256ForMirror,
	formatSha256Prefix,
	resolveLocalRuntimeImageUrl,
};`,
	) as (...args: unknown[]) => LocalRuntimeWave18Module;
	return factory({}, {}, {}, { warn: () => {} }, { get: () => "", set: () => {} });
}

const runtime = loadLocalRuntimeWave18();

describe("Wave-18 Stream 18B: Dual-Edition HarmonyOS Local Linux Runtime Model", () => {
	test("detects PC / 2in1 / freeform computer mode vs phone / tablet touch mode and orders editions accordingly", () => {
		const pcNative = runtime.resolveRuntimeFormFactor("2in1", false);
		expect(pcNative.isPcMode).toBe(true);
		expect(pcNative.formFactor).toBe("pc");
		expect(pcNative.primaryEdition).toBe("openeuler");
		expect(pcNative.secondaryEdition).toBe("alpine");
		expect(pcNative.editionOrder).toEqual(["openeuler", "alpine"]);

		const matePadEdgePcMode = runtime.resolveRuntimeFormFactor("tablet", true);
		expect(matePadEdgePcMode.isPcMode).toBe(true);
		expect(matePadEdgePcMode.formFactor).toBe("pc");
		expect(matePadEdgePcMode.editionOrder).toEqual(["openeuler", "alpine"]);

		const matePadEdgeTabletMode = runtime.resolveRuntimeFormFactor("tablet", false);
		expect(matePadEdgeTabletMode.isPcMode).toBe(false);
		expect(matePadEdgeTabletMode.formFactor).toBe("tablet");
		expect(matePadEdgeTabletMode.primaryEdition).toBe("alpine");
		expect(matePadEdgeTabletMode.editionOrder).toEqual(["alpine", "openeuler"]);

		const phoneMode = runtime.resolveRuntimeFormFactor("phone", false);
		expect(phoneMode.isPcMode).toBe(false);
		expect(phoneMode.formFactor).toBe("phone");
		expect(phoneMode.primaryEdition).toBe("alpine");
		expect(phoneMode.editionOrder).toEqual(["alpine", "openeuler"]);
	});

	test("builds dedicated openEuler (融合开发引擎) bootstrap command and preserves Alpine/Debian fallbacks", () => {
		const openEulerDefault = runtime.buildOpenEulerBootstrapCommand(3113);
		expect(openEulerDefault).toContain("dnf install -y");
		expect(openEulerDefault).toContain("https://bun.sh/install");
		expect(openEulerDefault).toContain("musepi daemon --host 127.0.0.1 --port 3113");

		expect(runtime.buildLocalLinuxBootstrapCommand("openeuler", 8301)).toBe(
			runtime.buildOpenEulerBootstrapCommand(8301),
		);
		expect(runtime.buildOpenEulerBootstrapCommand(0)).toContain("--port 3113");
		expect(runtime.buildLocalLinuxBootstrapCommand("alpine", 3113)).toContain("apk add --no-cache");
		expect(runtime.buildLocalLinuxBootstrapCommand("debian", 3113)).toContain(
			"musepi daemon --host 127.0.0.1 --port 3113",
		);
	});

	test("pins Alpine v3.21 aarch64 mirror URLs and verifies official SHA-256 for built-in mirrors", () => {
		expect(runtime.LOCAL_RUNTIME_CONTAINER_DISTRO).toBe("Alpine 3.21.3");
		expect(runtime.LOCAL_RUNTIME_CONTAINER_ARCH).toBe("aarch64");
		expect(runtime.LOCAL_RUNTIME_REMOTE_ARTIFACT).toBe("alpine-minirootfs-3.21.3-aarch64.tar.gz");
		expect(runtime.LOCAL_RUNTIME_ALPINE_SHA256).toBe(
			"ead8a4b37867bd19e7417dd078748e2312c0aea364403d96758d63ea8ff261ea",
		);
		expect(runtime.LOCAL_RUNTIME_OPENEULER_BUNDLE).toBe("com.huawei.developer.rgm.images_openeuler22.03");

		for (const id of ["cloudflare", "tuna", "aliyun", "huawei"]) {
			const mirror = runtime.LOCAL_RUNTIME_MIRRORS.find(m => m.id === id);
			expect(mirror, `mirror ${id}`).toBeDefined();
			expect(mirror!.imageBaseUrl).toContain("/alpine/v3.21/releases/aarch64");
			const imageUrl = runtime.resolveLocalRuntimeImageUrl(mirror!.imageBaseUrl);
			expect(imageUrl.endsWith("/alpine-minirootfs-3.21.3-aarch64.tar.gz")).toBe(true);
			expect(runtime.expectedSha256ForMirror(id, imageUrl)).toBe(runtime.LOCAL_RUNTIME_ALPINE_SHA256);
		}
		expect(
			runtime.expectedSha256ForMirror(
				"custom",
				"https://mirror.example.com/alpine-minirootfs-3.21.3-aarch64.tar.gz",
			),
		).toBe("");
		expect(runtime.formatSha256Prefix(runtime.LOCAL_RUNTIME_ALPINE_SHA256, 16)).toBe("ead8a4b37867bd19…");
		expect(runtime.formatSha256Prefix("invalid")).toBe("");
	});
});

describe("Wave-18 Stream 18B: MuseSettings Dual-Edition Code Workbench UI Contract", () => {
	test("Hero card displays live detected form factor from deviceInfo.deviceType + windowState freeform signal", () => {
		expect(SETTINGS).toContain(
			"resolveRuntimeFormFactor(rawDeviceType, isFreeformWindowStatus(this.winState.windowStatus))",
		);
		expect(SETTINGS).toContain("app.string.runtime_form_pc");
		expect(SETTINGS).toContain("app.string.runtime_form_tablet_phone");
		expect(SETTINGS).toContain("app.string.runtime_probe_loopback_btn");
	});

	test("renders distinct Edition 1 (openEuler Fusion Dev Engine) and Edition 2 (Alpine 3.21.3 aarch64) with form-factor priority", () => {
		expect(SETTINGS).toContain("workbenchOpenEulerCard()");
		expect(SETTINGS).toContain("workbenchAlpineContainerCard()");
		expect(SETTINGS).toContain(
			"if (this.isPcFormFactor()) {\n\t\t\t\t\tthis.workbenchOpenEulerCard()\n\t\t\t\t\tthis.workbenchAlpineContainerCard()\n\t\t\t\t} else {\n\t\t\t\t\tthis.workbenchAlpineContainerCard()\n\t\t\t\t\tthis.workbenchOpenEulerCard()\n\t\t\t\t}",
		);
		expect(SETTINGS).toContain("app.string.runtime_ed1_overline");
		expect(SETTINGS).toContain("app.string.runtime_ed1_title");
		expect(SETTINGS).toContain("app.string.runtime_ed1_badge_pc");
		expect(SETTINGS).toContain("app.string.runtime_ed1_badge_pc_only");
		expect(SETTINGS).toContain("app.string.runtime_ed1_badge_tech");
		expect(SETTINGS).toContain("buildOpenEulerBootstrapCommand(this.localActivePort())");
		expect(SETTINGS).toContain("this.copyOpenEulerCommand()");

		expect(SETTINGS).toContain("app.string.runtime_ed2_overline");
		expect(SETTINGS).toContain("app.string.runtime_ed2_title");
		expect(SETTINGS).toContain("app.string.runtime_ed2_badge_mobile");
		expect(SETTINGS).toContain("app.string.runtime_ed2_badge_tech");
		expect(SETTINGS).toContain("app.string.runtime_ed2_meta_version");
		expect(SETTINGS).toContain("app.string.runtime_ed2_meta_size");
		expect(SETTINGS).toContain("app.string.runtime_ed2_meta_sha256");
		expect(SETTINGS).toContain("app.string.runtime_ed2_meta_path");
		expect(SETTINGS).toContain("app.string.runtime_ed2_sha_verified");
		expect(SETTINGS).toContain("expectedSha256ForMirror(activeMirror.id, imageUrl)");
	});
});

describe("Wave-18 Stream 18B: Bilingual string parity (base vs en_US)", () => {
	test("all Wave-18 dual-edition keys exist in both base and en_US with full 1:1 parity", () => {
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
			"runtime_ed2_overline",
			"runtime_ed2_title",
			"runtime_ed2_badge_mobile",
			"runtime_ed2_badge_tech",
			"runtime_ed2_desc",
			"runtime_ed2_meta_version",
			"runtime_ed2_meta_size",
			"runtime_ed2_meta_sha256",
			"runtime_ed2_meta_path",
			"runtime_ed2_sha_verified",
			"runtime_ed2_fallback_title",
		];
		for (const key of requiredKeys) {
			expect(baseMap.get(key), `base missing ${key}`).toBeTruthy();
			expect(enMap.get(key), `en_US missing ${key}`).toBeTruthy();
		}
		const baseOnlyAllow = new Set(["module_desc", "ability_desc"]);
		const missingInEn = [...baseMap.keys()].filter(k => !enMap.has(k) && !baseOnlyAllow.has(k));
		const missingInBase = [...enMap.keys()].filter(k => !baseMap.has(k));
		expect(missingInEn).toEqual([]);
		expect(missingInBase).toEqual([]);
	});
});
