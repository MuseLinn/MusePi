import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
	BUILTIN_RUNTIME_MIRRORS,
	computeSha256Hex,
	DEFAULT_RUNTIME_MANIFEST,
	downloadWithMirrorFallback,
	isValidSha256Hex,
	type MirrorDownloadProgress,
	type MirrorFetch,
	normalizeMirrorUrl,
	raceRuntimeMirrors,
	readCustomMirrorUrl,
	readMirrorSelectionMode,
	resolveRuntimeMirrors,
	type RuntimeMirror,
	verifySha256Hex,
	writeCustomMirrorUrl,
	writeMirrorSelectionMode,
} from "../src/lib/runtime-mirrors";

GlobalRegistrator.register();

beforeEach(() => {
	localStorage.clear();
});

afterEach(() => {
	localStorage.clear();
});

describe("runtime-mirrors manifest & preference persistence", () => {
	it("exposes Alpine aarch64 manifest with global and China mirrors", () => {
		expect(DEFAULT_RUNTIME_MANIFEST.arch).toBe("aarch64");
		expect(DEFAULT_RUNTIME_MANIFEST.expectedBytes).toBeGreaterThanOrEqual(80 * 1024 * 1024);
		expect(DEFAULT_RUNTIME_MANIFEST.expectedBytes).toBeLessThanOrEqual(100 * 1024 * 1024);

		const ids = BUILTIN_RUNTIME_MIRRORS.map(m => m.id);
		expect(ids).toContain("github-releases");
		expect(ids).toContain("cloudflare-r2");
		expect(ids).toContain("tuna");
		expect(ids).toContain("aliyun");
		expect(ids).toContain("huawei");
	});

	it("validates custom mirror URLs and persists selection mode + custom mirror via storage-keys", () => {
		expect(normalizeMirrorUrl("https://mirror.example.com/rootfs.tar.gz")).toBe(
			"https://mirror.example.com/rootfs.tar.gz",
		);
		expect(normalizeMirrorUrl("ftp://mirror.example.com/rootfs.tar.gz")).toBeNull();
		expect(normalizeMirrorUrl("not-a-url")).toBeNull();

		expect(readMirrorSelectionMode()).toBe("auto");
		writeMirrorSelectionMode("china");
		expect(readMirrorSelectionMode()).toBe("china");

		const chinaOrdered = resolveRuntimeMirrors({ mode: "china" });
		expect(chinaOrdered[0]?.region).toBe("china");

		const globalOrdered = resolveRuntimeMirrors({ mode: "global" });
		expect(globalOrdered[0]?.region).toBe("global");

		expect(readCustomMirrorUrl()).toBeNull();
		const saved = writeCustomMirrorUrl("https://cdn.internal.local/musepi-alpine.tar.gz");
		expect(saved).toBe("https://cdn.internal.local/musepi-alpine.tar.gz");
		expect(readCustomMirrorUrl()).toBe("https://cdn.internal.local/musepi-alpine.tar.gz");

		const customOrdered = resolveRuntimeMirrors({ mode: "custom" });
		expect(customOrdered[0]?.id).toBe("custom");
		expect(customOrdered[0]?.url).toBe("https://cdn.internal.local/musepi-alpine.tar.gz");

		writeCustomMirrorUrl(null);
		expect(readCustomMirrorUrl()).toBeNull();
	});
});

describe("raceRuntimeMirrors", () => {
	const testMirrors: RuntimeMirror[] = [
		{
			id: "github-releases",
			labelKey: "shell.localRuntime.mirrorNameGithub",
			region: "global",
			url: "https://github.example.test/runtime.tar.gz",
			priority: 1,
		},
		{
			id: "tuna",
			labelKey: "shell.localRuntime.mirrorNameTuna",
			region: "china",
			url: "https://tuna.example.test/runtime.tar.gz",
			priority: 2,
		},
		{
			id: "aliyun",
			labelKey: "shell.localRuntime.mirrorNameAliyun",
			region: "china",
			url: "https://aliyun.example.test/runtime.tar.gz",
			priority: 3,
		},
	];

	it("races HEAD probes in parallel, ranks fastest reachable mirror first, and builds full fallback chain", async () => {
		const methods: string[] = [];
		const fakeFetch: MirrorFetch = async (input, init): Promise<Response> => {
			methods.push(init?.method ?? "GET");
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			if (url.includes("github.example.test")) {
				await Bun.sleep(45);
				return new Response(null, { status: 302 });
			}
			if (url.includes("tuna.example.test")) {
				await Bun.sleep(5);
				return new Response(null, { status: 200 });
			}
			throw new TypeError("ENETUNREACH");
		};

		const result = await raceRuntimeMirrors(testMirrors, { timeoutMs: 500, fetchImpl: fakeFetch });

		expect(methods.every(m => m === "HEAD")).toBe(true);
		expect(result.recommended?.mirror.id).toBe("tuna");
		expect(result.recommended?.ok).toBe(true);
		expect(result.ranked.map(r => r.mirror.id)).toEqual(["tuna", "github-releases", "aliyun"]);
		expect(result.ranked[1]?.ok).toBe(true);
		expect(result.ranked[2]?.ok).toBe(false);
		expect(result.fallbackChain.map(m => m.id)).toEqual(["tuna", "github-releases", "aliyun"]);
	});

	it("times out stalled mirrors and aborts cleanly on caller AbortSignal", async () => {
		const fakeFetch: MirrorFetch = (_input, init): Promise<Response> =>
			new Promise((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () => {
					reject(new DOMException("Aborted", "AbortError"));
				});
			});

		const timedOut = await raceRuntimeMirrors([testMirrors[0]!], { timeoutMs: 100, fetchImpl: fakeFetch });
		expect(timedOut.recommended).toBeNull();
		expect(timedOut.ranked[0]?.ok).toBe(false);
		expect(timedOut.ranked[0]?.error).toBe("timeout");

		const controller = new AbortController();
		controller.abort();
		const aborted = await raceRuntimeMirrors([testMirrors[0]!], {
			timeoutMs: 500,
			signal: controller.signal,
			fetchImpl: fakeFetch,
		});
		expect(aborted.recommended).toBeNull();
		expect(aborted.ranked[0]?.error).toBe("aborted");
	});

	it("uses nativeProbe results when provided (Android WebView CORS bypass)", async () => {
		const result = await raceRuntimeMirrors(testMirrors, {
			nativeProbe: async () => [
				{ id: "github-releases", url: testMirrors[0]!.url, ok: true, latencyMs: 190, statusCode: 302 },
				{ id: "tuna", url: testMirrors[1]!.url, ok: true, latencyMs: 28, statusCode: 200 },
				{ id: "aliyun", url: testMirrors[2]!.url, ok: false, error: "timeout" },
			],
		});

		expect(result.recommended?.mirror.id).toBe("tuna");
		expect(result.recommended?.latencyMs).toBe(28);
		expect(result.fallbackChain.map(m => m.id)).toEqual(["tuna", "github-releases", "aliyun"]);
	});

	it("uses mode: no-cors on default browser fetch and treats opaque responses as reachable", async () => {
		const originalFetch = globalThis.fetch;
		const seenModes: Array<RequestMode | undefined> = [];
		globalThis.fetch = Object.assign(
			async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
				seenModes.push(init?.mode);
				return { type: "opaque", ok: false, status: 0 } as unknown as Response;
			},
			{ preconnect: originalFetch.preconnect },
		);
		try {
			const result = await raceRuntimeMirrors([testMirrors[1]!], { timeoutMs: 500 });
			expect(seenModes).toEqual(["no-cors"]);
			expect(result.recommended?.mirror.id).toBe("tuna");
			expect(result.recommended?.ok).toBe(true);
			expect(typeof result.recommended?.latencyMs).toBe("number");
		} finally {
			globalThis.fetch = originalFetch;
		}
	});
});

describe("SHA-256 verification and downloadWithMirrorFallback", () => {
	it("computes and verifies SHA-256 hex digests via Web Crypto", async () => {
		const payload = new TextEncoder().encode("musepi-alpine-aarch64-rootfs");
		const hex = await computeSha256Hex(payload);
		expect(isValidSha256Hex(hex)).toBe(true);
		expect(isValidSha256Hex("not-hex")).toBe(false);
		expect(await verifySha256Hex(payload, hex)).toBe(true);
		expect(await verifySha256Hex(payload, hex.toUpperCase())).toBe(true);
		expect(await verifySha256Hex(payload, "0".repeat(64))).toBe(false);
	});

	it("falls back automatically across mirrors on HTTP error or SHA-256 mismatch and emits progress", async () => {
		const goodPayload = new TextEncoder().encode("valid-alpine-bundle-content-12345");
		const badPayload = new TextEncoder().encode("corrupted-payload");
		const expectedHex = await computeSha256Hex(goodPayload);

		const mirrors: RuntimeMirror[] = [
			{
				id: "github-releases",
				labelKey: "shell.localRuntime.mirrorNameGithub",
				region: "global",
				url: "https://fail-500.example.test/pkg.tar.gz",
				priority: 1,
			},
			{
				id: "tuna",
				labelKey: "shell.localRuntime.mirrorNameTuna",
				region: "china",
				url: "https://bad-hash.example.test/pkg.tar.gz",
				priority: 2,
			},
			{
				id: "aliyun",
				labelKey: "shell.localRuntime.mirrorNameAliyun",
				region: "china",
				url: "https://good.example.test/pkg.tar.gz",
				priority: 3,
			},
		];

		const fakeFetch: MirrorFetch = async (input): Promise<Response> => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			if (url.includes("fail-500")) return new Response("error", { status: 503 });
			if (url.includes("bad-hash")) {
				return new Response(badPayload, {
					status: 200,
					headers: { "content-length": String(badPayload.byteLength) },
				});
			}
			return new Response(goodPayload, {
				status: 200,
				headers: { "content-length": String(goodPayload.byteLength) },
			});
		};

		const events: MirrorDownloadProgress[] = [];
		const outcome = await downloadWithMirrorFallback(mirrors, {
			expectedSha256: expectedHex,
			fetchImpl: fakeFetch,
			onProgress: ev => events.push(ev),
		});

		expect(outcome.ok).toBe(true);
		if (outcome.ok) {
			expect(outcome.mirror.id).toBe("aliyun");
			expect(outcome.verified).toBe(true);
			expect(outcome.sha256Hex).toBe(expectedHex);
			expect(outcome.bytesReceived).toBe(goodPayload.byteLength);
			expect(outcome.attempts.length).toBe(3);
			expect(outcome.attempts[0]?.error).toBe("HTTP 503");
			expect(outcome.attempts[1]?.error).toBe("sha256_mismatch");
			expect(outcome.attempts[2]?.ok).toBe(true);
		}
		expect(events.some(e => e.stage === "downloading" && e.mirrorId === "aliyun")).toBe(true);
		expect(events.some(e => e.stage === "verifying" && e.mirrorId === "aliyun")).toBe(true);
		expect(events.some(e => e.stage === "ready" && e.mirrorId === "aliyun")).toBe(true);
	});

	it("stops immediately without trying fallback mirrors when cancelled via AbortSignal", async () => {
		const seen: string[] = [];
		const controller = new AbortController();
		const fakeFetch: MirrorFetch = (input, init): Promise<Response> => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			seen.push(url);
			return new Promise((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
			});
		};

		const pending = downloadWithMirrorFallback(BUILTIN_RUNTIME_MIRRORS.slice(0, 2), {
			signal: controller.signal,
			fetchImpl: fakeFetch,
		});
		await Bun.sleep(10);
		controller.abort();
		const outcome = await pending;

		expect(outcome.ok).toBe(false);
		if (!outcome.ok) {
			expect(outcome.aborted).toBe(true);
		}
		expect(seen.length).toBe(1);
	});
});
