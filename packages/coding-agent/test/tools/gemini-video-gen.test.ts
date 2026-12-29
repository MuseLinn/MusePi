import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { AsyncJobManager } from "@musepi/pi-coding-agent/async";
import type { CustomToolContext } from "@musepi/pi-coding-agent/extensibility/custom-tools";
import {
	DEFAULT_GEMINI_VIDEO_MODEL,
	executeGeminiVideoGen,
	extractVideoFromInteraction,
	normalizeAndValidateGeminiVideoParams,
	sanitizeGeminiError,
} from "@musepi/pi-coding-agent/tools/gemini-video-gen";
import { generateVideoTool } from "@musepi/pi-coding-agent/tools/generate-video";
import { candidateVideoProviders } from "@musepi/pi-coding-agent/tools/video-providers";

interface CapturedJob {
	label: string;
	type: string;
	run: (ctx: {
		jobId: string;
		signal?: AbortSignal;
		reportProgress: (text: string, details?: Record<string, unknown>) => Promise<void>;
	}) => Promise<string>;
	progressUpdates: Array<{ text: string; details?: Record<string, unknown> }>;
}

function createFakeJobManager(): { manager: AsyncJobManager; jobs: CapturedJob[] } {
	const jobs: CapturedJob[] = [];
	const manager = {
		register: ((type: string, label: string, run: CapturedJob["run"]) => {
			jobs.push({ type, label, run, progressUpdates: [] });
			return `job-${jobs.length}`;
		}) as unknown as AsyncJobManager["register"],
	} as AsyncJobManager;
	return { manager, jobs };
}

interface RecordedRequest {
	url: string;
	method: string;
	headers: Headers;
	bodyText: string | null;
}

const TEST_API_KEY = "AIzaSyTestSecretKeyValue1234567890abcdef";
const VIDEO_BYTES = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);

let tempDir = "";
const origGeminiKey = Bun.env.GEMINI_API_KEY;
const origGoogleKey = Bun.env.GOOGLE_API_KEY;
const origAgnesKey = Bun.env.AGNES_API_KEY;
const origAgnesGlobalKey = Bun.env.AGNES_GLOBAL_API_KEY;
const origBaseUrl = Bun.env.GOOGLE_GEMINI_BASE_URL;

beforeEach(async () => {
	tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-gemini-video-"));
	delete Bun.env.GEMINI_API_KEY;
	delete Bun.env.GOOGLE_API_KEY;
	delete Bun.env.AGNES_API_KEY;
	delete Bun.env.AGNES_GLOBAL_API_KEY;
	delete Bun.env.GOOGLE_GEMINI_BASE_URL;
});

afterEach(async () => {
	if (origGeminiKey === undefined) delete Bun.env.GEMINI_API_KEY;
	else Bun.env.GEMINI_API_KEY = origGeminiKey;
	if (origGoogleKey === undefined) delete Bun.env.GOOGLE_API_KEY;
	else Bun.env.GOOGLE_API_KEY = origGoogleKey;
	if (origAgnesKey === undefined) delete Bun.env.AGNES_API_KEY;
	else Bun.env.AGNES_API_KEY = origAgnesKey;
	if (origAgnesGlobalKey === undefined) delete Bun.env.AGNES_GLOBAL_API_KEY;
	else Bun.env.AGNES_GLOBAL_API_KEY = origAgnesGlobalKey;
	if (origBaseUrl === undefined) delete Bun.env.GOOGLE_GEMINI_BASE_URL;
	else Bun.env.GOOGLE_GEMINI_BASE_URL = origBaseUrl;
	if (tempDir) {
		await fs.rm(tempDir, { recursive: true, force: true });
		tempDir = "";
	}
});

function createContext(overrides: {
	manager?: AsyncJobManager;
	fetch?: typeof fetch;
	keys?: Record<string, string | undefined>;
	modelProvider?: string;
	artifactsDir?: string | null;
	cwd?: string;
}): CustomToolContext {
	const keys = overrides.keys ?? { gemini: TEST_API_KEY };
	return {
		sessionManager: {
			getSessionId: () => "session-gemini-video",
			getCwd: () => overrides.cwd ?? tempDir,
			getArtifactsDir: () => (overrides.artifactsDir === undefined ? tempDir : overrides.artifactsDir),
			getAdditionalDirectories: () => [],
		} as unknown as CustomToolContext["sessionManager"],
		modelRegistry: {
			getApiKeyForProvider: async (provider: string) => keys[provider],
			resolver: (provider: string) => async () => keys[provider],
		} as unknown as CustomToolContext["modelRegistry"],
		model: overrides.modelProvider
			? ({ provider: overrides.modelProvider, id: "gemini-helium" } as CustomToolContext["model"])
			: undefined,
		settings: {
			get: (key: string) => {
				if (key === "providers.videoOrder") return [];
				if (key === "providers.videoModels") return {};
				if (key === "providers.customMedia") return [];
				if (key === "tools.approvalMode") return "review";
				return undefined;
			},
		} as unknown as CustomToolContext["settings"],
		isIdle: () => true,
		hasQueuedMessages: () => false,
		abort: () => {},
		asyncJobManager: overrides.manager,
		agentId: "Main",
		fetch: overrides.fetch,
	};
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json", ...headers },
	});
}

async function recordRequest(input: string | URL | Request, init?: RequestInit): Promise<RecordedRequest> {
	const url = input.toString();
	const method = (init?.method ?? "GET").toUpperCase();
	const headers = new Headers(init?.headers);
	const bodyText = typeof init?.body === "string" ? init.body : null;
	return { url, method, headers, bodyText };
}

describe("gemini-video-gen", () => {
	it("runs text-to-video synchronously, polls, downloads with header auth, and saves locally", async () => {
		const recorded: RecordedRequest[] = [];
		let pollCount = 0;

		const fetchMock = (async (input: string | URL | Request, init?: RequestInit) => {
			const req = await recordRequest(input, init);
			recorded.push(req);

			if (req.method === "POST" && req.url.endsWith("/v1beta/interactions")) {
				return jsonResponse({ id: "v1_omni_1", status: "in_progress" });
			}
			if (req.method === "GET" && req.url.endsWith("/v1beta/interactions/v1_omni_1")) {
				pollCount++;
				if (pollCount === 1) {
					return jsonResponse({ id: "v1_omni_1", status: "in_progress" });
				}
				return jsonResponse({
					id: "v1_omni_1",
					status: "completed",
					steps: [
						{
							type: "model_output",
							content: [
								{
									type: "video",
									mime_type: "video/mp4",
									uri: "https://generativelanguage.googleapis.com/v1beta/files/out123:download?alt=media",
								},
							],
						},
					],
				});
			}
			if (req.method === "GET" && req.url.includes("/files/out123:download")) {
				return new Response(VIDEO_BYTES, { status: 200, headers: { "Content-Type": "video/mp4" } });
			}
			return new Response("unexpected", { status: 404 });
		}) as typeof fetch;

		const result = await executeGeminiVideoGen(
			{
				prompt: "A drone gliding over misty bamboo mountains at dawn",
				aspect_ratio: "16:9",
				resolution: "1080p",
				duration_seconds: 12,
				wait: true,
			},
			createContext({ fetch: fetchMock }),
			{ pollIntervalMs: 0, filePollIntervalMs: 0 },
		);

		expect(result.isError).toBeUndefined();
		expect(result.details?.provider).toBe("gemini");
		expect(result.details?.model).toBe(DEFAULT_GEMINI_VIDEO_MODEL);
		expect(result.details?.status).toBe("completed");
		expect(result.details?.interactionId).toBe("v1_omni_1");
		expect(result.details?.size).toBe("1920x1080");
		expect(result.details?.durationSeconds).toBe(12);
		expect(result.details?.videoUrl?.startsWith("file://")).toBe(true);

		const savedPath = result.details?.videoPath ?? "";
		expect(savedPath).toBeTruthy();
		expect(fileURLToPath(result.details?.videoUrl ?? "")).toBe(savedPath);
		const written = new Uint8Array(await fs.readFile(savedPath));
		expect(written).toEqual(VIDEO_BYTES);

		const createReq = recorded[0]!;
		expect(createReq.headers.get("x-goog-api-key")).toBe(TEST_API_KEY);
		expect(createReq.url).not.toContain("key=");
		const createBody = JSON.parse(createReq.bodyText ?? "{}") as Record<string, unknown>;
		expect(createBody).toEqual({
			model: "gemini-omni-1.2-flash",
			input: [{ type: "text", text: "A drone gliding over misty bamboo mountains at dawn" }],
			store: true,
			background: true,
			response_format: {
				type: "video",
				delivery: "uri",
				aspect_ratio: "16:9",
				duration: "12s",
				resolution: "1080p",
			},
		});

		const downloadReq = recorded.find(r => r.url.includes("/files/out123:download"))!;
		expect(downloadReq.headers.get("x-goog-api-key")).toBe(TEST_API_KEY);
		expect(downloadReq.url).not.toContain("key=");
		expect(downloadReq.url).not.toContain(TEST_API_KEY);
	});

	it("backgrounds by default and reports videoUrl and interactionId on completion", async () => {
		const { manager, jobs } = createFakeJobManager();
		const fetchMock = (async (input: string | URL | Request, init?: RequestInit) => {
			const req = await recordRequest(input, init);
			if (req.method === "POST" && req.url.endsWith("/v1beta/interactions")) {
				return jsonResponse({ id: "v1_bg_1", status: "in_progress" });
			}
			if (req.method === "GET" && req.url.endsWith("/v1beta/interactions/v1_bg_1")) {
				return jsonResponse({
					id: "v1_bg_1",
					status: "completed",
					steps: [
						{
							type: "model_output",
							content: [
								{
									type: "video",
									mime_type: "video/mp4",
									uri: "https://generativelanguage.googleapis.com/files/bgfile99",
								},
							],
						},
					],
				});
			}
			if (req.method === "GET" && req.url.endsWith("/v1beta/files/bgfile99:download?alt=media")) {
				return new Response(VIDEO_BYTES, { status: 200, headers: { "Content-Type": "video/mp4" } });
			}
			return new Response("unexpected", { status: 404 });
		}) as typeof fetch;

		const initial = await executeGeminiVideoGen(
			{ prompt: "Ocean waves hitting basalt cliffs" },
			createContext({ manager, fetch: fetchMock }),
			{ pollIntervalMs: 0, filePollIntervalMs: 0 },
		);

		expect(initial.details?.status).toBe("queued");
		expect(initial.details?.provider).toBe("gemini");
		expect(initial.details?.interactionId).toBe("v1_bg_1");
		expect(initial.details?.async).toEqual({ state: "running", jobId: "job-1", type: "agnes-video" });
		expect(jobs).toHaveLength(1);
		expect(jobs[0]!.type).toBe("agnes-video");

		const job = jobs[0]!;
		const completionText = await job.run({
			jobId: "job-1",
			reportProgress: async (text, details) => {
				job.progressUpdates.push({ text, details });
			},
		});

		expect(completionText).toContain("Interaction ID: v1_bg_1");
		expect(job.progressUpdates).toHaveLength(1);
		const progressDetails = job.progressUpdates[0]!.details ?? {};
		expect(progressDetails.provider).toBe("gemini");
		expect(progressDetails.interactionId).toBe("v1_bg_1");
		expect(typeof progressDetails.videoUrl).toBe("string");
		expect(String(progressDetails.videoUrl).startsWith("file://")).toBe(true);
		expect(progressDetails.async).toEqual({ state: "completed", jobId: "job-1", type: "agnes-video" });
	});

	it("uploads local first/last frames via resumable Files API, polls PROCESSING->ACTIVE, and reuses URI for looping", async () => {
		const framePath = path.join(tempDir, "orb.png");
		await Bun.write(framePath, new Uint8Array([0x89, 0x50, 0x4e, 0x47]));

		const recorded: RecordedRequest[] = [];
		let uploadStarts = 0;
		let filePolls = 0;

		const fetchMock = (async (input: string | URL | Request, init?: RequestInit) => {
			const req = await recordRequest(input, init);
			recorded.push(req);

			if (req.method === "POST" && req.url.endsWith("/upload/v1beta/files")) {
				uploadStarts++;
				return new Response("", {
					status: 200,
					headers: { "x-goog-upload-url": "https://upload.example/resumable/1" },
				});
			}
			if (req.method === "POST" && req.url === "https://upload.example/resumable/1") {
				return jsonResponse({
					file: {
						name: "files/img001",
						uri: "https://generativelanguage.googleapis.com/v1beta/files/img001",
						mimeType: "image/png",
						state: "PROCESSING",
					},
				});
			}
			if (req.method === "GET" && req.url.endsWith("/v1beta/files/img001")) {
				filePolls++;
				return jsonResponse({
					name: "files/img001",
					uri: "https://generativelanguage.googleapis.com/v1beta/files/img001",
					mimeType: "image/png",
					state: "ACTIVE",
				});
			}
			if (req.method === "POST" && req.url.endsWith("/v1beta/interactions")) {
				return jsonResponse({
					id: "v1_loop_1",
					status: "completed",
					steps: [
						{
							type: "model_output",
							content: [
								{ type: "video", mime_type: "video/mp4", data: Buffer.from(VIDEO_BYTES).toString("base64") },
							],
						},
					],
				});
			}
			return new Response("unexpected", { status: 404 });
		}) as typeof fetch;

		const result = await executeGeminiVideoGen(
			{
				prompt: "A crystal orb rotating gently",
				first_frame: framePath,
				last_frame: framePath,
				duration_seconds: 8,
				wait: true,
			},
			createContext({ fetch: fetchMock }),
			{ pollIntervalMs: 0, filePollIntervalMs: 0 },
		);

		expect(result.details?.status).toBe("completed");
		expect(uploadStarts).toBe(1);
		expect(filePolls).toBe(1);

		const createReq = recorded.find(r => r.method === "POST" && r.url.endsWith("/v1beta/interactions"))!;
		const body = JSON.parse(createReq.bodyText ?? "{}") as { input: Array<Record<string, unknown>> };
		expect(body.input).toHaveLength(3);
		expect(body.input[0]).toEqual({
			type: "image",
			uri: "https://generativelanguage.googleapis.com/files/img001",
			mime_type: "image/png",
		});
		expect(body.input[1]).toEqual(body.input[0]);
		const promptText = String(body.input[2]?.text ?? "");
		expect(promptText).toContain("Use this image as both the starting frame and the final frame.");
		expect(promptText).not.toContain("<FIRST_FRAME>");
		expect(promptText).not.toContain("<LAST_FRAME>");
	});

	it("omits task when previous_interaction_id is set and omits aspect_ratio when task='extend'", async () => {
		const recordedBodies: Array<Record<string, unknown>> = [];
		const fetchMock = (async (input: string | URL | Request, init?: RequestInit) => {
			const req = await recordRequest(input, init);
			if (req.method === "POST" && req.url.endsWith("/v1beta/interactions")) {
				recordedBodies.push(JSON.parse(req.bodyText ?? "{}") as Record<string, unknown>);
				return jsonResponse({
					id: `v1_turn_${recordedBodies.length}`,
					status: "completed",
					steps: [
						{
							type: "model_output",
							content: [
								{ type: "video", mime_type: "video/mp4", data: Buffer.from(VIDEO_BYTES).toString("base64") },
							],
						},
					],
				});
			}
			return new Response("unexpected", { status: 404 });
		}) as typeof fetch;

		await executeGeminiVideoGen(
			{
				prompt: "Make it snow gently",
				previous_interaction_id: "v1_prev_1",
				task: "edit",
				wait: true,
			},
			createContext({ fetch: fetchMock }),
			{ pollIntervalMs: 0, filePollIntervalMs: 0 },
		);

		expect(recordedBodies[0]?.previous_interaction_id).toBe("v1_prev_1");
		expect(recordedBodies[0]?.generation_config).toBeUndefined();

		await executeGeminiVideoGen(
			{
				prompt: "The camera rises above the trees",
				extend_video: "https://generativelanguage.googleapis.com/files/srcvid1",
				task: "extend",
				duration_seconds: 6,
				wait: true,
			},
			createContext({ fetch: fetchMock }),
			{ pollIntervalMs: 0, filePollIntervalMs: 0 },
		);

		const extBody = recordedBodies[1]!;
		expect(extBody.generation_config).toEqual({ video_config: { task: "extend" } });
		expect((extBody.response_format as Record<string, unknown>).aspect_ratio).toBeUndefined();
		const extInput = extBody.input as Array<Record<string, unknown>>;
		expect(String(extInput[extInput.length - 1]?.text ?? "")).toContain("Extend this video.");
	});

	it("validates Gemini Omni constraints before any network call", () => {
		expect(normalizeAndValidateGeminiVideoParams({ prompt: "x", last_frame: "end.png" })).toMatchObject({
			ok: false,
		});

		expect(
			normalizeAndValidateGeminiVideoParams({
				prompt: "x",
				first_frame: "a.png",
				last_frame: "b.png",
				duration_seconds: 12,
			}),
		).toMatchObject({ ok: false });

		expect(
			normalizeAndValidateGeminiVideoParams({
				prompt: "x",
				extend_video: "files/v1",
				duration_seconds: 12,
			}),
		).toMatchObject({ ok: false });

		expect(
			normalizeAndValidateGeminiVideoParams({
				prompt: "x",
				reference_images: ["1", "2", "3", "4", "5", "6", "7"],
			}),
		).toMatchObject({ ok: false });

		expect(
			normalizeAndValidateGeminiVideoParams({
				prompt: "x",
				source_video: "files/src1",
				reference_videos: ["files/ref1"],
			}),
		).toMatchObject({ ok: false });

		expect(
			normalizeAndValidateGeminiVideoParams({
				prompt: "x",
				previous_interaction_id: "v1_abc",
				reference_videos: ["files/ref1"],
			}),
		).toMatchObject({ ok: false });

		expect(
			normalizeAndValidateGeminiVideoParams({
				prompt: "x",
				duration_seconds: 12,
				reference_videos: ["files/ref1", "files/ref2"],
			}),
		).toMatchObject({ ok: false });

		expect(
			normalizeAndValidateGeminiVideoParams({
				prompt: "x",
				extend_video: "files/v1",
				task: "extend",
				reference_images: ["files/i1"],
			}),
		).toMatchObject({ ok: false });
	});

	it("appends regional restriction note when completed video-input job returns no video", async () => {
		const fetchMock = (async () =>
			jsonResponse({
				id: "v1_empty",
				status: "completed",
				steps: [{ type: "model_output", content: [{ type: "text", text: "" }] }],
			})) as unknown as typeof fetch;

		await expect(
			executeGeminiVideoGen(
				{
					prompt: "Turn into watercolor",
					source_video: "https://generativelanguage.googleapis.com/files/srcvid2",
					wait: true,
				},
				createContext({ fetch: fetchMock }),
				{ pollIntervalMs: 0, filePollIntervalMs: 0 },
			),
		).rejects.toThrow("EEA, Switzerland, the United Kingdom");
	});

	it("redacts API keys and tokens in error messages", () => {
		const sanitized = sanitizeGeminiError(
			`Request failed for https://example.test/x?key=${TEST_API_KEY} with Bearer secret.tok`,
			TEST_API_KEY,
		);
		expect(sanitized).not.toContain(TEST_API_KEY);
		expect(sanitized).not.toContain("secret.tok");
		expect(sanitized).toContain("[REDACTED");
	});

	it("supports nested REST step wrapper in extractVideoFromInteraction", () => {
		const video = extractVideoFromInteraction({
			steps: [
				{
					step: { type: "model_output" },
					content: [
						{ type: "video", mime_type: "video/webm", uri: "https://generativelanguage.googleapis.com/files/w1" },
					],
				},
			],
		});
		expect(video).toEqual({
			mimeType: "video/webm",
			uri: "https://generativelanguage.googleapis.com/files/w1",
			data: undefined,
		});
	});

	it("auto-routes generate_video to gemini when only Google/Gemini credentials exist", async () => {
		const candidates = candidateVideoProviders(undefined, "google");
		expect(candidates[0]).toBe("gemini");

		const fetchMock = (async () =>
			jsonResponse({
				id: "v1_auto_1",
				status: "completed",
				steps: [
					{
						type: "model_output",
						content: [
							{ type: "video", mime_type: "video/mp4", data: Buffer.from(VIDEO_BYTES).toString("base64") },
						],
					},
				],
			})) as unknown as typeof fetch;

		const result = await generateVideoTool.execute(
			"call-1",
			{ prompt: "A glowing lantern drifting down a river", wait: true },
			undefined,
			createContext({ keys: { google: TEST_API_KEY }, fetch: fetchMock }),
			undefined,
		);

		expect(result.details?.provider).toBe("gemini");
		expect(result.details?.model).toBe("gemini-omni-1.2-flash");
		expect(result.details?.status).toBe("completed");
		expect(result.details?.interactionId).toBe("v1_auto_1");
	});
});
