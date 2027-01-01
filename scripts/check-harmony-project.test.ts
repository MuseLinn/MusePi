import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
	checkHarmonyProject,
	extractInterfaceMethods,
	extractProxyMethodList,
	parseJson5,
} from "./check-harmony-project";

function makeTempHarmonyRepo(): string {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "harmony-gate-"));
	fs.mkdirSync(path.join(root, "apps/harmony/AppScope"), { recursive: true });
	fs.mkdirSync(path.join(root, "apps/harmony/entry/src/main/ets/common"), { recursive: true });
	fs.mkdirSync(path.join(root, "apps/harmony/entry/src/main/ets/pages"), { recursive: true });
	fs.mkdirSync(path.join(root, "apps/harmony/entry/src/main/resources/base/profile"), { recursive: true });

	fs.writeFileSync(
		path.join(root, "apps/harmony/AppScope/app.json5"),
		`{
			// app manifest
			"app": { "bundleName": "com.musepi.test", "versionCode": 1, "versionName": "1.0.0", }
		}`,
	);
	fs.writeFileSync(
		path.join(root, "apps/harmony/entry/src/main/module.json5"),
		`{
			"module": { "name": "entry", "mainElement": "EntryAbility", "easyGo": "$profile:easy_go", "abilities": [{ "name": "EntryAbility" }] }
		}`,
	);
	fs.writeFileSync(
		path.join(root, "apps/harmony/entry/src/main/resources/base/profile/easy_go.json"),
		`{ "common": { "displayModeOptions": { "wideWindowMode": "original" } } }`,
	);
	fs.writeFileSync(
		path.join(root, "apps/harmony/entry/src/main/ets/common/image-sr-policy.ets"),
		`export const IMAGE_SR_MIN_API = 26;\n`,
	);
	fs.writeFileSync(
		path.join(root, "apps/harmony/entry/src/main/ets/common/bridge-policy.ets"),
		`export const MAX_BRIDGE_MESSAGE_BYTES = 1024;
export const MAX_PENDING_REQUESTS = 32;
export function normalizeExactOrigin(u: string): string | null { return u; }
export function parseBridgeRequest(r: string): boolean { return Boolean(r); }
export function buildPagePortAdapterScript(o: string, t: string): string { return o + t; }`,
	);
	fs.writeFileSync(
		path.join(root, "apps/harmony/entry/src/main/ets/common/web-bridge-controller.ets"),
		`export class WebBridgeController {
			attach(origin: string) {
				const o = normalizeExactOrigin(origin);
				createWebMessagePorts(false);
				parseBridgeRequest("");
				controller.postMessage("init", ports, o);
			}
		}`,
	);
	fs.writeFileSync(
		path.join(root, "apps/harmony/entry/src/main/ets/pages/Index.ets"),
		`interface MuseBridgeObject {
			getPrefs: () => string;
			setClipboard: (text: string) => Promise<boolean>;
		}
		.javaScriptProxy({
			object: this.bridgeObject(),
			name: 'harmonyNative',
			methodList: ['getPrefs', 'setClipboard'],
			controller: this.controller,
		})
		.onPageBegin(() => { this.webBridge?.detach(); })
		.onPageEnd(() => { this.webBridge.attach(this.origin); })`,
	);
	return root;
}

describe("check-harmony-project gate", () => {
	test("passes on the real MusePi repository", () => {
		const repoRoot = path.resolve(import.meta.dir, "..");
		const result = checkHarmonyProject(repoRoot);
		expect(result.violations).toEqual([]);
		expect(result.checkedFiles).toBeGreaterThan(5);
	});

	test("parseJson5 handles comments and trailing commas", () => {
		const parsed = parseJson5(`{ /* block */ a: 1, // line\n "b": ['x',], }`, "test") as Record<string, unknown>;
		expect(parsed).toEqual({ a: 1, b: ["x"] });
	});

	test("detects wildcard postMessage(..., '*') in ArkTS sources", () => {
		const root = makeTempHarmonyRepo();
		try {
			fs.writeFileSync(
				path.join(root, "apps/harmony/entry/src/main/ets/common/web-bridge-controller.ets"),
				`controller.postMessage("init", [port], '*'); createWebMessagePorts(); normalizeExactOrigin(); parseBridgeRequest();`,
			);
			const result = checkHarmonyProject(root);
			expect(result.violations.some(v => v.section === "security" && v.message.includes("wildcard"))).toBe(true);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test("rejects @kit.* imports inside portable bridge-policy.ets", () => {
		const root = makeTempHarmonyRepo();
		try {
			const policyPath = path.join(root, "apps/harmony/entry/src/main/ets/common/bridge-policy.ets");
			fs.writeFileSync(policyPath, `import { webview } from '@kit.ArkWeb';\n${fs.readFileSync(policyPath, "utf8")}`);
			const result = checkHarmonyProject(root);
			expect(result.violations.some(v => v.section === "bridge" && v.message.includes("portable"))).toBe(true);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test("catches MuseBridgeObject vs methodList parity drift", () => {
		const root = makeTempHarmonyRepo();
		try {
			const indexPath = path.join(root, "apps/harmony/entry/src/main/ets/pages/Index.ets");
			fs.writeFileSync(
				indexPath,
				fs
					.readFileSync(indexPath, "utf8")
					.replace("methodList: ['getPrefs', 'setClipboard']", "methodList: ['getPrefs']"),
			);
			const result = checkHarmonyProject(root);
			expect(result.violations.some(v => v.section === "parity" && v.message.includes("setClipboard"))).toBe(true);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test("extractInterfaceMethods and extractProxyMethodList handle comments cleanly", () => {
		const sample = `interface MuseBridgeObject {
			// comment with fake: () => void
			alpha: () => void;
			/* block with fake2: () => void */
			beta: (x: string) => Promise<boolean>;
		}
		.javaScriptProxy({
			methodList: ['alpha', /* comment */ 'beta'],
		})`;
		expect(extractInterfaceMethods(sample)).toEqual(["alpha", "beta"]);
		expect(extractProxyMethodList(sample)).toEqual(["alpha", "beta"]);
	});

	test("rejects routerSplitOptions on original mode and empty fullScreenPages in easy_go.json", () => {
		const root = makeTempHarmonyRepo();
		try {
			const easyGoPath = path.join(root, "apps/harmony/entry/src/main/resources/base/profile/easy_go.json");
			fs.writeFileSync(
				easyGoPath,
				JSON.stringify({
					tablet: {
						displayModeOptions: {
							wideWindowMode: "original",
							squareWindowMode: "original",
							routerSplitOptions: {
								fullScreenPages: [],
							},
						},
					},
				}),
			);
			const result = checkHarmonyProject(root);
			expect(result.violations.some(v => v.message.includes("forbids routerSplitOptions"))).toBe(true);
			expect(result.violations.some(v => v.message.includes("fullScreenPages must not be empty"))).toBe(true);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});
});
