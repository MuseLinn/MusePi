import { execSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const pkg = JSON.parse(readFileSync("packages/client-core/package.json", "utf8"));
const declared = new Set(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }));

function walk(dir, acc = []) {
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		if (statSync(p).isDirectory()) walk(p, acc);
		else if (/\.(ts|tsx)$/.test(name)) acc.push(p);
	}
	return acc;
}

const used = new Map(); // pkg -> Set(files)
for (const file of walk("packages/client-core/src")) {
	const text = readFileSync(file, "utf8");
	for (const m of text.matchAll(/from\s+"(@musepi\/[a-z0-9-]+)/g)) {
		if (!used.has(m[1])) used.set(m[1], new Set());
		used.get(m[1]).add(file);
	}
	for (const m of text.matchAll(/import\s*\(\s*"(@musepi\/[a-z0-9-]+)/g)) {
		if (!used.has(m[1])) used.set(m[1], new Set());
		used.get(m[1]).add(file);
	}
}

for (const name of [...used.keys()].sort()) {
	const status = declared.has(name) ? "declared " : "MISSING  ";
	console.log(`${status} ${name} (${used.get(name).size} files)`);
	if (!declared.has(name)) {
		for (const f of [...used.get(name)].slice(0, 4)) console.log(`    ${f}`);
	}
}
