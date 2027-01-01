import { describe, expect, it } from "bun:test";
import type { WorkspaceProject } from "@musepi/pi-wire";
import {
	buildCachedHostSessionsFromTree,
	buildLogicalProjects,
	buildSecondaryHostSections,
	findCachedSessionInMultiHostIndex,
	findProjectBinding,
	findProjectHostSetup,
	hostIconName,
	loadMultiHostIndex,
	loadProjectBindings,
	loadProjectHostSetups,
	loadSessionHostMap,
	partitionRemoteSessionsByProject,
	PROJECT_BINDINGS_KEY,
	pruneMultiHostIndex,
	removeProjectHostSetup,
	resolveVerifiedHostId,
	saveMultiHostIndex,
	saveProjectBindings,
	saveProjectHostSetups,
	saveSessionHostMap,
	setSessionHost,
	upsertHostSnapshot,
	upsertProjectBinding,
	upsertProjectHostSetup,
} from "./multi-host-sidebar";
import type { ConnectionTarget } from "./targets";

function memoryStorage() {
	const map = new Map<string, string>();
	return {
		getItem: (key: string) => map.get(key) ?? null,
		setItem: (key: string, value: string) => {
			map.set(key, value);
		},
		removeItem: (key: string) => {
			map.delete(key);
		},
	};
}

const project = (
	id: string,
	name: string,
	root: string,
	kind: WorkspaceProject["kind"] = "managed",
): WorkspaceProject => ({
	id,
	name,
	root,
	kind,
	additionalDirs: [],
	createdAt: 1,
	lastOpenedAt: 1,
});

const targets: ConnectionTarget[] = [
	{ id: "local", label: "这台电脑", url: "ws://127.0.0.1:8300", kind: "local" },
	{ id: "wsl-u26", label: "WSL-Ubuntu26", url: "ws://127.0.0.1:57145", kind: "wsl", distro: "Ubuntu-26.04" },
	{ id: "ssh-dev", label: "devbox", url: "ws://127.0.0.1:57150", kind: "ssh", sshHost: "linn@devbox" },
];

describe("multi-host sidebar store", () => {
	it("maps host kinds to valid oc-icon glyphs", () => {
		expect(hostIconName("local")).toBe("computer");
		expect(hostIconName("wsl")).toBe("terminal-box");
		expect(hostIconName("ssh")).toBe("server");
		expect(hostIconName("docker")).toBe("stack");
		expect(hostIconName("manual")).toBe("server");
	});

	it("persists and restores snapshots without keeping stale online state or working flags", () => {
		const storage = memoryStorage();
		let index = upsertHostSnapshot({}, targets[0]!, {
			state: "online",
			projects: [project("p1", "MusePi", "D:\\Projects\\MusePi")],
			sessions: [
				{
					id: "s1",
					label: "Fix WSL",
					cwd: "D:\\Projects\\MusePi",
					updatedAt: 100,
					working: true,
					status: "complete",
				},
			],
			updatedAt: 100,
		});
		saveMultiHostIndex(storage, index);
		const reloaded = loadMultiHostIndex(storage);
		expect(reloaded.local?.state).toBe("idle");
		expect(reloaded.local?.projects).toHaveLength(1);
		expect(reloaded.local?.sessions[0]?.working).toBeUndefined();
		expect(reloaded.local?.sessions[0]?.label).toBe("Fix WSL");
		index = pruneMultiHostIndex(index, [targets[0]!]);
		expect(Object.keys(index)).toEqual(["local"]);
	});

	it("keeps non-active hosts visible with sessions grouped by project root", () => {
		let index = upsertHostSnapshot({}, targets[0]!, {
			state: "online",
			projects: [project("win-1", "MusePi", "D:\\Projects\\MusePi")],
			sessions: [{ id: "win-s1", label: "Win chat", cwd: "D:\\Projects\\MusePi", updatedAt: 50 }],
		});
		index = upsertHostSnapshot(index, targets[1]!, {
			state: "online",
			projects: [
				project("wsl-1", "Home", "/home/linn"),
				project("wsl-imp", "empty-implicit", "/home/linn/empty", "implicit"),
			],
			sessions: [
				{ id: "wsl-s1", label: "WSL old", cwd: "/home/linn/", updatedAt: 10 },
				{ id: "wsl-s2", label: "WSL new", cwd: "/home/linn", updatedAt: 20 },
				{ id: "wsl-s3", label: "Loose session", cwd: "/tmp/scratch", updatedAt: 30 },
			],
		});

		// Active host switched to WSL — Windows stays visible in secondary sections!
		const whenWslActive = buildSecondaryHostSections("wsl-u26", targets, index);
		expect(whenWslActive.map(s => s.hostId)).toEqual(["local", "ssh-dev"]);
		expect(whenWslActive[0]?.groups[0]?.project.name).toBe("MusePi");
		expect(whenWslActive[0]?.groups[0]?.sessions.map(s => s.id)).toEqual(["win-s1"]);
		expect(whenWslActive[1]?.groups).toEqual([]);
		expect(whenWslActive[1]?.state).toBe("idle");

		// Active host is Windows — WSL stays visible with empty implicit row pruned.
		const whenLocalActive = buildSecondaryHostSections("local", targets, index);
		expect(whenLocalActive[0]?.hostId).toBe("wsl-u26");
		expect(whenLocalActive[0]?.groups.map(g => g.project.id)).toEqual(["wsl-1"]);
		expect(whenLocalActive[0]?.groups[0]?.sessions.map(s => s.id)).toEqual(["wsl-s2", "wsl-s1"]);
		expect(whenLocalActive[0]?.orphanSessions.map(s => s.id)).toEqual(["wsl-s3"]);
	});

	it("persists case-insensitive project location bindings per host", () => {
		const storage = memoryStorage();
		let bindings = upsertProjectBinding([], {
			displayName: "MusePi",
			hostId: "wsl-u26",
			path: "/home/linn/MusePi",
			updatedAt: 10,
		});
		bindings = upsertProjectBinding(bindings, {
			displayName: "musepi",
			hostId: "wsl-u26",
			path: "/mnt/d/Projects/Agents/MusePi",
			updatedAt: 20,
		});
		expect(bindings).toHaveLength(1);
		saveProjectBindings(storage, bindings);
		const loaded = loadProjectBindings(storage);
		expect(findProjectBinding(loaded, "MUSEPI", "wsl-u26")?.path).toBe("/mnt/d/Projects/Agents/MusePi");
		expect(findProjectBinding(loaded, "MusePi", "ssh-dev")).toBeUndefined();
	});

	it("clears legacy poisoned v1 cache and never attributes a win32 daemon to a WSL host id", () => {
		const storage = memoryStorage();
		storage.setItem(
			"musepi-gui-multi-host-index-v1",
			JSON.stringify({ "wsl-u26": { hostId: "wsl-u26", label: "WSL", kind: "wsl", projects: [], sessions: [] } }),
		);
		expect(loadMultiHostIndex(storage)).toEqual({});
		expect(storage.getItem("musepi-gui-multi-host-index-v1")).toBeNull();

		expect(
			resolveVerifiedHostId({
				targets,
				endpointUrl: "ws://127.0.0.1:8300",
				candidateHostId: "wsl-u26",
				platform: "win32",
			}),
		).toBe("local");
		expect(
			resolveVerifiedHostId({
				targets,
				endpointUrl: "ws://127.0.0.1:57145",
				candidateHostId: "wsl-u26",
				platform: "linux",
			}),
		).toBe("wsl-u26");
	});

	it("persists sessionHostMap and merges remote sessions into matching local logical projects", () => {
		const storage = memoryStorage();
		let map = setSessionHost({}, "s-wsl-1", "wsl-u26");
		map = setSessionHost(map, "s-local-1", "local");
		expect(map).toEqual({ "s-wsl-1": "wsl-u26" });
		saveSessionHostMap(storage, map);
		expect(loadSessionHostMap(storage)).toEqual({ "s-wsl-1": "wsl-u26" });
		expect(setSessionHost(map, "s-wsl-1", null)).toEqual({});

		const localProjects = [project("win-musepi", "MusePi", "D:\\Projects\\Agents\\MusePi")];
		const bindings = upsertProjectBinding([], {
			displayName: "MusePi",
			hostId: "ssh-dev",
			path: "/srv/musepi",
		});
		const index = {
			...upsertHostSnapshot({}, targets[1]!, {
				state: "online",
				projects: [
					project("wsl-musepi", "MusePi", "/mnt/d/Projects/Agents/MusePi"),
					project("wsl-only", "LinuxOnly", "/home/linn/linux-only"),
				],
				sessions: [
					{ id: "wsl-m1", label: "WSL MusePi chat", cwd: "/mnt/d/Projects/Agents/MusePi", updatedAt: 20 },
					{ id: "wsl-o1", label: "WSL standalone", cwd: "/home/linn/linux-only", updatedAt: 10 },
				],
			}),
			...upsertHostSnapshot({}, targets[2]!, {
				state: "online",
				projects: [project("ssh-musepi", "MusePi", "/srv/musepi")],
				sessions: [{ id: "ssh-m1", label: "SSH MusePi chat", cwd: "/srv/musepi", updatedAt: 30 }],
			}),
		};
		const sections = buildSecondaryHostSections("local", targets, index);
		const partitioned = partitionRemoteSessionsByProject(localProjects, sections, bindings);
		expect(partitioned.inlineByProjectRoot["D:\\Projects\\Agents\\MusePi"]?.map(item => item.session.id)).toEqual([
			"ssh-m1",
			"wsl-m1",
		]);
		const wslRemaining = partitioned.remainingSections.find(s => s.hostId === "wsl-u26");
		expect(wslRemaining?.groups.map(g => g.project.id)).toEqual(["wsl-only"]);
		const sshRemaining = partitioned.remainingSections.find(s => s.hostId === "ssh-dev");
		expect(sshRemaining?.groups).toEqual([]);
	});

	it("merges Windows local sessions into an active WSL project without leaving an empty duplicate twin", () => {
		const wslActiveProjects = [project("wsl-musepi", "MusePi", "/mnt/d/Projects/Agents/MusePi", "implicit")];
		const index = upsertHostSnapshot({}, targets[0]!, {
			state: "online",
			projects: [
				project("win-musepi", "MusePi", "D:\\Projects\\Agents\\MusePi"),
				project("win-projects", "Projects", "D:\\Projects"),
			],
			sessions: [
				{ id: "win-m1", label: "What environment 1", cwd: "D:\\Projects\\Agents\\MusePi", updatedAt: 20 },
				{ id: "win-m2", label: "What environment 2", cwd: "D:\\Projects\\Agents\\MusePi", updatedAt: 10 },
			],
		});
		const sections = buildSecondaryHostSections("wsl-u26", targets, index);
		const partitioned = partitionRemoteSessionsByProject(wslActiveProjects, sections, []);
		expect(partitioned.inlineByProjectRoot["/mnt/d/Projects/Agents/MusePi"]?.map(item => item.session.id)).toEqual([
			"win-m1",
			"win-m2",
		]);
		const localRemaining = partitioned.remainingSections.find(s => s.hostId === "local");
		// Duplicate MusePi group must be suppressed; only the unrelated Projects group remains.
		expect(localRemaining?.groups.map(g => g.project.id)).toEqual(["win-projects"]);
	});

	it("merges cross-host subdirectory sessions into the deepest matching parent project", () => {
		const wslActiveProjects = [
			project("wsl-projects", "Projects", "/mnt/d/Projects"),
			project("wsl-musepi", "MusePi", "/mnt/d/Projects/Agents/MusePi"),
		];
		const index = upsertHostSnapshot({}, targets[0]!, {
			state: "online",
			projects: [],
			sessions: [
				{
					id: "win-sub-1",
					label: "Desktop package fix",
					cwd: "D:\\Projects\\Agents\\MusePi\\apps\\desktop",
					updatedAt: 50,
				},
			],
		});
		const sections = buildSecondaryHostSections("wsl-u26", targets, index);
		const partitioned = partitionRemoteSessionsByProject(wslActiveProjects, sections, []);
		expect(partitioned.inlineByProjectRoot["/mnt/d/Projects/Agents/MusePi"]?.map(i => i.session.id)).toEqual([
			"win-sub-1",
		]);
		expect(partitioned.inlineByProjectRoot["/mnt/d/Projects"]).toBeUndefined();
	});

	it("migrates legacy projectBindings to ProjectHostSetup with engine/model defaults and builds logical projects", () => {
		const storage = memoryStorage();
		storage.setItem(
			PROJECT_BINDINGS_KEY,
			JSON.stringify([
				{
					projectKey: "musepi",
					displayName: "MusePi",
					hostId: "wsl-u26",
					path: "/mnt/d/Projects/MusePi",
					updatedAt: 10,
				},
			]),
		);
		const migrated = loadProjectHostSetups(storage);
		expect(migrated).toHaveLength(1);
		expect(migrated[0]?.path).toBe("/mnt/d/Projects/MusePi");

		const updated = upsertProjectHostSetup(migrated, {
			displayName: "MusePi",
			hostId: "wsl-u26",
			path: "/home/linn/MusePi",
			defaultEngine: "local:claude",
			defaultModel: "agnes/agnes-3.0-flash",
			updatedAt: 20,
		});
		saveProjectHostSetups(storage, updated);
		const reloaded = loadProjectHostSetups(storage);
		expect(findProjectHostSetup(reloaded, "MusePi", "wsl-u26")).toMatchObject({
			path: "/home/linn/MusePi",
			defaultEngine: "local:claude",
			defaultModel: "agnes/agnes-3.0-flash",
		});

		const logical = buildLogicalProjects([project("win-1", "MusePi", "D:\\Projects\\MusePi")], reloaded);
		expect(logical[0]?.setups).toHaveLength(1);
		expect(removeProjectHostSetup(reloaded, "MusePi", "wsl-u26")).toEqual([]);
	});

	it("preserves nested advisor, subagent, and forked child sessions across tree build, persistence, and project merge", () => {
		const storage = memoryStorage();
		const sessions = buildCachedHostSessionsFromTree(
			[
				{
					entry: {
						type: "session",
						id: "wsl-root",
						parentId: null,
						label: "What environment are you running in",
						timestamp: "2026-12-28T10:00:00.000Z",
					},
					children: [
						{
							entry: {
								type: "session",
								id: "wsl-advisor",
								parentId: "wsl-root",
								advisor: true,
								timestamp: "2026-12-28T10:05:00.000Z",
							},
							children: [],
						},
						{
							entry: {
								type: "session",
								id: "wsl-subagent",
								parentId: "wsl-root",
								subagent: true,
								agentName: "scout",
								label: "Inspect repo",
								timestamp: "2026-12-28T10:06:00.000Z",
							},
							children: [],
						},
					],
				},
				{
					entry: {
						type: "session",
						id: "wsl-bot",
						parentId: null,
						label: "Bot",
						timestamp: "2026-12-28T10:00:00.000Z",
					},
					children: [],
				},
			],
			[
				{ id: "wsl-root", cwd: "/mnt/d/Projects/Agents/MusePi", updatedAt: 100, working: true },
				{ id: "wsl-advisor", advisor: true, updatedAt: 110 },
				{ id: "wsl-subagent", subagent: true, working: true, updatedAt: 120 },
				{ id: "wsl-bot", cwd: "/mnt/d/Projects/Agents/MusePi", agentRole: { id: "bot" }, updatedAt: 130 },
			],
		);

		expect(sessions).toHaveLength(1);
		expect(sessions[0]?.children?.map(c => c.id)).toEqual(["wsl-advisor", "wsl-subagent"]);
		expect(sessions[0]?.children?.[0]).toMatchObject({
			id: "wsl-advisor",
			label: "",
			parentId: "wsl-root",
			advisor: true,
			cwd: "/mnt/d/Projects/Agents/MusePi",
		});
		expect(sessions[0]?.children?.[1]).toMatchObject({
			id: "wsl-subagent",
			label: "Inspect repo",
			parentId: "wsl-root",
			subagent: true,
			agentName: "scout",
			working: true,
		});

		const index = upsertHostSnapshot({}, targets[1]!, {
			state: "online",
			projects: [project("wsl-musepi", "MusePi", "/mnt/d/Projects/Agents/MusePi")],
			sessions,
		});
		saveMultiHostIndex(storage, index);
		const reloaded = loadMultiHostIndex(storage);
		const foundAdvisor = findCachedSessionInMultiHostIndex(reloaded, "wsl-advisor");
		expect(foundAdvisor?.hostId).toBe("wsl-u26");
		expect(foundAdvisor?.session.advisor).toBe(true);
		expect(foundAdvisor?.parent?.id).toBe("wsl-root");
		expect(reloaded["wsl-u26"]?.sessions[0]?.children?.[1]?.working).toBeUndefined();

		const sections = buildSecondaryHostSections("local", targets, reloaded);
		const partitioned = partitionRemoteSessionsByProject(
			[project("win-musepi", "MusePi", "D:\\Projects\\Agents\\MusePi")],
			sections,
			[],
		);
		const inline = partitioned.inlineByProjectRoot["D:\\Projects\\Agents\\MusePi"];
		expect(inline).toHaveLength(1);
		expect(inline?.[0]?.session.children?.map(c => c.id)).toEqual(["wsl-advisor", "wsl-subagent"]);
	});

	it("falls back to flat session.list roots when remote session.tree is unavailable", () => {
		const sessions = buildCachedHostSessionsFromTree(null, [
			{ id: "r1", title: "Root", cwd: "/home/linn/app", updatedAt: 50 },
			{ id: "r2", title: "Sub", cwd: "/home/linn/app", subagent: true, updatedAt: 60 },
			{ id: "r3", title: "Adv", cwd: "/home/linn/app", advisor: true, updatedAt: 70 },
		]);
		expect(sessions.map(s => s.id)).toEqual(["r1"]);
	});
});
