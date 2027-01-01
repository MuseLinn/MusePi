#!/usr/bin/env bun
/**
 * Parallel runner for the repository's static checks (`bun run check:tools`).
 *
 * Replaces the 38-command serial `&&` chain in `package.json` with a bounded
 * parallel worker pool so CI and local checks finish faster while preserving
 * every guard and printing full output for any failing check.
 */
import * as os from "node:os";

interface ToolCheck {
	readonly name: string;
	readonly cmd: readonly string[];
}

export const TOOL_CHECKS: readonly ToolCheck[] = [
	// Longest check first (LPT) so worker pool tail latency stays bounded by knip.
	{ name: "check-dead-code", cmd: ["bun", "scripts/check-dead-code.ts"] },
	{ name: "bun-fmt", cmd: ["bun", "fmt", "--no-script", "--check", "--no-error-on-unmatched-pattern"] },
	{ name: "bun-lint", cmd: ["bun", "lint", "--no-script", "--quiet"] },
	{ name: "check-docs", cmd: ["bun", "scripts/check-docs.ts"] },
	{ name: "verify-md-links", cmd: ["bun", "scripts/verify-md-links.ts"] },
	{ name: "verify-doc-refs", cmd: ["bun", "scripts/verify-doc-refs.ts"] },
	{ name: "check-doc-hygiene", cmd: ["bun", "scripts/check-doc-hygiene.ts"] },
	{ name: "check-doc-budgets", cmd: ["bun", "scripts/check-doc-budgets.ts"] },
	{ name: "check-translation-language", cmd: ["bun", "scripts/check-translation-language.ts"] },
	{ name: "verify-translation-pairing", cmd: ["bun", "scripts/verify-translation-pairing.ts", "--strict"] },
	{ name: "verify-package-readmes", cmd: ["bun", "scripts/verify-package-readmes.ts"] },
	{ name: "check-json-validity", cmd: ["bun", "scripts/check-json-validity.ts"] },
	{ name: "check-catalog-refs", cmd: ["bun", "scripts/check-catalog-refs.ts"] },
	{ name: "verify-generated", cmd: ["bun", "scripts/verify-generated.ts"] },
	{ name: "check-no-module-mocking", cmd: ["bun", "scripts/check-no-module-mocking.ts"] },
	{ name: "check-session-fs-boundary", cmd: ["bun", "scripts/check-session-fs-boundary.ts"] },
	{ name: "check-changelog-i18n", cmd: ["bun", "scripts/check-changelog-i18n.ts"] },
	{ name: "check-changelog-voice", cmd: ["bun", "scripts/check-changelog-voice.ts"] },
	{ name: "check-changelog-categories", cmd: ["bun", "scripts/check-changelog-categories.ts"] },
	{ name: "check-changelog-fragments", cmd: ["bun", "scripts/changelog-fragments.ts", "--check"] },
	{ name: "check-comment-provenance", cmd: ["bun", "scripts/check-comment-provenance.ts"] },
	{ name: "check-tool-prompts", cmd: ["bun", "scripts/check-tool-prompts.ts"] },
	{ name: "check-css-structure", cmd: ["bun", "scripts/check-css-structure.ts"] },
	{ name: "check-glass-backdrop", cmd: ["bun", "scripts/check-glass-backdrop.ts"] },
	{ name: "check-tailwind-sources", cmd: ["bun", "scripts/check-tailwind-sources.ts"] },
	{ name: "check-segmented-single-source", cmd: ["bun", "scripts/check-segmented-single-source.ts"] },
	{ name: "check-radius-tokens", cmd: ["bun", "scripts/check-radius-tokens.ts"] },
	{ name: "check-layout-tokens", cmd: ["bun", "scripts/check-layout-tokens.ts"] },
	{ name: "check-motion-tokens", cmd: ["bun", "scripts/check-motion-tokens.ts"] },
	{ name: "check-disabled-hover", cmd: ["bun", "scripts/check-disabled-hover.ts"] },
	{ name: "check-overflow-axis", cmd: ["bun", "scripts/check-overflow-axis.ts"] },
	{ name: "check-dom-assertions", cmd: ["bun", "scripts/check-dom-assertions.ts"] },
	{ name: "check-splitter-grip", cmd: ["bun", "scripts/check-splitter-grip.ts"] },
	{ name: "check-tool-card-carriers", cmd: ["bun", "scripts/check-tool-card-carriers.ts"] },
	{ name: "check-peer-compat", cmd: ["bun", "scripts/check-peer-compat.ts"] },
	{ name: "check-cordis-boundary", cmd: ["bun", "scripts/check-cordis-boundary.ts"] },
	{ name: "check-extension-host-modules", cmd: ["bun", "scripts/check-extension-host-modules.ts"] },
	{ name: "check-package-boundaries", cmd: ["bun", "scripts/check-package-boundaries.ts"] },
	{ name: "check-layer-boundaries", cmd: ["bun", "scripts/check-layer-boundaries.ts"] },
	{ name: "check-i18n-dup-keys", cmd: ["bun", "scripts/check-i18n-dup-keys.ts"] },
	{ name: "verify-schema-labels-i18n", cmd: ["bun", "scripts/verify-schema-labels-i18n.ts"] },
	{ name: "verify-client-ui-i18n", cmd: ["bun", "scripts/verify-client-ui-i18n.ts"] },
	{ name: "check-rpc-method-names", cmd: ["bun", "scripts/check-rpc-method-names.ts"] },
	{ name: "check-version-coherence", cmd: ["bun", "scripts/check-version-coherence.ts"] },
	{ name: "check-web-release-version", cmd: ["bun", "scripts/check-web-release-version.ts"] },
];

interface CheckResult {
	readonly check: ToolCheck;
	readonly exitCode: number;
	readonly durationMs: number;
	readonly output: string;
}

async function runOne(check: ToolCheck): Promise<CheckResult> {
	const start = performance.now();
	const argv =
		check.cmd[0] === "bun" && !check.cmd.includes("--no-orphans")
			? ["bun", "--no-orphans", ...check.cmd.slice(1)]
			: [...check.cmd];
	const proc = Bun.spawn(argv, {
		stdout: "pipe",
		stderr: "pipe",
		env: process.env,
	});
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	const durationMs = Math.round(performance.now() - start);
	const output = [stdout.trimEnd(), stderr.trimEnd()].filter(Boolean).join("\n");
	return { check, exitCode, durationMs, output };
}

async function main(): Promise<void> {
	const serial = process.argv.includes("--serial");
	const envJobs = Number.parseInt(process.env.CHECK_TOOLS_JOBS ?? "", 10);
	const defaultJobs = Math.max(1, Math.min(os.availableParallelism(), 6));
	const concurrency = serial ? 1 : Number.isFinite(envJobs) && envJobs > 0 ? envJobs : defaultJobs;

	const startAll = performance.now();
	const results = new Array<CheckResult>(TOOL_CHECKS.length);
	let nextIndex = 0;

	async function worker(): Promise<void> {
		while (true) {
			const idx = nextIndex++;
			if (idx >= TOOL_CHECKS.length) return;
			results[idx] = await runOne(TOOL_CHECKS[idx]!);
		}
	}

	await Promise.all(Array.from({ length: Math.min(concurrency, TOOL_CHECKS.length) }, () => worker()));
	const totalMs = Math.round(performance.now() - startAll);
	const failed = results.filter(r => r.exitCode !== 0);

	if (failed.length > 0) {
		for (const r of failed) {
			console.error(`\n[FAIL] ${r.check.name} (exit ${r.exitCode}, ${r.durationMs}ms)`);
			if (r.output) console.error(r.output);
		}
		console.error(
			`\ncheck:tools: ${TOOL_CHECKS.length - failed.length}/${TOOL_CHECKS.length} passed, ${failed.length} failed (${totalMs}ms, concurrency=${concurrency})`,
		);
		process.exit(1);
	}

	const slowest = [...results]
		.sort((a, b) => b.durationMs - a.durationMs)
		.slice(0, 5)
		.map(r => `${r.check.name}:${r.durationMs}ms`)
		.join(", ");
	console.log(
		`check:tools: ${results.length}/${TOOL_CHECKS.length} passed (${totalMs}ms, concurrency=${concurrency}; slowest: ${slowest})`,
	);
}

if (import.meta.main) {
	await main();
}
