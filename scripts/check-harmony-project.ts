#!/usr/bin/env bun
/**
 * HarmonyOS NEXT project & bridge security gate.
 *
 * Enforces:
 *   1. Valid JSON5 manifests (`AppScope/app.json5`, `entry/src/main/module.json5`)
 *      with required identity and ability fields.
 *   2. Portable `bridge-policy.ets` stays strictly free of `@kit.*` / `@ohos.*`
 *      imports so contract tests can execute it directly in Bun.
 *   3. Zero wildcard `postMessage(..., '*')` / `postMessage(..., "*")` across
 *      all HarmonyOS ArkTS sources.
 *   4. Exact-origin `WebMessagePort` controller & `Index.ets` lifecycle wiring
 *      (`onPageBegin` detach, `onPageEnd` attach, `aboutToDisappear` detach).
 *   5. 1:1 lockstep parity between `interface MuseBridgeObject` and `methodList`
 *      in `Index.ets` so no bridge method silently drifts.
 */
import * as fs from "node:fs";
import * as path from "node:path";

export interface HarmonyCheckViolation {
	section: string;
	file?: string;
	message: string;
}

export interface HarmonyCheckResult {
	checkedFiles: number;
	violations: HarmonyCheckViolation[];
}

/**
 * Minimal strict JSON5 parser for HarmonyOS manifests (`app.json5`, `module.json5`).
 * Supports `//` and block comments, trailing commas, unquoted keys, and single/double strings.
 */
export function parseJson5(source: string, label: string): unknown {
	let index = 0;
	const length = source.length;

	function skipWsAndComments(): void {
		while (index < length) {
			const ch = source[index];
			if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "\ufeff") {
				index += 1;
			} else if (ch === "/" && source[index + 1] === "/") {
				index += 2;
				while (index < length && source[index] !== "\n") index += 1;
			} else if (ch === "/" && source[index + 1] === "*") {
				index += 2;
				const close = source.indexOf("*/", index);
				if (close < 0) throw new Error(`${label}: unterminated block comment`);
				index = close + 2;
			} else {
				break;
			}
		}
	}

	function parseString(quote: string): string {
		index += 1;
		let out = "";
		while (index < length) {
			const ch = source[index];
			if (ch === quote) {
				index += 1;
				return out;
			}
			if (ch === "\\") {
				index += 1;
				const esc = source[index];
				index += 1;
				if (esc === "n") out += "\n";
				else if (esc === "r") out += "\r";
				else if (esc === "t") out += "\t";
				else if (esc === "b") out += "\b";
				else if (esc === "f") out += "\f";
				else if (esc === "u") {
					const hex = source.slice(index, index + 4);
					if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new Error(`${label}: invalid unicode escape`);
					out += String.fromCharCode(Number.parseInt(hex, 16));
					index += 4;
				} else {
					out += esc ?? "";
				}
			} else {
				out += ch;
				index += 1;
			}
		}
		throw new Error(`${label}: unterminated string literal`);
	}

	function parseIdentifier(): string {
		const start = index;
		while (index < length && /[A-Za-z0-9_$]/.test(source[index] ?? "")) index += 1;
		if (index === start) throw new Error(`${label}: expected key at offset ${index}`);
		return source.slice(start, index);
	}

	function parseNumberOrLiteral(): unknown {
		const start = index;
		while (index < length && !/[\s,}\]:]/.test(source[index] ?? "")) index += 1;
		const token = source.slice(start, index);
		if (token === "true") return true;
		if (token === "false") return false;
		if (token === "null") return null;
		if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(token)) return Number(token);
		throw new Error(`${label}: unexpected token '${token}' at offset ${start}`);
	}

	function parseArray(): unknown[] {
		index += 1;
		const arr: unknown[] = [];
		skipWsAndComments();
		while (index < length && source[index] !== "]") {
			arr.push(parseValue());
			skipWsAndComments();
			if (source[index] === ",") {
				index += 1;
				skipWsAndComments();
			} else if (source[index] !== "]") {
				throw new Error(`${label}: expected ',' or ']' at offset ${index}`);
			}
		}
		if (source[index] !== "]") throw new Error(`${label}: unterminated array`);
		index += 1;
		return arr;
	}

	function parseObject(): Record<string, unknown> {
		index += 1;
		const obj: Record<string, unknown> = {};
		skipWsAndComments();
		while (index < length && source[index] !== "}") {
			const ch = source[index];
			const key = ch === '"' || ch === "'" ? parseString(ch) : parseIdentifier();
			skipWsAndComments();
			if (source[index] !== ":") throw new Error(`${label}: expected ':' after key '${key}' at offset ${index}`);
			index += 1;
			skipWsAndComments();
			obj[key] = parseValue();
			skipWsAndComments();
			if (source[index] === ",") {
				index += 1;
				skipWsAndComments();
			} else if (source[index] !== "}") {
				throw new Error(`${label}: expected ',' or '}' at offset ${index}`);
			}
		}
		if (source[index] !== "}") throw new Error(`${label}: unterminated object`);
		index += 1;
		return obj;
	}

	function parseValue(): unknown {
		skipWsAndComments();
		const ch = source[index];
		if (ch === "{") return parseObject();
		if (ch === "[") return parseArray();
		if (ch === '"' || ch === "'") return parseString(ch);
		return parseNumberOrLiteral();
	}

	const value = parseValue();
	skipWsAndComments();
	if (index !== length) throw new Error(`${label}: trailing characters at offset ${index}`);
	return value;
}

function collectEtsFiles(dir: string): string[] {
	const out: string[] = [];
	if (!fs.existsSync(dir)) return out;
	const stack = [dir];
	while (stack.length > 0) {
		const current = stack.pop()!;
		for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
			if (entry.name === "build" || entry.name === "node_modules" || entry.name === ".hvigor") continue;
			const full = path.join(current, entry.name);
			if (entry.isDirectory()) {
				stack.push(full);
			} else if (entry.isFile() && entry.name.endsWith(".ets")) {
				out.push(full);
			}
		}
	}
	return out.sort();
}

/** Extract method names declared in `interface MuseBridgeObject { ... }`. */
export function extractInterfaceMethods(source: string): string[] {
	const start = source.indexOf("interface MuseBridgeObject");
	if (start < 0) return [];
	const braceStart = source.indexOf("{", start);
	if (braceStart < 0) return [];
	let depth = 0;
	let braceEnd = -1;
	for (let i = braceStart; i < source.length; i++) {
		if (source[i] === "{") depth += 1;
		else if (source[i] === "}") {
			depth -= 1;
			if (depth === 0) {
				braceEnd = i;
				break;
			}
		}
	}
	if (braceEnd < 0) return [];
	const body = source.slice(braceStart + 1, braceEnd);
	// Strip block and line comments before scanning method names.
	const stripped = body.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
	const methods: string[] = [];
	for (const match of stripped.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*:\s*\(/g)) {
		if (match[1]) methods.push(match[1]);
	}
	return methods;
}

/** Extract string literals inside `methodList: [ ... ]` in `.javaScriptProxy(...)`. */
export function extractProxyMethodList(source: string): string[] {
	const proxyStart = source.indexOf(".javaScriptProxy(");
	if (proxyStart < 0) return [];
	const listStart = source.indexOf("methodList:", proxyStart);
	if (listStart < 0) return [];
	const bracketStart = source.indexOf("[", listStart);
	const bracketEnd = source.indexOf("]", bracketStart);
	if (bracketStart < 0 || bracketEnd < 0) return [];
	const slice = source.slice(bracketStart + 1, bracketEnd);
	const stripped = slice.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
	const methods: string[] = [];
	for (const match of stripped.matchAll(/['"]([A-Za-z_][A-Za-z0-9_]*)['"]/g)) {
		if (match[1]) methods.push(match[1]);
	}
	return methods;
}

const WILDCARD_POST_MESSAGE_RE = /\bpostMessage\s*\([^)]*,\s*['"]\*['"]\s*\)/;
const HARMONY_KIT_IMPORT_RE = /^\s*import\s+[^\n]*['"]@(?:kit|ohos)\./m;
const EASY_GO_SECTIONS = ["common", "phone", "tablet", "2in1"] as const;
const EASY_GO_MODES = new Set(["original", "routerSplit", "navigationSplit"]);

function validateEasyGoProfile(
	easyGoPath: string,
	fail: (section: string, message: string, file?: string) => void,
): void {
	if (!fs.existsSync(easyGoPath)) {
		fail("manifest", "Missing entry EasyGo profile easy_go.json", easyGoPath);
		return;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(fs.readFileSync(easyGoPath, "utf8"));
	} catch (err) {
		fail("manifest", `Invalid easy_go.json: ${err instanceof Error ? err.message : String(err)}`, easyGoPath);
		return;
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		fail("manifest", "easy_go.json root must be a JSON object", easyGoPath);
		return;
	}
	const doc = parsed as Record<string, unknown>;
	for (const section of EASY_GO_SECTIONS) {
		const rawSection = doc[section];
		if (rawSection === undefined) continue;
		if (!rawSection || typeof rawSection !== "object" || Array.isArray(rawSection)) {
			fail("manifest", `easy_go.json section '${section}' must be an object`, easyGoPath);
			continue;
		}
		const displayModeOptions = (rawSection as Record<string, unknown>).displayModeOptions;
		if (displayModeOptions === undefined) continue;
		if (!displayModeOptions || typeof displayModeOptions !== "object" || Array.isArray(displayModeOptions)) {
			fail("manifest", `easy_go.json ${section}.displayModeOptions must be an object`, easyGoPath);
			continue;
		}
		const opts = displayModeOptions as Record<string, unknown>;
		const wide = opts.wideWindowMode;
		const square = opts.squareWindowMode;
		if (wide !== undefined && (typeof wide !== "string" || !EASY_GO_MODES.has(wide))) {
			fail(
				"manifest",
				`easy_go.json ${section}.displayModeOptions.wideWindowMode invalid: ${String(wide)}`,
				easyGoPath,
			);
		}
		if (square !== undefined && (typeof square !== "string" || !EASY_GO_MODES.has(square))) {
			fail(
				"manifest",
				`easy_go.json ${section}.displayModeOptions.squareWindowMode invalid: ${String(square)}`,
				easyGoPath,
			);
		}
		const usesRouterSplit = wide === "routerSplit" || square === "routerSplit";
		const usesNavSplit = wide === "navigationSplit" || square === "navigationSplit";
		const hasRouterOpts = opts.routerSplitOptions !== undefined;
		const hasNavOpts = opts.navigationSplitOptions !== undefined;
		if (!usesRouterSplit && hasRouterOpts) {
			fail(
				"manifest",
				`easy_go.json ${section}.displayModeOptions forbids routerSplitOptions when mode is not 'routerSplit'`,
				easyGoPath,
			);
		}
		if (usesRouterSplit && !hasRouterOpts) {
			fail(
				"manifest",
				`easy_go.json ${section}.displayModeOptions requires routerSplitOptions for 'routerSplit' mode`,
				easyGoPath,
			);
		}
		if (!usesNavSplit && hasNavOpts) {
			fail(
				"manifest",
				`easy_go.json ${section}.displayModeOptions forbids navigationSplitOptions when mode is not 'navigationSplit'`,
				easyGoPath,
			);
		}
		if (usesNavSplit && !hasNavOpts) {
			fail(
				"manifest",
				`easy_go.json ${section}.displayModeOptions requires navigationSplitOptions for 'navigationSplit' mode`,
				easyGoPath,
			);
		}
		for (const splitKey of ["routerSplitOptions", "navigationSplitOptions"] as const) {
			const splitObj = opts[splitKey];
			if (splitObj && typeof splitObj === "object" && !Array.isArray(splitObj)) {
				const pages = (splitObj as Record<string, unknown>).fullScreenPages;
				if (Array.isArray(pages) && pages.length === 0) {
					fail(
						"manifest",
						`easy_go.json ${section}.displayModeOptions.${splitKey}.fullScreenPages must not be empty`,
						easyGoPath,
					);
				}
			}
		}
	}
}

export function checkHarmonyProject(repoRoot: string): HarmonyCheckResult {
	const harmonyRoot = path.join(repoRoot, "apps", "harmony");
	const violations: HarmonyCheckViolation[] = [];
	const rel = (p: string) => path.relative(repoRoot, p).replaceAll("\\", "/");
	const fail = (section: string, message: string, file?: string) => {
		violations.push({ section, message, ...(file ? { file: rel(file) } : {}) });
	};

	// 1. Validate app.json5
	const appJsonPath = path.join(harmonyRoot, "AppScope", "app.json5");
	if (!fs.existsSync(appJsonPath)) {
		fail("manifest", "Missing AppScope/app.json5", appJsonPath);
	} else {
		try {
			const appDoc = parseJson5(fs.readFileSync(appJsonPath, "utf8"), "app.json5") as {
				app?: Record<string, unknown>;
			};
			const app = appDoc?.app;
			if (!app || typeof app.bundleName !== "string" || app.bundleName.trim().length === 0) {
				fail("manifest", "app.json5 missing non-empty app.bundleName", appJsonPath);
			}
			if (typeof app?.versionCode !== "number" || app.versionCode <= 0) {
				fail("manifest", "app.json5 missing positive numeric app.versionCode", appJsonPath);
			}
			if (typeof app?.versionName !== "string" || app.versionName.trim().length === 0) {
				fail("manifest", "app.json5 missing non-empty app.versionName", appJsonPath);
			}
		} catch (err) {
			fail("manifest", `Invalid app.json5: ${err instanceof Error ? err.message : String(err)}`, appJsonPath);
		}
	}

	// 2. Validate module.json5
	const moduleJsonPath = path.join(harmonyRoot, "entry", "src", "main", "module.json5");
	if (!fs.existsSync(moduleJsonPath)) {
		fail("manifest", "Missing entry/src/main/module.json5", moduleJsonPath);
	} else {
		try {
			const modDoc = parseJson5(fs.readFileSync(moduleJsonPath, "utf8"), "module.json5") as {
				module?: Record<string, unknown>;
			};
			const mod = modDoc?.module;
			if (!mod || typeof mod.name !== "string" || typeof mod.mainElement !== "string") {
				fail("manifest", "module.json5 missing module.name or module.mainElement", moduleJsonPath);
			}
			if (!Array.isArray(mod?.abilities) || mod.abilities.length === 0) {
				fail("manifest", "module.json5 missing module.abilities", moduleJsonPath);
			}
			const profileDir = path.join(harmonyRoot, "entry", "src", "main", "resources", "base", "profile");
			const insightPath = path.join(profileDir, "insight_intent.json");
			if (fs.existsSync(insightPath) && fs.existsSync(moduleJsonPath)) {
				const moduleSrc = fs.readFileSync(moduleJsonPath, "utf8");
				if (!moduleSrc.includes("ohos.insight_intent") && !moduleSrc.includes("ohos.insight.intent")) {
					fail(
						"manifest",
						"insight_intent.json is present but EntryAbility metadata does not register the intent profile",
						moduleJsonPath,
					);
				}
				if (!moduleSrc.includes("ohos.want.action.sendData")) {
					fail("manifest", "module.json5 missing ohos.want.action.sendData share skill", moduleJsonPath);
				}
			}
			if (mod?.easyGo !== "$profile:easy_go") {
				fail("manifest", "module.json5 must declare easyGo: $profile:easy_go", moduleJsonPath);
			}
			const easyGoPath = path.join(profileDir, "easy_go.json");
			validateEasyGoProfile(easyGoPath, fail);
		} catch (err) {
			fail("manifest", `Invalid module.json5: ${err instanceof Error ? err.message : String(err)}`, moduleJsonPath);
		}
	}

	// 3. Scan all ArkTS sources for wildcard postMessage
	const etsRoot = path.join(harmonyRoot, "entry", "src", "main", "ets");
	const etsFiles = collectEtsFiles(etsRoot);
	for (const file of etsFiles) {
		const content = fs.readFileSync(file, "utf8");
		if (WILDCARD_POST_MESSAGE_RE.test(content)) {
			fail("security", "Forbidden wildcard postMessage(..., '*') detected; use exact origin", file);
		}
	}

	const srPolicyPath = path.join(etsRoot, "common", "image-sr-policy.ets");
	if (!fs.existsSync(srPolicyPath)) {
		fail("bridge", "Missing portable common/image-sr-policy.ets", srPolicyPath);
	} else {
		const srPolicySrc = fs.readFileSync(srPolicyPath, "utf8");
		if (HARMONY_KIT_IMPORT_RE.test(srPolicySrc)) {
			fail("bridge", "image-sr-policy.ets must stay portable (zero @kit.* or @ohos.* imports)", srPolicyPath);
		}
	}

	// 4. Verify portable bridge-policy.ets has zero @kit.* / @ohos.* imports
	const policyPath = path.join(etsRoot, "common", "bridge-policy.ets");
	if (!fs.existsSync(policyPath)) {
		fail("bridge", "Missing portable common/bridge-policy.ets", policyPath);
	} else {
		const policySrc = fs.readFileSync(policyPath, "utf8");
		if (HARMONY_KIT_IMPORT_RE.test(policySrc)) {
			fail("bridge", "bridge-policy.ets must stay portable (zero @kit.* or @ohos.* imports)", policyPath);
		}
		for (const token of [
			"MAX_BRIDGE_MESSAGE_BYTES",
			"MAX_PENDING_REQUESTS",
			"normalizeExactOrigin",
			"parseBridgeRequest",
			"buildPagePortAdapterScript",
		]) {
			if (!policySrc.includes(token)) {
				fail("bridge", `bridge-policy.ets missing required export/symbol: ${token}`, policyPath);
			}
		}
	}

	// 5. Verify WebBridgeController.ets uses exact-origin WebMessagePort
	const controllerPath = path.join(etsRoot, "common", "web-bridge-controller.ets");
	if (!fs.existsSync(controllerPath)) {
		fail("bridge", "Missing common/web-bridge-controller.ets", controllerPath);
	} else {
		const ctrlSrc = fs.readFileSync(controllerPath, "utf8");
		for (const required of ["createWebMessagePorts", "normalizeExactOrigin", "parseBridgeRequest", "postMessage("]) {
			if (!ctrlSrc.includes(required)) {
				fail("bridge", `web-bridge-controller.ets missing required primitive: ${required}`, controllerPath);
			}
		}
	}

	// 6. Verify Index.ets WebMessagePort lifecycle wiring + MuseBridgeObject/methodList parity
	const indexPath = path.join(etsRoot, "pages", "Index.ets");
	if (!fs.existsSync(indexPath)) {
		fail("bridge", "Missing pages/Index.ets", indexPath);
	} else {
		const indexSrc = fs.readFileSync(indexPath, "utf8");
		if (!indexSrc.includes("this.webBridge?.detach()")) {
			fail("bridge", "Index.ets must detach WebBridgeController on navigation/teardown", indexPath);
		}
		if (!indexSrc.includes("this.webBridge.attach(this.origin)")) {
			fail("bridge", "Index.ets must attach WebBridgeController to exact this.origin on onPageEnd", indexPath);
		}
		const ifaceMethods = extractInterfaceMethods(indexSrc);
		const proxyMethods = extractProxyMethodList(indexSrc);
		if (ifaceMethods.length > 0 && proxyMethods.length > 0) {
			const ifaceSet = new Set(ifaceMethods);
			const proxySet = new Set(proxyMethods);
			const missingFromProxy = ifaceMethods.filter(m => !proxySet.has(m));
			const extraInProxy = proxyMethods.filter(m => !ifaceSet.has(m));
			if (missingFromProxy.length > 0) {
				fail(
					"parity",
					`MuseBridgeObject methods missing from methodList: ${missingFromProxy.join(", ")}`,
					indexPath,
				);
			}
			if (extraInProxy.length > 0) {
				fail("parity", `methodList entries missing from MuseBridgeObject: ${extraInProxy.join(", ")}`, indexPath);
			}
		}
	}

	return { checkedFiles: etsFiles.length + 2, violations };
}

if (import.meta.main) {
	const repoRoot = path.resolve(import.meta.dir, "..");
	const result = checkHarmonyProject(repoRoot);
	if (result.violations.length === 0) {
		console.log(`check-harmony-project: OK (${result.checkedFiles} HarmonyOS files verified, 0 violations)`);
		process.exit(0);
	}
	console.error(`check-harmony-project: ${result.violations.length} violation(s):`);
	for (const v of result.violations) {
		console.error(`  [${v.section}]${v.file ? ` ${v.file}:` : ""} ${v.message}`);
	}
	process.exit(1);
}
