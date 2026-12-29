#!/usr/bin/env bun

/**
 * Gate: motion token outputs stay fresh and HarmonyOS ArkTS code uses them
 * instead of raw spring curves or dead `duration:` fields alongside motion
 * curves.
 *
 * usage: bun scripts/check-motion-tokens.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { motionTokensCss, motionTokensEts } from "../packages/client-core/src/lib/motion-scheme-emit";

const ROOT = join(import.meta.dir, "..");
const CSS_OUTPUT = "packages/client-core/src/styles/generated/motion-tokens.css";
const ETS_OUTPUT = "apps/harmony/entry/src/main/ets/common/motion-tokens.ets";

const read = (rel: string): string => readFileSync(join(ROOT, rel), "utf8");

function firstDiff(expected: string, actual: string): string {
	const expectedLines = expected.split("\n");
	const actualLines = actual.split("\n");
	const at = expectedLines.findIndex((line, i) => line !== actualLines[i]);
	return `line ${at + 1}\n  expected: ${expectedLines[at] ?? "(end)"}\n  actual:   ${actualLines[at] ?? "(end)"}`;
}

const failures: string[] = [];

// 1. Freshness of generated CSS & ArkTS files.
for (const [rel, expected] of [
	[CSS_OUTPUT, motionTokensCss()],
	[ETS_OUTPUT, motionTokensEts()],
] as const) {
	let actual = "";
	try {
		actual = read(rel);
	} catch {
		failures.push(`${rel} is missing; run: bun run gen:motion-tokens`);
		continue;
	}
	if (actual !== expected) {
		failures.push(
			`${rel} is stale: first difference at ${firstDiff(expected, actual)}\n  run: bun run gen:motion-tokens`,
		);
	}
}

// 2. Enumerate tracked HarmonyOS ArkTS files via git ls-files (ignore-aware, fast).
const listProc = Bun.spawnSync(["git", "ls-files", "apps/harmony/**/*.ets"], {
	cwd: ROOT,
	stdout: "pipe",
	stderr: "pipe",
});
if (listProc.exitCode !== 0) {
	failures.push(`git ls-files failed: ${listProc.stderr.toString().trim()}`);
} else {
	const files = listProc.stdout
		.toString()
		.split(/\r?\n/)
		.map(line => line.trim())
		.filter(line => line.length > 0 && line !== ETS_OUTPUT);

	const RAW_SPRING_RE = /\b(?:springMotion|responsiveSpringMotion|interpolatingSpring)\s*\(/g;
	const DEAD_DURATION_A_RE = /\{[^{}]*\bduration\s*:[^{}]*\bcurve\s*:\s*motion[^{}]*\}/g;
	const DEAD_DURATION_B_RE = /\{[^{}]*\bcurve\s*:\s*motion[^{}]*\bduration\s*:[^{}]*\}/g;

	for (const rel of files) {
		const content = read(rel);
		for (const match of content.matchAll(RAW_SPRING_RE)) {
			const line = content.slice(0, match.index).split("\n").length;
			failures.push(
				`${rel}:${line}: raw spring call \`${match[0].trim()}\` — use helpers from common/motion-tokens.ets`,
			);
		}
		for (const re of [DEAD_DURATION_A_RE, DEAD_DURATION_B_RE]) {
			for (const match of content.matchAll(re)) {
				const line = content.slice(0, match.index).split("\n").length;
				failures.push(
					`${rel}:${line}: \`duration:\` has no effect with a spring motion curve — remove \`duration:\``,
				);
			}
		}
	}
}

if (failures.length > 0) {
	for (const f of failures) console.error(f);
	process.exit(1);
}
console.log("motion-tokens: fresh and clean");
