/**
 * Publish standalone TUI binaries when a `v*` tag is pushed onto a commit
 * already on main.
 *
 * `scripts/release.ts` pushes the version-bump commit and its tag together.
 * That main push is the release run: `ci.yml` sees the tag on HEAD and
 * `release_github` uploads the binaries. A tag pushed later does not push
 * main again, so that workflow never starts. Dispatching `workflow_dispatch`
 * on the tag makes the same workflow treat the ref as a release and run
 * `release_gate` before uploading.
 *
 * A completed ordinary main CI run is NOT the publisher, even when it
 * succeeded: its release jobs were skipped and it uploaded nothing. While a
 * CI run for the commit is in flight — metadata unresolved, a release binary
 * building, the gate running, the publish job uploading — the recovery waits
 * for it to settle instead of dispatching a second publisher, then looks at
 * the release again. Only these outcomes skip without dispatching:
 *
 * 1. the GitHub release for the tag already carries TUI binary assets
 *    (beta tags share the unversioned `channel-beta` release, so assets
 *    there cannot be attributed to one tag and never count as proof);
 * 2. a finished run's publish job failed (re-run that run, not a new one);
 * 3. when the asset lookup itself failed, a finished run's publish job
 *    succeeded — a started release job alone proves nothing once the run
 *    is over and the assets still cannot be confirmed.
 *
 * Job-log text is never proof: a job log prints the step script, so the
 * metadata step's own `echo "HEAD carries release tag ..."` line appears
 * in ordinary runs that resolved `is-release=false`. Trusting that
 * substring classified the ordinary 0.8.1 main run as the publisher and
 * the terminal binaries were never dispatched.
 *
 * When neither the assets nor a started release job prove publishing,
 * dispatch CI on the tag (conservative recovery). Dispatching again is
 * safe when the assets are absent: `release_github` adds them to the
 * existing release without replacing its notes.
 */

interface WorkflowJob {
	id: number;
	name: string;
	status: string;
	conclusion: string | null;
}

interface WorkflowRun {
	id: number;
	name: string;
	event: string;
	status: string;
	html_url: string;
	jobs: WorkflowJob[];
}

export interface RecoveryDecision {
	action: "dispatch" | "skip" | "wait";
	reason: string;
}

/**
 * What the GitHub release for this tag already carries, looked up live:
 * `published` only when at least one TUI binary asset is present (GUI
 * assets such as `MusePi-<version>-*.dmg` never match), `absent` when the
 * release does not exist or carries no TUI binaries, `unknown` when the
 * lookup failed or cannot attribute shared beta-channel assets to this tag.
 */
export type TuiReleaseAssetEvidence =
	| { status: "published"; assets: string[] }
	| { status: "absent" }
	| { status: "unknown"; detail: string };

const PUBLISH_JOB = "Publish GitHub release";
const METADATA_JOB = "Resolve release metadata";
const GATE_JOB = "Release validation gate";
const BINARY_PREFIX = "Release binary:";

/**
 * Standalone TUI binary asset names. Keep in sync with the targets in
 * `scripts/ci-release-build-binaries.ts` and the `release_github` upload
 * list in `ci.yml`; the browser-relay zip and `SHA256SUMS.txt` ride along
 * in the same job but a lone checksum file does not prove binaries shipped.
 */
const TUI_BINARY_ASSETS = new Set([
	"musepi-darwin-arm64",
	"musepi-linux-x64",
	"musepi-linux-arm64",
	"musepi-linux-musl-x64",
	"musepi-linux-musl-arm64",
	"musepi-windows-x64.exe",
]);

export function isTuiBinaryAsset(name: string): boolean {
	return TUI_BINARY_ASSETS.has(name);
}

/** Release the TUI assets upload to: beta tags share `channel-beta` (see `release_github` in `ci.yml`). */
export function tuiAssetReleaseTag(tag: string): string {
	return tag.includes("-beta.") ? "channel-beta" : tag;
}

type RunClass = "published-job" | "publishing" | "publish-failed" | "release-attempt" | "not-release" | "unknown";

function binaryJobs(run: WorkflowRun): WorkflowJob[] {
	return run.jobs.filter(job => job.name.startsWith(BINARY_PREFIX));
}

function jobStarted(job: WorkflowJob | undefined, conclusions: readonly string[]): boolean {
	return (
		job !== undefined &&
		(job.status === "in_progress" || (job.conclusion !== null && conclusions.includes(job.conclusion)))
	);
}

/**
 * Release jobs only start when `release_metadata` resolved `is-release=true`
 * (`release_binary`, `release_binary_darwin` and `release_gate` in `ci.yml`
 * all switch on it), so a started binary or gate job — unlike log text —
 * proves this run took the release path.
 */
function releaseJobsStarted(run: WorkflowRun): boolean {
	if (
		jobStarted(
			run.jobs.find(job => job.name === GATE_JOB),
			["success", "failure", "cancelled"],
		)
	)
		return true;
	return binaryJobs(run).some(job => jobStarted(job, ["success", "failure", "cancelled"]));
}

function classifyRun(run: WorkflowRun): RunClass {
	const publish = run.jobs.find(job => job.name === PUBLISH_JOB);
	if (publish?.conclusion === "success") return "published-job";
	if (publish?.status === "in_progress") return "publishing";
	if (publish?.conclusion === "failure") return "publish-failed";
	if (releaseJobsStarted(run)) return "release-attempt";

	if (run.status !== "completed") {
		// No release job has started yet. Once metadata completed and every
		// binary job settled as skipped, `is-release=false` is settled too
		// (the binary jobs switch on the same output), so this run will
		// never publish and there is no reason to wait for its test fan-out.
		const metadata = run.jobs.find(job => job.name === METADATA_JOB);
		const binaries = binaryJobs(run);
		const settledNotRelease =
			metadata?.status === "completed" && binaries.length > 0 && binaries.every(job => job.conclusion === "skipped");
		return settledNotRelease ? "not-release" : "unknown";
	}
	return "not-release";
}

export function decideTuiReleaseRecovery(
	runs: readonly WorkflowRun[],
	evidence: TuiReleaseAssetEvidence = { status: "unknown", detail: "asset lookup not run" },
): RecoveryDecision {
	const relevant = runs.filter(run => run.name === "CI" && run.event !== "pull_request");
	const classified = relevant.map(run => ({ run, kind: classifyRun(run) }));

	if (evidence.status === "published") {
		return {
			action: "skip",
			reason:
				`The GitHub release already carries the TUI assets (${evidence.assets.join(", ")}), ` +
				"so dispatching CI again would publish the same binaries twice.",
		};
	}
	const failed = classified.find(item => item.kind === "publish-failed");
	if (failed) {
		return {
			action: "skip",
			reason:
				`CI run ${failed.run.id} failed while publishing the TUI assets. ` +
				`Re-run that workflow instead of starting another: ${failed.run.html_url}`,
		};
	}
	// An in-flight run may still publish these assets: a release binary is
	// building, the gate is running, the upload is underway, or the metadata
	// has not resolved yet. Wait for it to settle and look again — a run that
	// ends without the assets (failed test, skipped release jobs, a tag moved
	// under it) must not leave the tag unpublished. That wait is bounded only
	// by the workflow job's own timeout, not by a fixed deadline that a normal
	// CI run outlives.
	const inflight = classified.find(
		item =>
			item.run.status !== "completed" &&
			(item.kind === "publishing" || item.kind === "release-attempt" || item.kind === "unknown"),
	);
	if (inflight) {
		return {
			action: "wait",
			reason:
				`CI run ${inflight.run.id} is still in progress and may publish the TUI assets; ` +
				`waiting for it to finish before deciding: ${inflight.run.html_url}`,
		};
	}
	if (evidence.status === "absent") {
		// The assets themselves are missing, so a finished run claiming to
		// have published proves nothing — dispatch recovers it.
		return {
			action: "dispatch",
			reason:
				"No TUI binary assets are on the GitHub release for this tag and no CI run for this commit " +
				"is still in progress. Dispatching CI on the tag.",
		};
	}
	// Asset lookup failed: fall back to what the finished runs' release jobs
	// prove, and dispatch conservatively when nothing proves publishing.
	const published = classified.find(item => item.kind === "published-job");
	if (published) {
		return {
			action: "skip",
			reason: `CI run ${published.run.id} already published the TUI assets: ${published.run.html_url}`,
		};
	}
	return {
		action: "dispatch",
		reason:
			`Could not verify published TUI assets (${evidence.detail}) and no finished CI run for this commit ` +
			"proved it published them. Dispatching CI on the tag.",
	};
}

export function isRecoverableReleaseTag(tag: string): boolean {
	return /^v\d/.test(tag);
}

/** True when every commit on the tag is already on the base branch. */
export function commitIsReachableFromBase(compare: { status?: string; ahead_by?: number }): boolean {
	if (typeof compare.ahead_by === "number") return compare.ahead_by === 0;
	return compare.status === "behind" || compare.status === "identical";
}

interface RecoverOptions {
	sha: string;
	tag: string;
	repository: string;
	token: string;
	/** Branch the tagged commit must already be on. Defaults to `main`. */
	baseRef?: string;
	fetchImpl?: typeof fetch;
	/**
	 * Safety cap on the whole wait, NOT a decision deadline. While a CI run for
	 * the commit is in flight the recovery keeps polling, because that run may
	 * still publish (or fail before publishing). The default outlasts the
	 * longest CI run; the workflow job's `timeout-minutes` sits just above it
	 * so the job ends first. A fixed 20-minute cap once stopped the wait in the
	 * middle of a normal CI run that then skipped publishing entirely (v0.8.2).
	 */
	timeoutMs?: number;
	/** Pause between polls. One minute stays far inside the API rate limit for a multi-hour wait. */
	pollIntervalMs?: number;
	/** How long to wait when the API lists no CI run, so an atomic release push is not dispatched twice. */
	emptyRunGraceMs?: number;
	sleepImpl?: (ms: number) => Promise<void>;
	nowImpl?: () => number;
}

/**
 * Look up the TUI assets on this tag's GitHub release. Never throws: a
 * failed lookup is `unknown` evidence, which the decision treats
 * conservatively instead of aborting the recovery.
 */
async function fetchTuiReleaseAssetEvidence({
	repository,
	tag,
	headers,
	fetchImpl,
}: {
	repository: string;
	tag: string;
	headers: Record<string, string>;
	fetchImpl: typeof fetch;
}): Promise<TuiReleaseAssetEvidence> {
	const assetTag = tuiAssetReleaseTag(tag);
	const isBetaChannel = assetTag !== tag;
	try {
		const response = await fetchImpl(
			`https://api.github.com/repos/${repository}/releases/tags/${encodeURIComponent(assetTag)}`,
			{
				headers,
			},
		);
		if (response.status === 404) return { status: "absent" };
		if (!response.ok) {
			return { status: "unknown", detail: `release lookup for ${assetTag} failed with HTTP ${response.status}` };
		}
		const payload = (await response.json()) as { assets?: unknown };
		if (!Array.isArray(payload.assets)) {
			return { status: "unknown", detail: `release lookup for ${assetTag} returned no asset list` };
		}
		const names: string[] = [];
		for (const asset of payload.assets) {
			if (typeof asset !== "object" || asset === null || !("name" in asset) || typeof asset.name !== "string") {
				return { status: "unknown", detail: `release lookup for ${assetTag} returned a malformed asset entry` };
			}
			names.push(asset.name);
		}
		const binaries = names.filter(isTuiBinaryAsset);
		if (binaries.length === 0) return { status: "absent" };
		if (isBetaChannel) {
			// Every beta overwrites the same unversioned names on channel-beta,
			// so assets there may belong to an earlier beta, not this tag.
			return {
				status: "unknown",
				detail: `assets on the shared channel-beta release cannot be attributed to ${tag}`,
			};
		}
		return { status: "published", assets: binaries };
	} catch (error) {
		return {
			status: "unknown",
			detail: error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300),
		};
	}
}

async function readPages<T>(
	fetchImpl: typeof fetch,
	url: string,
	key: string,
	headers: Record<string, string>,
	label: string,
): Promise<T[]> {
	const items: T[] = [];
	for (let page = 1; page <= 5; page++) {
		const joiner = url.includes("?") ? "&" : "?";
		const response = await fetchImpl(`${url}${joiner}page=${page}&per_page=100`, { headers });
		const payload = await readJson<Record<string, T[] | undefined>>(response, label);
		const batch = payload[key] ?? [];
		items.push(...batch);
		if (batch.length < 100) break;
	}
	return items;
}

async function readJson<T>(response: Response, label: string): Promise<T> {
	if (!response.ok) {
		const body = await response.text();
		throw new Error(`${label} failed with HTTP ${response.status}: ${body.slice(0, 300)}`);
	}
	return (await response.json()) as T;
}

export async function recoverTuiRelease({
	sha,
	tag,
	repository,
	token,
	baseRef = "main",
	fetchImpl = fetch,
	timeoutMs = 330 * 60_000,
	pollIntervalMs = 60_000,
	emptyRunGraceMs = 2 * 60_000,
	sleepImpl = Bun.sleep,
	nowImpl = Date.now,
}: RecoverOptions): Promise<RecoveryDecision> {
	if (!isRecoverableReleaseTag(tag)) {
		const decision: RecoveryDecision = {
			action: "skip",
			reason: `Tag ${tag} is not a v<version> release tag, so CI would not publish TUI assets from it.`,
		};
		console.log(decision.reason);
		return decision;
	}

	const headers = {
		Accept: "application/vnd.github+json",
		Authorization: `Bearer ${token}`,
		"X-GitHub-Api-Version": "2022-11-28",
	};
	const started = nowImpl();
	const deadline = started + timeoutMs;
	const compareResponse = await fetchImpl(
		`https://api.github.com/repos/${repository}/compare/${encodeURIComponent(baseRef)}...${encodeURIComponent(sha)}`,
		{ headers },
	);
	const compare = await readJson<{ status?: string; ahead_by?: number }>(compareResponse, "Commit ancestry lookup");
	if (!commitIsReachableFromBase(compare)) {
		const decision: RecoveryDecision = {
			action: "skip",
			reason:
				`Commit ${sha} is not reachable from ${baseRef} ` +
				`(${compare.status ?? "unknown"}, ${compare.ahead_by ?? "?"} commits ahead), ` +
				"so this tag is not published as a release.",
		};
		console.log(decision.reason);
		return decision;
	}

	for (;;) {
		const listed = await readPages<Omit<WorkflowRun, "jobs">>(
			fetchImpl,
			`https://api.github.com/repos/${repository}/actions/runs?head_sha=${encodeURIComponent(sha)}`,
			"workflow_runs",
			headers,
			"GitHub Actions lookup",
		);
		const runs: WorkflowRun[] = [];
		for (const run of listed) {
			if (run.name !== "CI" || run.event === "pull_request") continue;
			const jobs = await readPages<WorkflowJob>(
				fetchImpl,
				`https://api.github.com/repos/${repository}/actions/runs/${run.id}/jobs`,
				"jobs",
				headers,
				`Job lookup for CI run ${run.id}`,
			);
			runs.push({ ...run, jobs });
		}

		const evidence = await fetchTuiReleaseAssetEvidence({ repository, tag, headers, fetchImpl });
		if (evidence.status === "unknown") {
			console.log(
				`TUI release asset lookup unavailable: ${evidence.detail}. Falling back to CI run job conclusions.`,
			);
		}
		const decision = decideTuiReleaseRecovery(runs, evidence);
		console.log(decision.reason);
		if (decision.action === "dispatch" && runs.length === 0 && nowImpl() < started + emptyRunGraceMs) {
			if (nowImpl() >= deadline) {
				console.log("No CI run is listed yet. Not dispatching, so an atomic release push is not published twice.");
				return { action: "skip", reason: decision.reason };
			}
			console.log(
				"No CI run is listed yet. Waiting before dispatching so an atomic release push is not published twice.",
			);
			await sleepImpl(pollIntervalMs);
			continue;
		}
		if (decision.action === "dispatch") {
			const response = await fetchImpl(
				`https://api.github.com/repos/${repository}/actions/workflows/ci.yml/dispatches`,
				{
					method: "POST",
					headers: { ...headers, "Content-Type": "application/json" },
					body: JSON.stringify({ ref: tag }),
				},
			);
			if (response.status !== 204) {
				const body = await response.text();
				throw new Error(`Dispatching CI on ${tag} failed with HTTP ${response.status}: ${body.slice(0, 300)}`);
			}
			return decision;
		}
		if (decision.action === "skip") return decision;
		// `wait`: a CI run for this commit is still in flight. Keep polling
		// until it settles; only the safety cap below ends the wait, and then
		// without dispatching, so an in-flight release is not published twice.
		if (nowImpl() >= deadline) {
			console.log("Timed out waiting for the in-flight CI run; not dispatching, so it is not published twice.");
			return { action: "skip", reason: decision.reason };
		}
		await sleepImpl(pollIntervalMs);
	}
}

if (import.meta.main) {
	const sha = process.argv[2] ?? Bun.env.GITHUB_SHA;
	const tag = process.argv[3] ?? Bun.env.GITHUB_REF_NAME;
	const repository = Bun.env.GITHUB_REPOSITORY;
	const token = Bun.env.GH_TOKEN ?? Bun.env.GITHUB_TOKEN;
	const baseRef = Bun.env.RECOVER_BASE_REF || "main";
	if (!sha || !tag || !repository || !token) {
		throw new Error(
			"Usage: GH_TOKEN=<token> GITHUB_REPOSITORY=<owner/repo> bun scripts/ci-tui-release-recover.ts <sha> <tag>",
		);
	}
	await recoverTuiRelease({ sha, tag, repository, token, baseRef });
}
