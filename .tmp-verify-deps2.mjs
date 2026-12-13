import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

function walk(dir, acc = []) {
	if (!existsSync(dir)) return acc;
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		if (statSync(p).isDirectory()) walk(p, acc);
		else if (/\.(ts|tsx)$/.test(name)) acc.push(p);
	}
	return acc;
}

const packages = [];
for (const base of ["packages/client", "packages/client-core", "apps/desktop"]) {
	if (!existsSync(base)) continue;
	for (const name of readdirSync(base)) {
		const dir = join(base, name);
		const pj = join(dir, "package.json");
		if (existsSync(pj) && statSync(dir).isDirectory()) packages.push(dir);
	}
	if (base !== "packages/client") {
		// base itself is a package (client-core)
		if (existsSync(join(base, "package.json"))) packages.push(base);
	}
}

let total = 0;
for (const dir of packages) {
	const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
	const declared = new Set(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }));
	const selfName = pkg.name;
	const used = new Map();
	for (const file of walk(join(dir, "src"))) {
		const text = readFileSync(file, "utf8");
		for (const m of text.matchAll(/from\s+"(@musepi\/[a-z0-9-]+)(?:\/[^"]*)?"/g)) {
			if (m[1] === selfName) continue;
			if (!used.has(m[1])) used.set(m[1], new Set());
			used.get(m[1]).add(file);
		}
	}
	for (const [name, files] of [...used.entries()].sort()) {
		if (!declared.has(name)) {
			total++;
			console.log(`MISSING ${pkg.name} -> ${name} (${files.size} files) e.g. ${[...files][0]}`);
		}
	}
}
console.log("total missing:", total);
