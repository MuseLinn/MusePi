import { describe, expect, it } from "bun:test";
import {
	decideTuiReleaseRecovery,
	isRecoverableReleaseTag,
	isTuiBinaryAsset,
	recoverTuiRelease,
	type TuiReleaseAssetEvidence,
	tuiAssetReleaseTag,
} from "./ci-tui-release-recover";

function job(name: string, status: string, conclusion: string | null, id = 1) {
	return { id, name, status, conclusion };
}

function run(overrides: {
	id?: number;
	event?: string;
	status?: string;
	jobs: ReturnType<typeof job>[];
	name?: string;
}) {
	return {
		id: overrides.id ?? 10,
		name: overrides.name ?? "CI",
		event: overrides.event ?? "push",
		status: overrides.status ?? "completed",
		html_url: `https://example.test/run/${overrides.id ?? 10}`,
		jobs: overrides.jobs,
	};
}

const metadata = (id: number, status = "completed", conclusion: string | null = "success") =>
	job("Resolve release metadata", status, conclusion, id);
const publish = (status: string, conclusion: string | null) => job("Publish GitHub release", status, conclusion, 90);
const gate = (status: string, conclusion: string | null) => job("Release validation gate", status, conclusion, 70);
const binary = (conclusion: string | null, status = "completed") =>
	job(
		conclusion === "skipped" ? "Release binary: ${{ matrix.target_id }}" : "Release binary: linux-x64",
		status,
		conclusion,
		80,
	);

/** The tag's GitHub release exists but carries no TUI binary assets. */
const absentEvidence: TuiReleaseAssetEvidence = { status: "absent" };
/** The asset lookup failed, so only job conclusions can prove publishing. */
const unknownEvidence: TuiReleaseAssetEvidence = { status: "unknown", detail: "HTTP 500" };
const publishedEvidence: TuiReleaseAssetEvidence = { status: "published", assets: ["musepi-linux-x64"] };

/** A run whose every release job was skipped: ordinary main CI, never a publisher. */
const ordinaryRun = () => run({ jobs: [metadata(1), binary("skipped"), publish("completed", "skipped")] });

describe("decideTuiReleaseRecovery", () => {
	it("dispatches when the main push finished without publishing TUI assets", () => {
		// 0.8.1 regression: the ordinary run's metadata log prints the step
		// script (`echo "HEAD carries release tag $release_tag; ..."`), so the
		// log text appears even though is-release=false. Log text is no longer
		// consulted at all — the skipped release jobs and the absent assets
		// decide, and both say this run never published.
		const decision = decideTuiReleaseRecovery([ordinaryRun()], absentEvidence);
		expect(decision.action).toBe("dispatch");
	});

	it("dispatches conservatively when assets cannot be verified and no run proved a release", () => {
		const decision = decideTuiReleaseRecovery([ordinaryRun()], unknownEvidence);
		expect(decision.action).toBe("dispatch");
		expect(decision.reason).toContain("Could not verify");
	});

	it("dispatches when this commit has no CI run", () => {
		expect(decideTuiReleaseRecovery([], absentEvidence).action).toBe("dispatch");
		expect(decideTuiReleaseRecovery([], unknownEvidence).action).toBe("dispatch");
	});

	it("ignores a pull request run for the same commit", () => {
		const decision = decideTuiReleaseRecovery(
			[
				run({
					event: "pull_request",
					status: "in_progress",
					jobs: [metadata(1, "queued", null)],
				}),
			],
			absentEvidence,
		);
		expect(decision.action).toBe("dispatch");
	});

	it("skips when the release run already published", () => {
		const decision = decideTuiReleaseRecovery(
			[run({ jobs: [metadata(1), binary("success"), publish("completed", "success")] })],
			unknownEvidence,
		);
		expect(decision.action).toBe("skip");
		expect(decision.reason).toContain("already published");
	});

	it("skips without dispatching when the release already carries TUI assets", () => {
		// Asset evidence wins even over an ordinary-looking run list: the
		// binaries are already there, a second dispatch would re-upload them.
		const withOrdinaryRun = decideTuiReleaseRecovery([ordinaryRun()], publishedEvidence);
		expect(withOrdinaryRun.action).toBe("skip");
		expect(withOrdinaryRun.reason).toContain("already carries the TUI assets");
		expect(decideTuiReleaseRecovery([], publishedEvidence).action).toBe("skip");
	});

	it("waits while a release upload is in progress", () => {
		const decision = decideTuiReleaseRecovery(
			[run({ status: "in_progress", jobs: [metadata(1), binary("success"), publish("in_progress", null)] })],
			unknownEvidence,
		);
		expect(decision.action).toBe("wait");
		expect(decision.reason).toContain("still in progress");
	});

	it("skips a failed upload instead of starting a second publish", () => {
		const decision = decideTuiReleaseRecovery(
			[run({ jobs: [metadata(1), binary("success"), publish("completed", "failure")] })],
			absentEvidence,
		);
		expect(decision.action).toBe("skip");
		expect(decision.reason).toContain("failed while publishing");
	});

	it("waits while a release binary is already building in an in-progress run", () => {
		// Assets are absent because publishing has not happened yet; the
		// started binary job proves this run is the release run, so wait for
		// it to settle instead of dispatching a duplicate publisher (and
		// instead of giving up before it finishes).
		const decision = decideTuiReleaseRecovery(
			[
				run({
					status: "in_progress",
					jobs: [metadata(7), binary(null, "in_progress"), publish("queued", null)],
				}),
			],
			absentEvidence,
		);
		expect(decision.action).toBe("wait");
		expect(decision.reason).toContain("still in progress");
	});

	it("dispatches conservatively after a finished release attempt whose assets cannot be verified", () => {
		const decision = decideTuiReleaseRecovery(
			[
				run({
					jobs: [metadata(4), binary("skipped"), gate("completed", "success"), publish("completed", "skipped")],
				}),
			],
			unknownEvidence,
		);
		expect(decision.action).toBe("dispatch");
		expect(decision.reason).toContain("Could not verify");
	});

	it("dispatches once an in-flight release run finishes without the assets", () => {
		const finishedWithoutAssets = run({
			status: "completed",
			jobs: [metadata(8), binary("success"), publish("completed", "skipped")],
		});
		expect(decideTuiReleaseRecovery([finishedWithoutAssets], absentEvidence).action).toBe("dispatch");
	});

	it("waits for in-flight runs in order of arrival", () => {
		const inFlight = decideTuiReleaseRecovery(
			[
				run({
					id: 1,
					status: "in_progress",
					jobs: [metadata(11), binary("success"), publish("queued", null)],
				}),
				run({
					id: 2,
					status: "in_progress",
					jobs: [metadata(12, "in_progress", null)],
				}),
			],
			absentEvidence,
		);
		expect(inFlight.action).toBe("wait");
		expect(inFlight.reason).toContain("run/1");
	});

	it("dispatches when the publish job claims success but the assets are absent", () => {
		// Explicit asset evidence beats the job claim: the binaries recover
		// cares about are not on the release.
		const decision = decideTuiReleaseRecovery(
			[run({ jobs: [metadata(1), binary("success"), publish("completed", "success")] })],
			absentEvidence,
		);
		expect(decision.action).toBe("dispatch");
	});

	it("dispatches when a finished release attempt left no assets", () => {
		const decision = decideTuiReleaseRecovery(
			[run({ jobs: [metadata(1), binary("success"), publish("completed", "skipped")] })],
			absentEvidence,
		);
		expect(decision.action).toBe("dispatch");
	});

	it("waits while release metadata has not finished", () => {
		const pendingRun = run({ status: "in_progress", jobs: [metadata(3, "in_progress", null)] });
		expect(decideTuiReleaseRecovery([pendingRun], unknownEvidence).action).toBe("wait");
		expect(decideTuiReleaseRecovery([pendingRun], absentEvidence).action).toBe("wait");
	});

	it("dispatches a late tag while an unrelated main run is still testing", () => {
		// Metadata completed and the binary jobs settled as skipped, so
		// is-release=false is settled even though the test fan-out still runs.
		const decision = decideTuiReleaseRecovery(
			[
				run({
					status: "in_progress",
					jobs: [metadata(5), binary("skipped", "queued"), publish("queued", null)],
				}),
			],
			absentEvidence,
		);
		expect(decision.action).toBe("dispatch");
	});
});

describe("TUI release asset names", () => {
	it("matches the standalone binaries and never the GUI assets", () => {
		for (const name of [
			"musepi-darwin-arm64",
			"musepi-linux-x64",
			"musepi-linux-arm64",
			"musepi-linux-musl-x64",
			"musepi-linux-musl-arm64",
			"musepi-windows-x64.exe",
		]) {
			expect(isTuiBinaryAsset(name), name).toBe(true);
		}
		expect(isTuiBinaryAsset("MusePi-0.7.8-arm64.dmg")).toBe(false);
		expect(isTuiBinaryAsset("SHA256SUMS.txt")).toBe(false);
		expect(isTuiBinaryAsset("musepi-browser-relay-extension.zip")).toBe(false);
	});

	it("sends beta tags to the shared channel-beta release", () => {
		expect(tuiAssetReleaseTag("v0.7.8")).toBe("v0.7.8");
		expect(tuiAssetReleaseTag("v0.7.8-beta.1")).toBe("channel-beta");
	});
});

describe("recoverTuiRelease", () => {
	const base = {
		sha: "abc123",
		repository: "MuseLinn/MusePi",
		token: "test-token",
		timeoutMs: 0,
		pollIntervalMs: 1,
		sleepImpl: async () => {},
	};

	function route(handlers: {
		runs: unknown;
		jobs?: unknown;
		compare?: { status?: string; ahead_by?: number };
		release?: { status: number; assets?: string[]; throws?: boolean };
		onDispatch?: (body: string) => void;
		onReleaseUrl?: (url: string) => void;
	}): typeof fetch {
		return (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.includes("/compare/")) {
				return Response.json(handlers.compare ?? { status: "behind", ahead_by: 0 });
			}
			if (url.includes("/dispatches")) {
				handlers.onDispatch?.(String(init?.body ?? ""));
				return new Response(null, { status: 204 });
			}
			if (url.includes("/releases/tags/")) {
				handlers.onReleaseUrl?.(url);
				const release = handlers.release ?? { status: 404 };
				if (release.throws) throw new TypeError("network down");
				if (release.status !== 200) {
					return Response.json({ message: "error" }, { status: release.status });
				}
				return Response.json({
					tag_name: "v0.7.8",
					assets: (release.assets ?? []).map(name => ({ name })),
				});
			}
			if (url.includes("/jobs?")) {
				return Response.json(handlers.jobs ?? { jobs: [] });
			}
			if (url.includes("/actions/runs?")) {
				return Response.json(handlers.runs);
			}
			return new Response(`unexpected ${url}`, { status: 500 });
		}) as typeof fetch;
	}

	const ordinaryListedRun = {
		workflow_runs: [
			{ id: 10, name: "CI", event: "push", status: "completed", html_url: "https://example.test/run/10" },
		],
	};
	const ordinaryJobs = {
		jobs: [
			job("Resolve release metadata", "completed", "success", 1),
			job("Release binary: ${{ matrix.target_id }}", "completed", "skipped", 2),
			job("Publish GitHub release", "completed", "skipped", 3),
		],
	};

	it("dispatches ci.yml on a version tag when the main push did not publish", async () => {
		let body = "";
		const decision = await recoverTuiRelease({
			...base,
			tag: "v0.7.8",
			fetchImpl: route({
				runs: ordinaryListedRun,
				jobs: ordinaryJobs,
				onDispatch: value => {
					body = value;
				},
			}),
		});
		expect(decision.action).toBe("dispatch");
		expect(JSON.parse(body)).toEqual({ ref: "v0.7.8" });
	});

	it("does not dispatch the atomic release push while its binaries build", async () => {
		let dispatched = false;
		const decision = await recoverTuiRelease({
			...base,
			tag: "v0.7.8",
			fetchImpl: route({
				runs: {
					workflow_runs: [
						{
							id: 11,
							name: "CI",
							event: "push",
							status: "in_progress",
							html_url: "https://example.test/run/11",
						},
					],
				},
				jobs: {
					jobs: [
						job("Resolve release metadata", "completed", "success", 4),
						job("Release binary: linux-x64", "in_progress", null, 5),
					],
				},
				onDispatch: () => {
					dispatched = true;
				},
			}),
		});
		expect(decision.action).toBe("skip");
		expect(dispatched).toBe(false);
	});

	it("stops waiting without dispatching when metadata never resolves", async () => {
		let dispatched = false;
		const decision = await recoverTuiRelease({
			...base,
			tag: "v0.7.8",
			fetchImpl: route({
				runs: {
					workflow_runs: [
						{
							id: 12,
							name: "CI",
							event: "push",
							status: "in_progress",
							html_url: "https://example.test/run/12",
						},
					],
				},
				jobs: {
					jobs: [job("Resolve release metadata", "in_progress", null, 6)],
				},
				onDispatch: () => {
					dispatched = true;
				},
			}),
		});
		expect(decision.action).toBe("skip");
		expect(dispatched).toBe(false);
	});

	it("does not dispatch while the atomic release run is not listed yet", async () => {
		let dispatched = false;
		const decision = await recoverTuiRelease({
			...base,
			tag: "v0.7.8",
			emptyRunGraceMs: 60_000,
			fetchImpl: route({
				runs: { workflow_runs: [] },
				onDispatch: () => {
					dispatched = true;
				},
			}),
		});
		expect(decision.action).toBe("skip");
		expect(dispatched).toBe(false);
	});

	it("dispatches after the grace period when the commit never had a CI run", async () => {
		let now = 0;
		let dispatched = false;
		const decision = await recoverTuiRelease({
			...base,
			tag: "v0.7.8",
			timeoutMs: 120_000,
			emptyRunGraceMs: 1_000,
			nowImpl: () => now,
			sleepImpl: async () => {
				now = 1_000;
			},
			fetchImpl: route({
				runs: { workflow_runs: [] },
				onDispatch: () => {
					dispatched = true;
				},
			}),
		});
		expect(decision.action).toBe("dispatch");
		expect(dispatched).toBe(true);
	});

	it("keeps waiting past the old 20 minute cap while a CI run is still building", async () => {
		// The v0.8.2 regression: a normal CI run outlived the fixed 20-minute
		// wait, the recovery gave up before the run settled, and the tag kept
		// no TUI assets. The wait must last until the in-flight run finishes,
		// then look at the release again and dispatch because it published
		// nothing.
		let now = 0;
		let polls = 0;
		let dispatched = false;
		const decision = await recoverTuiRelease({
			sha: "abc123",
			tag: "v0.7.8",
			repository: "MuseLinn/MusePi",
			token: "test-token",
			pollIntervalMs: 1,
			sleepImpl: async () => {
				now += 21 * 60_000;
			},
			nowImpl: () => now,
			fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				if (url.includes("/compare/")) return Response.json({ status: "behind", ahead_by: 0 });
				if (url.includes("/dispatches")) {
					dispatched = true;
					return new Response(null, { status: 204 });
				}
				if (url.includes("/releases/tags/")) return Response.json({ message: "Not Found" }, { status: 404 });
				if (url.includes("/actions/runs?")) {
					return Response.json({
						workflow_runs: [
							{
								id: 21,
								name: "CI",
								event: "push",
								status: polls === 0 ? "in_progress" : "completed",
								html_url: "https://example.test/run/21",
							},
						],
					});
				}
				if (url.includes("/jobs?")) {
					polls++;
					return Response.json({
						jobs:
							polls === 1
								? [
										job("Resolve release metadata", "completed", "success", 1),
										job("Release binary: darwin-arm64", "in_progress", null, 2),
										job("Publish GitHub release", "queued", null, 3),
									]
								: [
										job("Resolve release metadata", "completed", "success", 1),
										job("Release binary: darwin-arm64", "completed", "success", 2),
										job("Publish GitHub release", "completed", "skipped", 3),
									],
					});
				}
				return new Response("unexpected", { status: 500 });
			}) as typeof fetch,
		});
		expect(decision.action).toBe("dispatch");
		expect(dispatched).toBe(true);
		expect(polls).toBe(2);
		expect(now).toBeGreaterThanOrEqual(21 * 60_000);
	});

	it("does not publish a tag whose commit is not on the default branch", async () => {
		let dispatched = false;
		const decision = await recoverTuiRelease({
			...base,
			tag: "v0.7.8",
			baseRef: "main",
			fetchImpl: route({
				runs: { workflow_runs: [] },
				compare: { status: "ahead", ahead_by: 3 },
				onDispatch: () => {
					dispatched = true;
				},
			}),
		});
		expect(decision.action).toBe("skip");
		expect(decision.reason).toContain("not reachable from main");
		expect(dispatched).toBe(false);
	});

	it("rejects a tag CI would not treat as a release", async () => {
		const decision = await recoverTuiRelease({
			...base,
			tag: "nightly",
			fetchImpl: (() => {
				throw new Error("no API call");
			}) as typeof fetch,
		});
		expect(decision.action).toBe("skip");
		expect(isRecoverableReleaseTag("v0.7.8-beta.1")).toBe(true);
		expect(isRecoverableReleaseTag("v")).toBe(false);
	});

	it("does not dispatch again when the release already carries the TUI assets", async () => {
		let dispatched = false;
		const decision = await recoverTuiRelease({
			...base,
			tag: "v0.7.8",
			fetchImpl: route({
				runs: ordinaryListedRun,
				jobs: ordinaryJobs,
				release: { status: 200, assets: ["MusePi-0.7.8-arm64.dmg", "musepi-linux-x64", "SHA256SUMS.txt"] },
				onDispatch: () => {
					dispatched = true;
				},
			}),
		});
		expect(decision.action).toBe("skip");
		expect(decision.reason).toContain("already carries the TUI assets");
		expect(dispatched).toBe(false);
	});

	it("dispatches when the release exists but carries only GUI assets", async () => {
		let dispatched = false;
		const decision = await recoverTuiRelease({
			...base,
			tag: "v0.7.8",
			fetchImpl: route({
				runs: ordinaryListedRun,
				jobs: ordinaryJobs,
				release: { status: 200, assets: ["MusePi-0.7.8-arm64.dmg", "update-manifest.json"] },
				onDispatch: () => {
					dispatched = true;
				},
			}),
		});
		expect(decision.action).toBe("dispatch");
		expect(dispatched).toBe(true);
	});

	it("dispatches conservatively when the release lookup fails", async () => {
		for (const release of [{ status: 500 }, { status: 403 }, { status: 0, throws: true }] as const) {
			let dispatched = false;
			const decision = await recoverTuiRelease({
				...base,
				tag: "v0.7.8",
				fetchImpl: route({
					runs: ordinaryListedRun,
					jobs: ordinaryJobs,
					release,
					onDispatch: () => {
						dispatched = true;
					},
				}),
			});
			expect(decision.action, JSON.stringify(release)).toBe("dispatch");
			expect(dispatched, JSON.stringify(release)).toBe(true);
		}
	});

	it("looks up channel-beta for a beta tag and does not treat its shared assets as this tag's", async () => {
		let dispatched = false;
		let releaseUrl = "";
		const decision = await recoverTuiRelease({
			...base,
			tag: "v0.7.8-beta.1",
			fetchImpl: route({
				runs: ordinaryListedRun,
				jobs: ordinaryJobs,
				release: { status: 200, assets: ["musepi-linux-x64"] },
				onReleaseUrl: url => {
					releaseUrl = url;
				},
				onDispatch: () => {
					dispatched = true;
				},
			}),
		});
		expect(releaseUrl).toContain("/releases/tags/channel-beta");
		expect(decision.action).toBe("dispatch");
		expect(dispatched).toBe(true);
	});

	it("still trusts a successful publish job for a beta tag when assets are ambiguous", async () => {
		let dispatched = false;
		const decision = await recoverTuiRelease({
			...base,
			tag: "v0.7.8-beta.1",
			fetchImpl: route({
				runs: ordinaryListedRun,
				jobs: {
					jobs: [
						job("Resolve release metadata", "completed", "success", 1),
						job("Release binary: linux-x64", "completed", "success", 2),
						job("Publish GitHub release", "completed", "success", 3),
					],
				},
				release: { status: 200, assets: ["musepi-linux-x64"] },
				onDispatch: () => {
					dispatched = true;
				},
			}),
		});
		expect(decision.action).toBe("skip");
		expect(dispatched).toBe(false);
	});
});
