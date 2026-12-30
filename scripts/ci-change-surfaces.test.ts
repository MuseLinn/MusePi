/**
 * The surface classifier decides which CI buckets run, and a wrong answer is
 * invisible: a skipped job reports the same green as one that passed. These
 * cases pin the dependency direction that a plain "which directory changed"
 * rule would miss.
 */
import { describe, expect, test } from "bun:test";
import { classify, isDocumentation, surfacesFor } from "./ci-change-surfaces";

describe("documentation", () => {
	test("recognizes the tracked documentation set", () => {
		expect(isDocumentation("docs/guide.md")).toBe(true);
		expect(isDocumentation("docs/i18n/zh-CN.md")).toBe(true);
		expect(isDocumentation("README.md")).toBe(true);
		expect(isDocumentation("README.zh-CN.md")).toBe(true);
		expect(isDocumentation("README.i18n.yaml")).toBe(true);
	});

	test("treats another root file as code", () => {
		expect(isDocumentation("package.json")).toBe(false);
		expect(isDocumentation("AGENTS.md")).toBe(false);
	});
});

describe("surface classification", () => {
	test("a mobile change runs only the mobile surface", () => {
		expect(classify("apps/mobile/capacitor.config.ts")).toEqual(["mobile"]);
	});

	test("a desktop or client-package change runs only the GUI surface", () => {
		expect(classify("apps/desktop/src/app.tsx")).toEqual(["gui"]);
		expect(classify("packages/client/ui-shell/src/index.ts")).toEqual(["gui"]);
	});

	test("the shared renderer is bundled into the mobile shell too", () => {
		// The Capacitor build copies `packages/client-core/dist` into its webDir,
		// so a change here ships in the APK as well.
		expect(classify("packages/client-core/src/index.ts")).toEqual(["gui", "mobile"]);
	});

	test("the terminal renderer is imported by the engine", () => {
		expect(classify("packages/tui/src/index.ts")).toEqual(["tui", "engine"]);
	});

	test("the native addons are linked by the engine and both GUIs", () => {
		expect(classify("packages/natives/native/loader-state.js")).toEqual(["native", "engine", "gui"]);
	});

	test("a crate change spans Rust, native and every consumer", () => {
		expect(classify("crates/pi-natives/src/lib.rs")).toEqual(["rust", "native", "engine", "gui"]);
	});

	test("a Rust toolchain or Cargo change runs only the Rust surface", () => {
		expect(classify("Cargo.lock")).toEqual(["rust"]);
		expect(classify("rust-toolchain.toml")).toEqual(["rust"]);
	});

	test("an engine package also requires the GUI suites", () => {
		expect(classify("packages/coding-agent/src/main.ts")).toEqual(["engine", "gui"]);
	});

	test("an unrecognized path runs every surface", () => {
		for (const path of ["package.json", "bun.lock", ".github/workflows/ci.yml", "patches/x.patch", "AGENTS.md"]) {
			expect(classify(path).length, path).toBe(8);
		}
	});

	test("scopes TLA specs, web/assets/changelog, harmony, non-ci workflows, and scripts cleanly", () => {
		expect(classify("spec/Lease.tla")).toEqual(["tla"]);
		expect(classify("scripts/verify-tla.ts")).toEqual(["tla"]);
		expect(classify("web/index.html")).toEqual([]);
		expect(classify("assets/readme-banner.png")).toEqual([]);
		expect(classify("changelog.d/foo.md")).toEqual([]);
		expect(classify("packages/coding-agent/CHANGELOG.musepi.md")).toEqual([]);
		expect(classify("apps/harmony/entry/src/main/ets/pages/Index.ets")).toEqual([]);
		expect(classify(".github/workflows/harmony-contract.yml")).toEqual([]);
		expect(classify(".github/workflows/sync-models.yml")).toEqual(["engine"]);
		expect(classify("scripts/musl-release.test.ts")).toEqual(["engine"]);
		expect(classify("scripts/run-rs-task.ts")).toEqual(["rust", "engine"]);
		expect(classify("scripts/ci-release-build-binaries.ts")).toEqual(["engine", "native"]);
		expect(classify("scripts/ci-change-surfaces.ts").length).toBe(8);
	});

	test("desktop pet and Electron window paths trigger the desktop_pet surface alongside gui", () => {
		expect(classify("apps/desktop/src/companion-bubbles.tsx")).toEqual(["gui", "desktop_pet"]);
		expect(classify("apps/desktop/electron/main.cjs")).toEqual(["gui", "desktop_pet"]);
		expect(classify("apps/desktop/scripts/verify-desktop-companion-electron.mjs")).toEqual(["gui", "desktop_pet"]);
	});
});

describe("surfacesFor", () => {
	test("a docs-only push runs nothing", () => {
		const result = surfacesFor(["docs/guide.md", "README.md"]);
		expect(result.code).toBe(false);
		expect(
			Object.entries(result)
				.filter(([key]) => key !== "code")
				.every(([, value]) => value === false),
		).toBe(true);
	});

	test("an empty range runs everything, because it proves nothing shipped", () => {
		const result = surfacesFor([]);
		expect(Object.values(result).every(value => value === true)).toBe(true);
	});

	test("never skips the engine when only the GUI changed, but does skip mobile and desktop_pet", () => {
		const result = surfacesFor(["apps/desktop/src/app.tsx"]);
		expect(result.gui).toBe(true);
		expect(result.desktop_pet).toBe(false);
		expect(result.mobile).toBe(false);
		expect(result.engine).toBe(false);
	});

	test("counts every surface once, regardless of how many paths hit it", () => {
		const result = surfacesFor(["apps/mobile/a.ts", "apps/mobile/b.ts"]);
		expect(result.mobile).toBe(true);
		expect(result.code).toBe(true);
	});
});
