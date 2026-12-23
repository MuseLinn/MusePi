import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChannelAccess } from "../src/channels/access";
import { type FeishuRegisterAppFn, FeishuRegistrationManager } from "../src/channels/feishu-registration";

function flush(): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, 10));
}

describe("FeishuRegistrationManager", () => {
	it("returns waiting_scan immediately and completes with appId, appSecret, openId and botId", async () => {
		const completed: unknown[] = [];
		let resolveFlow!: (res: {
			client_id: string;
			client_secret: string;
			user_info?: { open_id?: string; tenant_brand?: "feishu" | "lark" };
		}) => void;
		const fakeRegister: FeishuRegisterAppFn = opts => {
			expect(opts.domain).toBe("accounts.feishu.cn");
			expect(opts.appPreset?.name).toBe("Alice");
			opts.onQRCodeReady({ url: "https://open.feishu.cn/page/launcher?user_code=TEST", expireIn: 600 });
			return new Promise(resolve => {
				resolveFlow = resolve;
			});
		};
		const mgr = new FeishuRegistrationManager({
			registerAppFn: fakeRegister,
			onComplete: async payload => {
				completed.push(payload);
			},
		});

		const started = await mgr.start({ edition: "feishu", botId: "bot-1", botName: "Alice" });
		expect(started.status).toBe("waiting_scan");
		expect(started.qrUrl).toBe("https://open.feishu.cn/page/launcher?user_code=TEST");
		expect(started.kind).toBe("feishu");
		expect(typeof started.expireAt).toBe("number");

		resolveFlow({
			client_id: "cli_abc",
			client_secret: "sec_xyz",
			user_info: { open_id: "ou_owner", tenant_brand: "feishu" },
		});
		await flush();

		expect(completed).toEqual([
			{ kind: "feishu", appId: "cli_abc", appSecret: "sec_xyz", openId: "ou_owner", botId: "bot-1" },
		]);
		const done = mgr.status(started.id);
		expect(done?.status).toBe("connected");
		expect(done?.appId).toBe("cli_abc");
		expect(done?.kind).toBe("feishu");
	});

	it("switches kind to lark on domain_switched and tenant_brand lark", async () => {
		const completed: { kind: string }[] = [];
		let resolveFlow!: (res: {
			client_id: string;
			client_secret: string;
			user_info?: { tenant_brand?: "feishu" | "lark" };
		}) => void;
		const fakeRegister: FeishuRegisterAppFn = opts => {
			opts.onQRCodeReady({ url: "https://open.feishu.cn/page/launcher?user_code=LARK", expireIn: 300 });
			opts.onStatusChange?.({ status: "domain_switched" });
			return new Promise(resolve => {
				resolveFlow = resolve;
			});
		};
		const mgr = new FeishuRegistrationManager({
			registerAppFn: fakeRegister,
			onComplete: async payload => {
				completed.push({ kind: payload.kind });
			},
		});

		const started = await mgr.start({ edition: "feishu" });
		expect(started.status).toBe("waiting_scan");
		const switched = mgr.status(started.id);
		expect(switched?.status).toBe("domain_switched");
		expect(switched?.kind).toBe("lark");

		resolveFlow({
			client_id: "cli_lark",
			client_secret: "sec_lark",
			user_info: { tenant_brand: "lark" },
		});
		await flush();

		expect(completed).toEqual([{ kind: "lark" }]);
		expect(mgr.status(started.id)?.status).toBe("connected");
		expect(mgr.status(started.id)?.kind).toBe("lark");
	});

	it("maps plain-object SDK errors without stringifying to [object Object]", async () => {
		let rejectFlow!: (err: unknown) => void;
		const fakeRegister: FeishuRegisterAppFn = opts => {
			opts.onQRCodeReady({ url: "https://open.feishu.cn/page/launcher?user_code=EXP", expireIn: 300 });
			return new Promise((_resolve, reject) => {
				rejectFlow = reject;
			});
		};
		const mgr = new FeishuRegistrationManager({
			registerAppFn: fakeRegister,
			onComplete: async () => {},
		});

		const started = await mgr.start({ edition: "feishu" });
		rejectFlow({ code: "expired_token", description: "Polling timed out" });
		await flush();
		expect(mgr.status(started.id)?.status).toBe("expired");
		expect(mgr.status(started.id)?.error).toBe("Polling timed out");

		const started2 = await mgr.start({ edition: "lark" });
		rejectFlow({ code: "access_denied", description: "User declined" });
		await flush();
		expect(mgr.status(started2.id)?.status).toBe("denied");
		expect(mgr.status(started2.id)?.error).toBe("User declined");
	});

	it("cancels active registration via AbortSignal", async () => {
		let aborted = false;
		const fakeRegister: FeishuRegisterAppFn = opts => {
			opts.onQRCodeReady({ url: "https://open.feishu.cn/page/launcher?user_code=CAN", expireIn: 300 });
			return new Promise((_resolve, reject) => {
				opts.signal?.addEventListener("abort", () => {
					aborted = true;
					reject({ code: "abort", description: "Registration was aborted" });
				});
			});
		};
		const mgr = new FeishuRegistrationManager({
			registerAppFn: fakeRegister,
			onComplete: async () => {},
		});

		const started = await mgr.start({ edition: "feishu" });
		mgr.cancel(started.id);
		await flush();
		expect(aborted).toBe(true);
		expect(mgr.status(started.id)?.status).toBe("cancelled");
	});
});

describe("ChannelAccess pairDirect, listPaired, revokePaired", () => {
	it("persists direct pairings, merges config pairedFrom, and revokes cleanly", () => {
		const dir = mkdtempSync(join(tmpdir(), "musepi-access-test-"));
		try {
			const persisted: Record<string, string[]> = { wechat: ["wx-legacy"] };
			const access = new ChannelAccess({
				pairingPath: join(dir, "pairing.json"),
				configOf: kind => ({ pairedFrom: persisted[kind] }),
				persistPaired: (kind, ids) => {
					persisted[kind] = ids;
				},
			});

			access.pairDirect("feishu", "ou_123");
			access.pairDirect("feishu", "ou_123"); // deduped
			expect(access.listPaired("feishu")).toEqual({ feishu: ["ou_123"] });
			expect(access.listPaired("wechat")).toEqual({ wechat: ["wx-legacy"] });
			expect(access.decide("feishu", "ou_123", { senderId: "ou_123", chatType: "dm" }).action).toBe("allow");

			expect(access.revokePaired("feishu", "ou_123")).toBe(true);
			expect(access.revokePaired("feishu", "ou_missing")).toBe(false);
			expect(access.listPaired("feishu")).toEqual({ feishu: [] });
			expect(persisted.feishu).toEqual([]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
