/**
 * The Anthropic transport must stay out of the startup import graph.
 *
 * `stream.ts` is what every entry point loads. An eager `import { coworkFetch }
 * from "./providers/cowork-fetch"` there pulls the transport — and the TLS stack
 * behind it — toward every command's startup, measured at ~50 ms against a Bun
 * process that itself starts in 4–5 ms.
 *
 * Asserted on the SOURCE, and that is deliberate. Two earlier versions of this
 * test measured whether `node:https` was already evaluated after loading
 * `stream.ts`; both passed even with the eager import restored, because Bun
 * evaluates Node built-in modules lazily — `import * as https from "node:https"`
 * inside a loaded module does not evaluate it until something reads it. A timing
 * probe therefore cannot see the regression it exists to catch.
 *
 * The static fact is what a regression looks like: a value import at the top of
 * the file. It fails with a line number a reader can act on.
 */
import { describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";

// From `packages/ai/test/`, one level up is the package root.
const STREAM = path.join(import.meta.dir, "../src/stream.ts");

describe("startup import graph", () => {
	test("stream.ts has no top-level value import of cowork-fetch", async () => {
		const source = await fs.readFile(STREAM, "utf8");
		// `import type` is erased and fine; a value import is what loads the module.
		// Only static import lines count — a dynamic `import(...)` is the lazy form
		// this file is supposed to use, and it appears mid-expression.
		const offenders = source
			.split("\n")
			.map((line, index) => ({ line: line.trim(), number: index + 1 }))
			.filter(
				entry =>
					/^import\s/.test(entry.line) && !/^import\s+type\s/.test(entry.line) && /cowork-fetch/.test(entry.line),
			);
		expect(offenders).toEqual([]);
	});

	test("the lazy wrapper is what the anthropic transport resolves to", async () => {
		// The other half: the eager import must not be replaced by nothing. Some
		// caller has to reach the transport, or anthropic-messages stops working.
		const source = await fs.readFile(STREAM, "utf8");
		expect(source).toContain('import("./providers/cowork-fetch")');
		expect(source).toContain('model.provider === "anthropic"');
	});
});
