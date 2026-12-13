import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";

const files = new Set();
const rl = createInterface({ input: createReadStream(process.env.TEMP + "/test-client-w61.txt") });
for await (const line of rl) {
	const m = /✗\s+(\S+\.test\.tsx?)\s*>/.exec(line);
	if (m) files.add(m[1].replaceAll("\\", "/"));
}
console.log([...files].sort().join("\n"));
console.log("count:", files.size);
