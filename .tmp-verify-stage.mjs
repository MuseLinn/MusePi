// Stage modified files into theme buckets by path pattern; print bucket sizes.
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const out = execSync("git status --porcelain", { encoding: "utf8" });
const files = out
	.split("\n")
	.filter(Boolean)
	.map((l) => l.slice(3).trim())
	.filter((f) => !f.startsWith(".tmp-verify") && !f.startsWith(".tmp-"));

const isTest = (f) => /\.test\.tsx?$/.test(f);
const isCss = (f) => f.endsWith(".css");
const isI18n = (f) =>
	/locale\/src\/client\/(en-US|zh-CN)\/settings\.ts$/.test(f) ||
	/coding-agent\/src\/i18n\/zh-CN\/settings\.ts$/.test(f) ||
	f === "scripts/verify-schema-labels-i18n-baseline.json" ||
	f === "scripts/check-tool-prompts.ts" ||
	f === "packages/coding-agent/src/export/html/tool-views.generated.js";
const isTools = (f) => f === "packages/client-core/src/tool-render/card-tools.ts";
const isCssTheme = (f) =>
	isCss(f) ||
	f === "packages/client-core/src/styles/tokens.css" ||
	f === "packages/client-core/test/settings-tile-contract.test.ts" ||
	f === "scripts/check-radius-tokens.ts";

const buckets = { lint: [], dom: [], css: [], i18n: [], tools: [] };
for (const f of files) {
	if (isI18n(f)) buckets.i18n.push(f);
	else if (isTools(f)) buckets.tools.push(f);
	else if (isCssTheme(f)) buckets.css.push(f);
	else if (isTest(f) || f === "scripts/dom-assertions-baseline.json") buckets.dom.push(f);
	else buckets.lint.push(f);
}

for (const [name, list] of Object.entries(buckets)) {
	writeFileSync(`.tmp-verify-bucket-${name}.txt`, list.join("\n") + "\n");
	console.log(name, list.length);
}
console.log("total", files.length);
