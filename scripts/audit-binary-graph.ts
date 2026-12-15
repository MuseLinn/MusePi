#!/usr/bin/env bun
/**
 * Binary module-graph audit over a compile-binary metafile.
 *
 * Pure read: parses the metafile `compile-binary.ts` now writes beside
 * every binary (`binaries/<target>.metafile.json`, gitignored) and
 * reports, per package and in total, what the CLI entry pulls into the
 * release bundle — entry input count/bytes, top-20 inputs, package
 * aggregation, whether `daemon/server.ts` is reachable from the entry
 * at all (and the shortest path when it is), and what the computer
 * supervisor/worker entries drag in through static edges.
 *
 * Usage: bun scripts/audit-binary-graph.ts [metafile-path]
 * With no path it picks the host platform's metafile from
 * `packages/coding-agent/binaries/`. Manual/release-time tool only —
 * CI does not run it and builds do not depend on it.
 */
import * as fs from "node:fs";
import * as path from "node:path";

interface MetafileImport {
	path: string;
	kind: string;
	original?: string;
	external?: boolean;
}
interface MetafileInput {
	bytes: number;
	imports?: MetafileImport[];
}
interface MetafileOutput {
	bytes: number;
	entryPoint?: string;
	inputs?: Record<string, { bytesInOutput: number }>;
}
interface Metafile {
	inputs: Record<string, MetafileInput>;
	outputs: Record<string, MetafileOutput>;
}

const repoRoot = path.join(import.meta.dir, "..");
const binariesDir = path.join(repoRoot, "packages", "coding-agent", "binaries");

function normalizeKey(key: string): string {
	let out = key.split("\\").join("/");
	while (out.startsWith("./")) out = out.slice(2);
	return out;
}

/** Repo-relative package label for a metafile input key. Keys are
 *  relative to `packages/coding-agent` (`src/...`, `../utils/src/...`,
 *  `node_modules/...`); resolve them against that package first. */
function packageOf(key: string): string {
	const repoKey = normalizeKey(path.posix.join("packages/coding-agent", normalizeKey(key)));
	const segments = repoKey.split("/");
	// Bun's isolated store nests the real package after a second
	// node_modules segment (`node_modules/.bun/<pkg>@<ver>/node_modules/<pkg>/…`):
	// the last segment is the attribution that matters.
	const nm = segments.lastIndexOf("node_modules");
	if (nm !== -1) {
		const first = segments[nm + 1] ?? "?";
		return first.startsWith("@") ? `${first}/${segments[nm + 2] ?? "?"}` : first;
	}
	if ((segments[0] === "packages" || segments[0] === "apps") && segments[1]) {
		return `${segments[0]}/${segments[1]}`;
	}
	return segments[0] ?? key;
}

function hostMetafileChoice(names: string[]): string | undefined {
	const plat = process.platform;
	const arch = process.arch;
	const wanted =
		plat === "win32" && arch === "x64"
			? "windows-x64"
			: plat === "darwin"
				? `darwin-${arch}`
				: plat === "linux"
					? arch === "x64"
						? "linux-x64"
						: `linux-${arch}`
					: null;
	if (wanted) {
		const hit = names.find(name => name.includes(wanted) && !name.includes("musl"));
		if (hit) return hit;
	}
	return [...names].sort()[0];
}

function formatBytes(bytes: number): string {
	if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
	if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
	return `${bytes} B`;
}

function main(): number {
	const argPath = process.argv[2];
	let metafilePath: string;
	if (argPath) {
		metafilePath = path.resolve(argPath);
	} else {
		const names = fs.existsSync(binariesDir)
			? fs.readdirSync(binariesDir).filter(name => name.endsWith(".metafile.json"))
			: [];
		const choice = hostMetafileChoice(names);
		if (!choice) {
			console.error(
				`no *.metafile.json in ${binariesDir}\nbuild a binary first (bun scripts/build-binary.ts or the release script), or pass a metafile path.`,
			);
			return 2;
		}
		metafilePath = path.join(binariesDir, choice);
	}
	if (!fs.existsSync(metafilePath)) {
		console.error(`metafile not found: ${metafilePath}`);
		return 2;
	}
	const meta = JSON.parse(fs.readFileSync(metafilePath, "utf8")) as Metafile;
	const inputs = new Map<string, MetafileInput>();
	for (const [key, value] of Object.entries(meta.inputs ?? {})) inputs.set(normalizeKey(key), value);

	const outputs = Object.entries(meta.outputs ?? {});
	if (outputs.length === 0) {
		console.error("metafile has no outputs");
		return 2;
	}
	// The CLI entry output: the one whose entryPoint is the cli module.
	let outputName = outputs[0][0];
	let output = outputs[0][1];
	for (const [name, candidate] of outputs) {
		const entry = candidate.entryPoint ? normalizeKey(candidate.entryPoint) : "";
		if (entry.endsWith("src/cli.ts") || inputs.has(entry)) {
			outputName = name;
			output = candidate;
			break;
		}
	}
	const entryKey = output.entryPoint ? normalizeKey(output.entryPoint) : "src/cli.ts";
	const bundled = new Map<string, number>();
	for (const [key, value] of Object.entries(output.inputs ?? {})) bundled.set(normalizeKey(key), value.bytesInOutput);

	console.log(`metafile: ${path.relative(repoRoot, metafilePath)}`);
	console.log(`output: ${outputName} (${formatBytes(output.bytes)}, entry ${entryKey})`);
	console.log("");

	// ── totals + top inputs ──────────────────────────────────────────────
	let totalInOutput = 0;
	for (const bytes of bundled.values()) totalInOutput += bytes;
	const ranked = [...bundled.entries()].sort((a, b) => b[1] - a[1]);
	console.log(`## entry inputs: ${bundled.size} modules, ${formatBytes(totalInOutput)} in output`);
	console.log("top 20 by bytesInOutput:");
	ranked.slice(0, 20).forEach(([key, bytes], index) => {
		console.log(`  ${String(index + 1).padStart(2)}. ${formatBytes(bytes).padStart(9)}  ${key}`);
	});
	console.log("");

	// ── package aggregation ──────────────────────────────────────────────
	const packages = new Map<string, { count: number; bytes: number }>();
	for (const [key, bytes] of bundled) {
		const label = packageOf(key);
		const agg = packages.get(label) ?? { count: 0, bytes: 0 };
		agg.count += 1;
		agg.bytes += bytes;
		packages.set(label, agg);
	}
	console.log("## by package (count / bytesInOutput):");
	[...packages.entries()]
		.sort((a, b) => b[1].bytes - a[1].bytes)
		.slice(0, 20)
		.forEach(([label, agg]) => {
			console.log(`  ${label.padEnd(38)} ${String(agg.count).padStart(5)}  ${formatBytes(agg.bytes)}`);
		});
	console.log("");

	// ── import graph ─────────────────────────────────────────────────────
	type Edge = { to: string; kind: string };
	const graph = new Map<string, Edge[]>();
	let unresolved = 0;
	const resolveImport = (fromKey: string, imp: MetafileImport): string | undefined => {
		const direct = normalizeKey(imp.path);
		if (inputs.has(direct)) return direct;
		const joined = normalizeKey(path.posix.join(path.posix.dirname(fromKey), direct));
		if (inputs.has(joined)) return joined;
		return undefined;
	};
	for (const [key, input] of inputs) {
		const edges: Edge[] = [];
		for (const imp of input.imports ?? []) {
			if (imp.external) continue;
			const to = resolveImport(key, imp);
			if (to === undefined) {
				unresolved += 1;
				continue;
			}
			edges.push({ to, kind: imp.kind });
		}
		graph.set(key, edges);
	}

	const bfs = (
		start: string,
		allow: (kind: string) => boolean,
		blocked: ReadonlySet<string>,
	): { seen: Set<string>; parent: Map<string, string> } => {
		const seen = new Set<string>([start]);
		const parent = new Map<string, string>();
		const queue = [start];
		for (let i = 0; i < queue.length; i++) {
			const current = queue[i];
			for (const edge of graph.get(current) ?? []) {
				if (!allow(edge.kind) || blocked.has(edge.to) || seen.has(edge.to)) continue;
				seen.add(edge.to);
				parent.set(edge.to, current);
				queue.push(edge.to);
			}
		}
		return { seen, parent };
	};
	const shortestPath = (parent: Map<string, string>, target: string): string[] => {
		const chain = [target];
		let current = target;
		while (parent.has(current)) {
			current = parent.get(current) as string;
			chain.unshift(current);
		}
		return chain;
	};

	// ── daemon reachability ──────────────────────────────────────────────
	const daemonKey = [...inputs.keys()].find(key => key.endsWith("src/daemon/server.ts"));
	console.log("## daemon/server.ts reachability from entry:");
	if (!daemonKey) {
		console.log("  daemon/server.ts is not an input at all");
	} else {
		for (const [label, allow] of [
			["static (import-statement)", (kind: string) => kind === "import-statement"],
			["any edge kind", () => true],
		] as const) {
			const { seen, parent } = bfs(entryKey, allow, new Set());
			if (seen.has(daemonKey)) {
				console.log(`  ${label}: REACHABLE — ${shortestPath(parent, daemonKey).join(" -> ")}`);
			} else {
				console.log(`  ${label}: no path`);
			}
		}
	}
	console.log("");

	// ── computer edge ────────────────────────────────────────────────────
	const computerEntries = [...inputs.keys()].filter(
		key => key.endsWith("tools/computer/supervisor.ts") || key.endsWith("tools/computer/worker-entry.ts"),
	);
	const entryBlocked = new Set(computerEntries);
	console.log("## computer edge (cli -> supervisor/worker-entry):");
	const direct = (graph.get(entryKey) ?? []).filter(edge => entryBlocked.has(edge.to));
	if (direct.length === 0) {
		console.log("  no direct cli imports of the computer entries");
	} else {
		for (const edge of direct) console.log(`  cli -> ${edge.to} [${edge.kind}]`);
	}
	for (const [label, allow] of [
		["static", (kind: string) => kind === "import-statement"],
		["any kind", () => true],
	] as const) {
		const withEdge = bfs(entryKey, allow, new Set());
		const withoutEdge = bfs(entryKey, allow, entryBlocked);
		const exclusive = [...withEdge.seen].filter(key => !withoutEdge.seen.has(key));
		const exclusiveBytes = exclusive.reduce((sum, key) => sum + (bundled.get(key) ?? 0), 0);
		const subtree = new Set<string>();
		for (const root of computerEntries) {
			for (const key of bfs(root, allow, new Set()).seen) subtree.add(key);
		}
		console.log(
			`  ${label}: exclusive modules ${exclusive.length} (${formatBytes(exclusiveBytes)} in output); computer subtree ${subtree.size} modules`,
		);
	}
	console.log(`unresolved imports (no input key match): ${unresolved}`);
	return 0;
}

process.exit(main());
