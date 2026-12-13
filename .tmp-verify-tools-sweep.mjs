// Run each check:tools script individually; report pass/fail per script.
import { spawnSync } from "node:child_process";

const scripts = [
	"check-doc-budgets.ts",
	"check-translation-language.ts",
	"verify-package-readmes.ts",
	"check-json-validity.ts",
	"check-catalog-refs.ts",
	"verify-generated.ts",
	"check-no-module-mocking.ts",
	"check-dead-code.ts",
	"check-comment-provenance.ts",
	"check-tool-prompts.ts",
	"check-css-structure.ts",
	"check-glass-backdrop.ts",
	"check-tailwind-sources.ts",
	"check-segmented-single-source.ts",
	"check-radius-tokens.ts",
	"check-layout-tokens.ts",
	"check-disabled-hover.ts",
	"check-overflow-axis.ts",
	"check-dom-assertions.ts",
	"check-splitter-grip.ts",
	"check-peer-compat.ts",
	"check-cordis-boundary.ts",
	"check-package-boundaries.ts",
	"check-i18n-dup-keys.ts",
	"verify-schema-labels-i18n.ts",
	"verify-client-ui-i18n.ts",
	"check-rpc-method-names.ts",
	"check-version-coherence.ts",
	"check-web-release-version.ts",
];

for (const s of scripts) {
	const r = spawnSync("bun", ["scripts/" + s], { encoding: "utf8", timeout: 240_000 });
	const out = ((r.stdout ?? "") + (r.stderr ?? "")).trim().split("\n").filter(Boolean);
	const tail = out.slice(-2).join(" | ").slice(0, 220);
	console.log(`${r.status === 0 ? "PASS" : "FAIL"} ${s} :: ${tail}`);
}
