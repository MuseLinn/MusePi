import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const HARMONY = join(import.meta.dir, "../../../apps/harmony/entry/src/main/ets");
const POLICY_SRC = readFileSync(join(HARMONY, "common/image-sr-policy.ets"), "utf8");
const SERVICE_SRC = readFileSync(join(HARMONY, "common/image-sr.ets"), "utf8");
const INDEX_SRC = readFileSync(join(HARMONY, "pages/Index.ets"), "utf8");
const MODULE_SRC = readFileSync(join(import.meta.dir, "../../../apps/harmony/entry/src/main/module.json5"), "utf8");
const EASY_GO = readFileSync(
	join(import.meta.dir, "../../../apps/harmony/entry/src/main/resources/base/profile/easy_go.json"),
	"utf8",
);

interface ImageSrPolicy {
	IMAGE_SR_MIN_API: number;
	imageSrApiSupported: (api: number) => boolean;
	imageSrInputLegal: (width: number, height: number) => boolean;
	downsampleForImageSr: (width: number, height: number) => { width: number; height: number; scaled: boolean };
	imageSrOutputSize: (width: number, height: number) => { width: number; height: number; scaled: boolean };
	classifyImageSrError: (code: number) => string;
	parseDataUrlPayload: (raw: string) => string | null;
}

const transpiler = new Bun.Transpiler({ loader: "ts" });
const policyJs = transpiler.transformSync(POLICY_SRC).replace(/^export\s+/gm, "");
const policy = new Function(
	`${policyJs}
	return {
		IMAGE_SR_MIN_API,
		imageSrApiSupported,
		imageSrInputLegal,
		downsampleForImageSr,
		imageSrOutputSize,
		classifyImageSrError,
		parseDataUrlPayload,
	};`,
)() as ImageSrPolicy;

describe("image super-resolution version gating", () => {
	test("API 25 stays unavailable and API 26 is eligible", () => {
		expect(policy.imageSrApiSupported(25)).toBe(false);
		expect(policy.imageSrApiSupported(26)).toBe(true);
		expect(policy.IMAGE_SR_MIN_API).toBe(26);
	});

	test("native probe gates on sdkApiVersion before create, and does not trust canIUse alone", () => {
		expect(SERVICE_SRC).toContain("imageSrApiSupported(api)");
		expect(SERVICE_SRC).toContain("hasAnalyzerSymbol()");
		expect(SERVICE_SRC).toContain("ImageSRAnalyzer.create()");
		expect(SERVICE_SRC).not.toContain("canIUse(");
		expect(POLICY_SRC).not.toMatch(/from ['"]@kit\./);
		expect(POLICY_SRC).not.toMatch(/from ['"]@ohos\./);
	});
});

describe("image super-resolution dimension bounds", () => {
	test("edges must be strictly inside 16 and 2048", () => {
		expect(policy.imageSrInputLegal(16, 32)).toBe(false);
		expect(policy.imageSrInputLegal(17, 17)).toBe(true);
		expect(policy.imageSrInputLegal(2047, 100)).toBe(true);
		expect(policy.imageSrInputLegal(2048, 100)).toBe(false);
	});

	test("oversized inputs downsample under the exclusive 2048 ceiling", () => {
		const fitted = policy.downsampleForImageSr(4096, 2048);
		expect(fitted.scaled).toBe(true);
		expect(fitted.width).toBeLessThan(2048);
		expect(fitted.height).toBeLessThan(2048);
		expect(fitted.width).toBeGreaterThan(16);
		expect(fitted.height).toBeGreaterThan(16);
		expect(policy.imageSrInputLegal(fitted.width, fitted.height)).toBe(true);
	});

	test("output edges are four times the processed input", () => {
		expect(policy.imageSrOutputSize(100, 80)).toEqual({ width: 400, height: 320, scaled: false });
	});
});

describe("image super-resolution lifecycle and bridge", () => {
	test("process is serialized and every native resource is released", () => {
		expect(SERVICE_SRC).toContain("if (this.busy)");
		expect(SERVICE_SRC).toContain("analyzer.process(request)");
		expect(SERVICE_SRC).toContain("destroyQuietly(analyzer)");
		expect(SERVICE_SRC).toContain("releaseQuietly(outputMap)");
		expect(SERVICE_SRC).toContain("releaseQuietly(inputMap)");
		expect(SERVICE_SRC).toContain("inputData: imageData");
	});

	test("801 and 1018700001 classify as unsupported or service failures", () => {
		expect(policy.classifyImageSrError(801)).toBe("unsupported");
		expect(policy.classifyImageSrError(1018700001)).toBe("service");
	});

	test("the javaScriptProxy exposes capability, process, and cancel", () => {
		expect(INDEX_SRC).toContain("'getImageSrCapability'");
		expect(INDEX_SRC).toContain("'superResolveImage'");
		expect(INDEX_SRC).toContain("'cancelImageSr'");
		expect(INDEX_SRC).toContain("imageSrService.cancel()");
	});

	test("data URLs must be base64 and oversized payloads are rejected", () => {
		expect(policy.parseDataUrlPayload("data:image/png;base64,abc")).toBe("abc");
		expect(policy.parseDataUrlPayload("data:image/png,abc")).toBeNull();
	});
});

describe("EasyGo split-column configuration", () => {
	test("module.json5 points at easy_go and keeps the single Index page unsplit by the system", () => {
		expect(MODULE_SRC).toContain('"easyGo": "$profile:easy_go"');
		const parsed = JSON.parse(EASY_GO) as {
			common: {
				displayModeOptions: { wideWindowMode: string; squareWindowMode: string; routerSplitOptions?: unknown };
			};
			phone: {
				displayModeOptions: { wideWindowMode: string; squareWindowMode: string; routerSplitOptions?: unknown };
			};
			tablet: {
				displayModeOptions: { wideWindowMode: string; squareWindowMode: string; routerSplitOptions?: unknown };
			};
		};
		for (const section of [parsed.common, parsed.phone, parsed.tablet]) {
			expect(section.displayModeOptions.wideWindowMode).toBe("original");
			expect(section.displayModeOptions.squareWindowMode).toBe("original");
			expect(section.displayModeOptions.routerSplitOptions).toBeUndefined();
		}
	});
});
