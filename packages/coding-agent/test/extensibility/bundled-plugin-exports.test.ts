import { describe, expect, it } from "bun:test";
import * as path from "node:path";
import { collectBundledPiEntries } from "../../scripts/legacy-pi-virtual-module";

const pluginsRoot = path.resolve(import.meta.dir, "../../src/plugins");

describe("bundled plugin host imports", () => {
	it("covers every @musepi/pi-coding-agent/* import used by first-party plugins", async () => {
		const bundledKeys = new Set((await collectBundledPiEntries()).map(entry => entry.key));
		const missing: string[] = [];
		const importRe = /(?:from|import)\s*\(?["'](@musepi\/pi-coding-agent(?:\/[^"'`]+)?)["']/g;
		const glob = new Bun.Glob("**/*.{ts,tsx}");
		for await (const rel of glob.scan({ cwd: pluginsRoot, onlyFiles: true })) {
			if (/\.(test|spec)\./.test(rel)) continue;
			const source = await Bun.file(path.join(pluginsRoot, rel)).text();
			for (const match of source.matchAll(importRe)) {
				const spec = match[1];
				if (!spec || bundledKeys.has(spec)) continue;
				missing.push(`${rel} -> ${spec}`);
			}
		}
		expect(missing.sort()).toEqual([]);
	});
});
