import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";

async function fails(file) {
	const seen = new Set();
	const rl = createInterface({ input: createReadStream(file) });
	for await (const line of rl) {
		const m = /\(fail\)\s+(.+?)\s*\[[\d.]+ms\]/.exec(line);
		if (m) seen.add(m[1].trim());
	}
	return seen;
}

const mine = await fails(process.env.TEMP + "/test-client-w61.txt");
const base = await fails(process.env.TEMP + "/test-client-baseline.txt");
console.log("mine:", mine.size, "baseline:", base.size);
const both = [...mine].filter((x) => base.has(x)).sort();
const onlyMine = [...mine].filter((x) => !base.has(x)).sort();
const onlyBase = [...base].filter((x) => !mine.has(x)).sort();
console.log("\n== in BOTH (pre-existing):", both.length, "==");
for (const n of both) console.log(" ", n);
console.log("\n== ONLY in mine (suspected regressions):", onlyMine.length, "==");
for (const n of onlyMine) console.log(" ", n);
console.log("\n== ONLY in baseline (fixed):", onlyBase.length, "==");
for (const n of onlyBase) console.log(" ", n);
