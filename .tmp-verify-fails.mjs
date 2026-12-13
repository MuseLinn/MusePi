import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";

const seen = new Set();
const bySuite = new Map();
const rl = createInterface({ input: createReadStream(process.env.TEMP + "/test-client-w61.txt") });
for await (const line of rl) {
	const m = /\(fail\)\s+(.+?)\s*\[[\d.]+ms\]/.exec(line);
	if (!m) continue;
	const name = m[1];
	if (seen.has(name)) continue;
	seen.add(name);
	const suite = name.split(" > ")[0]?.trim() ?? "?";
	if (!bySuite.has(suite)) bySuite.set(suite, []);
	bySuite.get(suite).push(name);
}
console.log("unique failing tests:", seen.size);
for (const [suite, tests] of [...bySuite.entries()].sort((a, b) => b[1].length - a[1].length)) {
	console.log(`\n## ${suite} (${tests.length})`);
	for (const t of tests.slice(0, 6)) console.log("  -", t.slice(suite.length + 3));
}
