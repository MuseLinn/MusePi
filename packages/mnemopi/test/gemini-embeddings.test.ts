import { afterEach, describe, expect, it, vi } from "bun:test";
import "./setup";
import { apiEmbeddingsAvailable, embeddingApiKey, embeddingDim, isApiEmbeddingModel } from "@musepi/pi-mnemopi/config";
import {
	available,
	embed,
	embeddingDimFor,
	embedQuery,
	getEmbeddingApiCallCountForTests,
	resetEmbeddingProviderForTests,
} from "@musepi/pi-mnemopi/core/embeddings";
import {
	buildGeminiBatchEmbedRequests,
	embedViaGeminiApi,
	isGeminiEmbeddingModel,
} from "@musepi/pi-mnemopi/core/gemini-embeddings";
import { withMnemopiRuntimeOptions } from "@musepi/pi-mnemopi/core/runtime-options";

const TEST_KEY = "AIzaSyTestGeminiEmbedKey1234567890abcdef";
const origGeminiKey = process.env.GEMINI_API_KEY;
const origGoogleKey = process.env.GOOGLE_API_KEY;
const origEmbedModel = process.env.MNEMOPI_EMBEDDING_MODEL;
const origEmbedKey = process.env.MNEMOPI_EMBEDDING_API_KEY;
const origEmbedUrl = process.env.MNEMOPI_EMBEDDING_API_URL;
const origGeminiUrl = process.env.GOOGLE_GEMINI_BASE_URL;

afterEach(() => {
	vi.restoreAllMocks();
	resetEmbeddingProviderForTests();
	const restore = (name: string, val: string | undefined): void => {
		if (val === undefined) delete process.env[name];
		else process.env[name] = val;
	};
	restore("GEMINI_API_KEY", origGeminiKey);
	restore("GOOGLE_API_KEY", origGoogleKey);
	restore("MNEMOPI_EMBEDDING_MODEL", origEmbedModel);
	restore("MNEMOPI_EMBEDDING_API_KEY", origEmbedKey);
	restore("MNEMOPI_EMBEDDING_API_URL", origEmbedUrl);
	restore("GOOGLE_GEMINI_BASE_URL", origGeminiUrl);
});

describe("gemini-embeddings", () => {
	it("recognizes current Gemini embedding ids and rejects deprecated or unrelated ids", () => {
		expect(isGeminiEmbeddingModel("gemini-embedding-2")).toBe(true);
		expect(isGeminiEmbeddingModel("google/gemini-embedding-2")).toBe(true);
		expect(isGeminiEmbeddingModel("gemini-embedding-001")).toBe(true);
		expect(isGeminiEmbeddingModel("google/gemini-embedding-001")).toBe(true);
		expect(isGeminiEmbeddingModel("text-embedding-004")).toBe(false);
		expect(isGeminiEmbeddingModel("embedding-001")).toBe(false);
		expect(isGeminiEmbeddingModel("openai/text-embedding-3-small")).toBe(false);
	});

	it("formats gemini-embedding-2 retrieval prompts without taskType and sends one request per text", () => {
		const docs = buildGeminiBatchEmbedRequests({
			model: "google/gemini-embedding-2",
			texts: ["doc one", "doc two"],
			kind: "document",
			outputDimensionality: 1536,
		});
		expect(docs).toEqual([
			{
				model: "models/gemini-embedding-2",
				content: { parts: [{ text: "title: none | text: doc one" }] },
				outputDimensionality: 1536,
			},
			{
				model: "models/gemini-embedding-2",
				content: { parts: [{ text: "title: none | text: doc two" }] },
				outputDimensionality: 1536,
			},
		]);

		const queries = buildGeminiBatchEmbedRequests({
			model: "gemini-embedding-2",
			texts: ["how to rotate keys?"],
			kind: "query",
			outputDimensionality: 768,
		});
		expect(queries).toEqual([
			{
				model: "models/gemini-embedding-2",
				content: { parts: [{ text: "task: search result | query: how to rotate keys?" }] },
				outputDimensionality: 768,
			},
		]);
	});

	it("sets taskType on gemini-embedding-001 requests", () => {
		const docs = buildGeminiBatchEmbedRequests({
			model: "gemini-embedding-001",
			texts: ["hello"],
			kind: "document",
			outputDimensionality: 1536,
		});
		expect(docs[0]).toEqual({
			model: "models/gemini-embedding-001",
			content: { parts: [{ text: "hello" }] },
			taskType: "RETRIEVAL_DOCUMENT",
			outputDimensionality: 1536,
		});

		const queries = buildGeminiBatchEmbedRequests({
			model: "gemini-embedding-001",
			texts: ["world"],
			kind: "query",
			outputDimensionality: 1536,
		});
		expect(queries[0]).toEqual({
			model: "models/gemini-embedding-001",
			content: { parts: [{ text: "world" }] },
			taskType: "RETRIEVAL_QUERY",
			outputDimensionality: 1536,
		});
	});

	it("chunks batches at 100 items, authenticates via header, and preserves gemini-embedding-2 vectors", async () => {
		const recorded: Array<{ url: string; headers: Headers; count: number }> = [];
		const texts = Array.from({ length: 105 }, (_, i) => `item-${i}`);
		const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
			const parsed = JSON.parse(String(init?.body ?? "{}")) as { requests: unknown[] };
			recorded.push({
				url: input.toString(),
				headers: new Headers(init?.headers),
				count: parsed.requests.length,
			});
			return new Response(
				JSON.stringify({
					embeddings: parsed.requests.map((_, idx) => ({ values: [idx, 0.5] })),
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		}) as unknown as typeof fetch;

		const vectors = await embedViaGeminiApi({
			model: "gemini-embedding-2",
			texts,
			kind: "document",
			outputDimensionality: 1536,
			apiKey: TEST_KEY,
			fetchImpl,
		});

		expect(recorded).toHaveLength(2);
		expect(recorded[0]!.count).toBe(100);
		expect(recorded[1]!.count).toBe(5);
		expect(recorded[0]!.url).toBe(
			"https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-2:batchEmbedContents",
		);
		expect(recorded[0]!.url).not.toContain("key=");
		expect(recorded[0]!.headers.get("x-goog-api-key")).toBe(TEST_KEY);
		expect(vectors).toHaveLength(105);
		expect(Array.from(vectors![0]!)).toEqual([0, 0.5]);
		expect(Array.from(vectors![104]!)).toEqual([4, 0.5]);
	});

	it("L2-normalizes truncated gemini-embedding-001 vectors and degrades to null on HTTP 500", async () => {
		const vectors = await embedViaGeminiApi({
			model: "gemini-embedding-001",
			texts: ["norm-me"],
			kind: "document",
			outputDimensionality: 1536,
			apiKey: TEST_KEY,
			fetchImpl: (async () =>
				new Response(JSON.stringify({ embeddings: [{ values: [3, 4] }] }), {
					status: 200,
					headers: { "content-type": "application/json" },
				})) as unknown as typeof fetch,
		});

		expect(vectors).toHaveLength(1);
		expect(vectors![0]![0]).toBeCloseTo(0.6, 5);
		expect(vectors![0]![1]).toBeCloseTo(0.8, 5);

		const failed = await embedViaGeminiApi({
			model: "gemini-embedding-2",
			texts: ["fail"],
			kind: "document",
			outputDimensionality: 1536,
			apiKey: TEST_KEY,
			fetchImpl: (async () => new Response("server error", { status: 500 })) as unknown as typeof fetch,
		});
		expect(failed).toBeNull();
	});

	it("wires config helpers and end-to-end embed()/embedQuery() with GEMINI_API_KEY", async () => {
		const env = {
			MNEMOPI_EMBEDDING_MODEL: "gemini-embedding-2",
			GEMINI_API_KEY: TEST_KEY,
		};
		expect(isApiEmbeddingModel("gemini-embedding-2", env)).toBe(true);
		expect(embeddingApiKey(env)).toBe(TEST_KEY);
		expect(embeddingDim(env)).toBe(1536);
		expect(embeddingDimFor("gemini-embedding-2")).toBe(1536);
		expect(apiEmbeddingsAvailable(env)).toBe(true);
		expect(apiEmbeddingsAvailable({ MNEMOPI_EMBEDDING_MODEL: "gemini-embedding-2" })).toBe(false);

		const capturedTexts: string[] = [];
		vi.spyOn(globalThis, "fetch").mockImplementation((async (_input: string | URL | Request, init?: RequestInit) => {
			const parsed = JSON.parse(String(init?.body ?? "{}")) as {
				requests: Array<{ content: { parts: Array<{ text: string }> } }>;
			};
			for (const req of parsed.requests) {
				capturedTexts.push(req.content.parts[0]?.text ?? "");
			}
			return new Response(
				JSON.stringify({
					embeddings: parsed.requests.map(() => ({ values: [1, 0, 0] })),
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		}) as unknown as typeof fetch);

		await withMnemopiRuntimeOptions(
			{
				embeddings: {
					model: "gemini-embedding-2",
					apiKey: TEST_KEY,
				},
			},
			async () => {
				expect(await available()).toBe(true);
				const docVecs = await embed(["stored memory note"]);
				const qVec = await embedQuery("find my memory");
				expect(docVecs).toHaveLength(1);
				expect(qVec).not.toBeNull();
				expect(getEmbeddingApiCallCountForTests()).toBe(2);
			},
		);

		expect(capturedTexts).toEqual([
			"title: none | text: stored memory note",
			"task: search result | query: find my memory",
		]);
	});
});
