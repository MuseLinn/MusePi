import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ModelRegistry } from "../src/config/model-registry";
import { AuthStorage } from "../src/session/auth-storage";

const tempDirs: string[] = [];

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (!dir) continue;
		try {
			fs.rmSync(dir, { recursive: true, force: true });
		} catch {
			// Ignore transient SQLite lock on Windows temp cleanup.
		}
	}
});

describe("ModelRegistry offline discovery backoff", () => {
	it("backs off repeated ECONNREFUSED probes for llama.cpp under online-if-uncached and recovers on explicit online refresh", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-llama-backoff-"));
		tempDirs.push(dir);
		const modelsPath = path.join(dir, "models.yml");
		const cacheDbPath = path.join(dir, "models.db");
		fs.writeFileSync(
			modelsPath,
			[
				"providers:",
				"  llama.cpp:",
				"    baseUrl: http://127.0.0.1:18080",
				"    api: openai-responses",
				"    apiKey: none",
				"    discovery:",
				"      type: llama.cpp",
			].join("\n"),
			"utf8",
		);
		let online = false;
		let hits = 0;
		const fakeFetch: typeof fetch = (async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("127.0.0.1:18080")) {
				hits += 1;
				if (!online) {
					throw new Error("ECONNREFUSED: Unable to connect. Is the computer able to access the url?");
				}
				if (url.endsWith("/models")) {
					return new Response(JSON.stringify({ data: [{ id: "local-qwen" }] }), {
						status: 200,
						headers: { "content-type": "application/json" },
					});
				}
				return new Response(JSON.stringify({ default_generation_settings: { n_ctx: 8192 } }), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			}
			return new Response(JSON.stringify({ data: [] }), { status: 200 });
		}) as typeof fetch;

		const auth = await AuthStorage.create(path.join(dir, "auth.json"));
		const registry = new ModelRegistry(auth, modelsPath, {
			cacheDbPath,
			fetch: fakeFetch,
		});

		await registry.refresh("online-if-uncached");
		const firstHits = hits;
		expect(firstHits).toBeGreaterThan(0);

		// Immediate second uncached refresh must hit backoff (0 extra network calls).
		await registry.refresh("online-if-uncached");
		expect(hits).toBe(firstHits);

		// A fresh ModelRegistry sharing the same cacheDbPath also honors the backoff.
		const registry2 = new ModelRegistry(auth, modelsPath, {
			cacheDbPath,
			fetch: fakeFetch,
		});
		await registry2.refresh("online-if-uncached");
		expect(hits).toBe(firstHits);

		// Explicit online refresh bypasses backoff and clears it once the server returns.
		online = true;
		await registry.refresh("online");
		expect(hits).toBeGreaterThan(firstHits);
		expect(registry.find("llama.cpp", "local-qwen")).toBeDefined();
	});
});
