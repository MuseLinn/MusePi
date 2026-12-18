import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { getAgentSecretStore, normalizeSecretDelivery } from "../src/secrets/agent-store";

function tempDir(): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), "musepi-agent-proxy-store-"));
}

const CONFIG = {
	scheme: "bearer" as const,
	rules: [{ host: "api.good.test", pathPrefix: "/v1", methods: ["GET" as const] }],
};

describe("agent secret store proxy delivery", () => {
	it("stores proxy metadata and value, exposes rules in the view and keeps the envelope encrypted", async () => {
		expect(normalizeSecretDelivery("proxy")).toBe("proxy");
		const dir = tempDir();
		try {
			const store = getAgentSecretStore(dir);
			const view = await store.set("PROXY_TOKEN", "real-secret-value", "API token", "all", "proxy", {
				proxy: CONFIG,
			});
			expect(view.delivery).toBe("proxy");
			expect(view.proxy).toEqual(CONFIG);
			expect(view.http).toBeUndefined();
			const listed = await store.list();
			expect(listed.find(e => e.name === "PROXY_TOKEN")?.proxy).toEqual(CONFIG);
			expect(await store.getValue("PROXY_TOKEN")).toBe("real-secret-value");
			const raw = fs.readFileSync(store.metadataFile, "utf8");
			expect(raw).not.toContain("real-secret-value");
			const values = fs.readFileSync(path.join(store.dir, "secrets.json"), "utf8");
			expect(values).not.toContain("real-secret-value");
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("requires proxy metadata for proxy delivery and rejects it on other deliveries", async () => {
		const dir = tempDir();
		try {
			const store = getAgentSecretStore(dir);
			await expect(store.set("NO_CONFIG", "value-123", "", "all", "proxy")).rejects.toThrow(/proxy configuration/);
			await expect(store.set("WRONG_DELIVERY", "value-123", "", "all", "env", { proxy: CONFIG })).rejects.toThrow(
				/only valid for delivery "proxy"/,
			);
			await expect(
				store.set("LOGIN_PROXY", "value-123", "", "all", "proxy", {
					kind: "login",
					proxy: CONFIG,
					login: { site: "example.com", username: "bot" },
				}),
			).rejects.toThrow(/only available for plain secret/);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("updates rules without touching the value, appends rules atomically and clears proxy when delivery changes", async () => {
		const dir = tempDir();
		try {
			const store = getAgentSecretStore(dir);
			await store.set("PROXY_TOKEN", "real-secret-value", "API token", "all", "proxy", { proxy: CONFIG });
			const updated = await store.updateProxy("PROXY_TOKEN", {
				scheme: "header",
				header: "X-Api-Key",
				rules: [{ host: "api.other.test", methods: ["POST"] }],
			});
			expect(updated.proxy).toEqual({
				scheme: "header",
				header: "X-Api-Key",
				rules: [{ host: "api.other.test", pathPrefix: "/", methods: ["POST"] }],
			});
			expect(await store.getValue("PROXY_TOKEN")).toBe("real-secret-value");

			const added = await store.addProxyRule("PROXY_TOKEN", {
				host: "api.good.test",
				pathPrefix: "/v1",
				methods: ["GET"],
			});
			expect(added.proxy?.rules).toHaveLength(2);
			expect(added.proxy?.rules[1]).toEqual({ host: "api.good.test", pathPrefix: "/v1", methods: ["GET"] });
			await expect(
				store.addProxyRule("PROXY_TOKEN", { host: "api.good.test", pathPrefix: "/v1", methods: ["GET"] }),
			).rejects.toThrow(/duplicate/);
			await expect(
				store.updateProxy("PROXY_TOKEN", { scheme: "bearer", rules: [{ host: "127.0.0.1", methods: ["GET"] }] }),
			).rejects.toThrow();

			const replaced = await store.set("PROXY_TOKEN", "real-secret-2", "", "all", "proxy");
			expect(replaced.proxy?.rules).toHaveLength(2);
			const envView = await store.set("PROXY_TOKEN", "real-secret-2", "", "all", "env");
			expect(envView.proxy).toBeUndefined();
			expect(envView.delivery).toBe("env");
			await expect(store.updateProxy("PROXY_TOKEN", CONFIG)).rejects.toThrow(/not a proxy-delivery/);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("rejects appending a 21st rule atomically", async () => {
		const dir = tempDir();
		try {
			const store = getAgentSecretStore(dir);
			const rules = Array.from({ length: 20 }, (_, i) => ({
				host: `api${i}.example.com`,
				methods: ["GET" as const],
			}));
			await store.set("MANY", "real-secret-value", "", "all", "proxy", {
				proxy: { scheme: "bearer", rules },
			});
			await expect(store.addProxyRule("MANY", { host: "api-extra.example.com", methods: ["GET"] })).rejects.toThrow(
				/1 to 20/,
			);
			expect((await store.getEntry("MANY"))?.proxy?.rules).toHaveLength(20);
			expect(await store.getValue("MANY")).toBe("real-secret-value");
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("drops malformed stored proxy metadata without crashing the vault", async () => {
		const dir = tempDir();
		try {
			const store = getAgentSecretStore(dir);
			await store.set("PROXY_TOKEN", "real-secret-value", "", "all", "proxy", { proxy: CONFIG });
			const metadata = JSON.parse(fs.readFileSync(store.metadataFile, "utf8"));
			metadata.entries.PROXY_TOKEN.proxy = { scheme: "bearer", rules: [{ host: "127.0.0.1", methods: ["GET"] }] };
			fs.writeFileSync(store.metadataFile, JSON.stringify(metadata, null, 2));
			const listed = await store.list();
			expect(listed.find(e => e.name === "PROXY_TOKEN")?.delivery).toBe("proxy");
			expect(listed.find(e => e.name === "PROXY_TOKEN")?.proxy).toBeUndefined();
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});
