import * as path from "node:path";
import type { GitTokenVault } from "../../src/daemon/git-token-vault";

export interface MemoryGitTokenVault extends GitTokenVault {
	readonly backend: "memory";
	readonly entries: Map<string, string>;
	readonly gets: string[];
	readonly sets: Array<{ key: string; token: string }>;
	readonly deletes: string[];
}

/** Test-only in-memory vault; production uses the OS providers. */
export function createMemoryGitTokenVault(): MemoryGitTokenVault {
	const entries = new Map<string, string>();
	const gets: string[] = [];
	const sets: Array<{ key: string; token: string }> = [];
	const deletes: string[] = [];
	const k = (agentDir: string, ref: string): string => `${path.resolve(agentDir)}\0${ref}`;
	return {
		backend: "memory",
		entries,
		gets,
		sets,
		deletes,
		get(agentDir, ref) {
			const key = k(agentDir, ref);
			gets.push(key);
			return entries.get(key) ?? null;
		},
		set(agentDir, ref, token) {
			const key = k(agentDir, ref);
			sets.push({ key, token });
			entries.set(key, token);
		},
		delete(agentDir, ref) {
			const key = k(agentDir, ref);
			deletes.push(key);
			return entries.delete(key);
		},
	};
}
