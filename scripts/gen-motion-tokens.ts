#!/usr/bin/env bun

/**
 * Write CSS and HarmonyOS ArkTS motion token files from the single source
 * (`packages/client/motion/src/client/motion-scheme.ts`).
 *
 * usage: bun run gen:motion-tokens
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { motionTokensCss, motionTokensEts } from "../packages/client-core/src/lib/motion-scheme-emit";

export const CSS_OUTPUT = "packages/client-core/src/styles/generated/motion-tokens.css";
export const ETS_OUTPUT = "apps/harmony/entry/src/main/ets/common/motion-tokens.ets";

const ROOT = join(import.meta.dir, "..");

function writeOutput(rel: string, content: string): void {
	const target = join(ROOT, rel);
	mkdirSync(dirname(target), { recursive: true });
	writeFileSync(target, content);
	console.log(`motion-tokens: wrote ${rel}`);
}

writeOutput(CSS_OUTPUT, motionTokensCss());
writeOutput(ETS_OUTPUT, motionTokensEts());
