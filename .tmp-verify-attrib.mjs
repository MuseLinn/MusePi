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
const base = await fails(process.env.TEMP + "/baseline-client-w61.txt");
console.log("mine:", mine.size, "baseline:", base.size);
console.log("\n== failing in BOTH (pre-existing) ==");
for (const n of [...mine].filter((x) => base.has(x)).sort()) console.log(" ", n);
console.log("\n== failing ONLY in mine (regressions) ==");
for (const n of [...mine].filter((x) => !base.has(x)).sort()) console.log(" ", n);
console.log("\n== failing ONLY in baseline (fixed by this branch) ==");
for (const n of [...base].filter((x) => !mine.has(x)).sort()) console.log(" ", n);
