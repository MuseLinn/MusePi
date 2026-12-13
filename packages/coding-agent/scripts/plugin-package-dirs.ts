import { readdirSync, statSync } from "node:fs";
import * as path from "node:path";

/**
 * Every plugin package directory under a source tree, as `[domain, package]`
 * pairs.
 *
 * Two layouts are accepted, because the trees that get staged do not all use
 * the same one: the host's own plugins are grouped by domain
 * (`plugins/<domain>/<package>`, mirroring the reference harness's
 * `packages/<domain>/<package>`), while the desktop plugins are flat
 * (`plugins/<package>`). A directory holding a `package.json` is a package; any
 * other directory is a domain and is looked into one level. That test reads the
 * disk rather than trusting a root's convention, so a package that moves between
 * layouts does not need this list updated.
 *
 * The promoted client packages add a third shape under the same root:
 * `packages/client/<package>` where some roots nest one grouping level
 * deeper (the ui-* packages are flat already, but a domain wrapper
 * would silently stage zero packages). Walk to a bounded depth (4) so a new
 * grouping level cannot empty the tree; the walk stops at the first
 * `package.json` it meets, so package internals are never descended into.
 */
export function pluginPackageDirs(root: string): Array<{ domain: string; name: string; dir: string }> {
	const out: Array<{ domain: string; name: string; dir: string }> = [];
	const isPackage = (dir: string): boolean => {
		try {
			return statSync(path.join(dir, "package.json")).isFile();
		} catch {
			return false;
		}
	};
	const walk = (dir: string, domain: string, depth: number): void => {
		let entries: string[];
		try {
			entries = readdirSync(dir);
		} catch {
			return;
		}
		for (const name of entries) {
			const candidate = path.join(dir, name);
			try {
				if (!statSync(candidate).isDirectory()) continue;
			} catch {
				continue;
			}
			if (isPackage(candidate)) {
				out.push({ domain, name, dir: candidate });
				continue;
			}
			if (depth < 4) walk(candidate, domain ? `${domain}/${name}` : name, depth + 1);
		}
	};
	walk(root, "", 0);
	return out;
}
