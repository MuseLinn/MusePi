import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
	type CliAccountRunner,
	CliAccountService,
	type CliLoginProgress,
	claimSetupLink,
	foldLoginLine,
	linkHostAllowed,
	parseCheckResult,
} from "./cli-account";
import { readConnectorState } from "./state";
import type { ConnectorCatalogEntry } from "./types";

/**
 * The account service against a fake lark-cli voice: the runner seam stands in
 * for the vendor binary, so the four operations, the state mapping, the link
 * whitelist, and the serial queue are exercised without a real Feishu tenant.
 * The fake answers from a scenario file the test rewrites between calls.
 */

const dirs: string[] = [];

function entry(): ConnectorCatalogEntry {
	return {
		id: "feishu-cli",
		name: "Feishu CLI",
		description: "",
		cli: {
			account: {
				packageName: "@larksuite/cli",
				version: "1.0.101",
				installScript: "scripts/install.js",
				link: ["config", "init", "--new"],
				signIn: ["auth", "login", "--json"],
				signOut: ["auth", "logout", "--json"],
				check: ["auth", "status", "--verify", "--json"],
				allowedLinkHosts: ["feishu.cn", "larksuite.com"],
			},
		},
		auth: { mode: "none" },
		source: "test",
		sourceKind: "bundled",
	} as ConnectorCatalogEntry;
}

/** A runner that voices the fake lark-cli from a scenario object. */
function fakeRunner(scenario: {
	checkState?: string;
	linkUrl?: string;
	loginExit?: number;
	loginMissing?: string[];
	/** When set, the install script writes the binary (digest ok). */
	installWritesBinary?: boolean;
	binaryPath: string;
	delayMs?: number;
	calls?: string[];
}): CliAccountRunner {
	return async (argv, _env, options) => {
		const tail = argv.slice(1).join(" ");
		scenario.calls?.push(tail);
		if (scenario.delayMs) await Bun.sleep(scenario.delayMs);
		for (const line of options.onStdoutLine ? [] : []) void line;
		if (tail.startsWith("node ") || argv[0] === process.execPath) {
			// The vendor install script: success = binary lands in bin/.
			if (scenario.installWritesBinary) {
				fs.mkdirSync(path.dirname(scenario.binaryPath), { recursive: true });
				fs.writeFileSync(scenario.binaryPath, "#!/bin/sh\n");
				fs.chmodSync(scenario.binaryPath, 0o755);
			}
			return { exitCode: 0, stdout: "", stderr: "", timedOut: false };
		}
		if (tail === "config init --new") {
			const url = scenario.linkUrl ?? "https://open.feishu.cn/page/setup?x=1";
			options.onStderrLine?.(url);
			return { exitCode: 0, stdout: "", stderr: `${url}\n`, timedOut: false };
		}
		if (tail === "auth login --json") {
			const link = JSON.stringify({
				event: "device_authorization",
				verification_uri_complete: "https://accounts.feishu.cn/oauth/device?code=1",
			});
			const done = JSON.stringify({
				event: "authorization_complete",
				user_open_id: "ou_tester",
				missing: scenario.loginMissing ?? [],
			});
			options.onStdoutLine?.(link);
			options.onStdoutLine?.(done);
			return { exitCode: scenario.loginExit ?? 0, stdout: `${link}\n${done}\n`, stderr: "", timedOut: false };
		}
		if (tail === "auth logout --json") {
			scenario.checkState = "signedout";
			return { exitCode: 0, stdout: "{}", stderr: "", timedOut: false };
		}
		if (tail === "auth status --verify --json") {
			switch (scenario.checkState) {
				case "connected":
					return {
						exitCode: 0,
						stdout: JSON.stringify({
							appId: "cli_app1",
							identities: {
								user: {
									status: "ready",
									available: true,
									verified: true,
									userName: "Tester",
									openId: "ou_tester",
								},
							},
						}),
						stderr: "",
						timedOut: false,
					};
				case "signedout":
					return {
						exitCode: 0,
						stdout: JSON.stringify({
							appId: "cli_app1",
							identities: { user: { status: "missing", available: false } },
						}),
						stderr: "",
						timedOut: false,
					};
				case "unverified":
					return {
						exitCode: 0,
						stdout: JSON.stringify({
							appId: "cli_app1",
							identities: { user: { status: "pending", available: true, verified: false } },
						}),
						stderr: "",
						timedOut: false,
					};
				default:
					return {
						exitCode: 1,
						stdout: "",
						stderr: JSON.stringify({ ok: false, error: { subtype: "not_configured" } }),
						timedOut: false,
					};
			}
		}
		throw new Error(`unexpected argv: ${argv.join(" ")}`);
	};
}

async function harness(scenario: Partial<Parameters<typeof fakeRunner>[0]> = {}) {
	const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-cli-account-"));
	dirs.push(agentDir);
	const full = { binaryPath: "", calls: [] as string[], ...scenario };
	const service = new CliAccountService({
		agentDir,
		runner: fakeRunner(full as Parameters<typeof fakeRunner>[0]),
		installPackage: async () => ({ ok: true, stdout: "", stderr: "" }),
	});
	const e = entry();
	full.binaryPath = service.binaryPath(e);
	// The fake binary must exist for the service's executable gate.
	fs.mkdirSync(path.dirname(full.binaryPath), { recursive: true });
	fs.writeFileSync(full.binaryPath, "#!/bin/sh\n");
	fs.chmodSync(full.binaryPath, 0o755);
	return { agentDir, service, entry: e, scenario: full };
}

afterEach(() => {
	for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("link whitelist", () => {
	it("accepts feishu.cn/larksuite.com and subdomains, rejects lookalikes", () => {
		expect(linkHostAllowed("https://open.feishu.cn/x", ["feishu.cn"])).toBe(true);
		expect(linkHostAllowed("https://accounts.larksuite.com/x", ["larksuite.com"])).toBe(true);
		expect(linkHostAllowed("https://feishu.cn.evil.example/x", ["feishu.cn"])).toBe(false);
		expect(linkHostAllowed("https://evilfeishu.cn/x", ["feishu.cn"])).toBe(false);
	});

	it("claims the first whitelisted setup line from stderr", () => {
		const stderr = "noise\nhttps://evil.example/setup\nhttps://open.feishu.cn/setup\n";
		expect(claimSetupLink(stderr, ["feishu.cn"])).toBe("https://open.feishu.cn/setup");
		expect(claimSetupLink("no links here", ["feishu.cn"])).toBeUndefined();
	});
});

describe("check state mapping", () => {
	it("maps the four vendor outcomes", () => {
		const run = (exitCode: number, stdout = "", stderr = "") => ({ exitCode, stdout, stderr, timedOut: false });
		expect(parseCheckResult(run(1, "", '{"ok":false,"error":{"subtype":"not_configured"}}')).state).toBe(
			"unconfigured",
		);
		expect(
			parseCheckResult(
				run(
					0,
					'{"appId":"a","identities":{"user":{"status":"ready","available":true,"verified":true,"userName":"T","openId":"ou_1"}}}',
				),
			),
		).toMatchObject({ state: "connected", appId: "a", userName: "T", openId: "ou_1" });
		expect(
			parseCheckResult(run(0, '{"appId":"a","identities":{"user":{"status":"missing","available":false}}}')).state,
		).toBe("signed-out");
		expect(
			parseCheckResult(run(0, '{"appId":"a","identities":{"user":{"status":"pending","available":true}}}')).state,
		).toBe("unverified");
		expect(() => parseCheckResult(run(2, "", "boom"))).toThrow(/auth status failed/);
	});
});

describe("login progress folding", () => {
	it("offers the verification URL and records completion", () => {
		const progress: CliLoginProgress = {};
		foldLoginLine(
			'{"event":"device_authorization","verification_uri_complete":"https://accounts.feishu.cn/d?c=1"}',
			progress,
			["feishu.cn"],
		);
		expect(progress.verificationUrl).toBe("https://accounts.feishu.cn/d?c=1");
		foldLoginLine('{"event":"authorization_complete","user_open_id":"ou_1","missing":["im:message"]}', progress, [
			"feishu.cn",
		]);
		expect(progress.complete).toEqual({ userOpenId: "ou_1", missing: ["im:message"] });
	});
});

describe("account operations", () => {
	it("check publishes connected and persists it", async () => {
		const { agentDir, service, entry } = await harness({ checkState: "connected" });
		const { account } = await service.check(entry);
		expect(account.state).toBe("connected");
		expect(account.appId).toBe("cli_app1");
		expect(account.userName).toBe("Tester");
		const stored = (await readConnectorState(agentDir)).connectors["feishu-cli"]?.cliAccount;
		expect(stored?.state).toBe("connected");
	});

	it("link claims a whitelisted URL and refuses a foreign host", async () => {
		const good = await harness({ checkState: "signedout" });
		const linked = await good.service.link(good.entry);
		expect(linked.linkUrl).toBe("https://open.feishu.cn/page/setup?x=1");
		expect(linked.account.state).toBe("signed-out");

		const bad = await harness({ checkState: "unconfigured", linkUrl: "https://evil.example/phish" });
		await expect(bad.service.link(bad.entry)).rejects.toThrow(/left no app configured/);
	});

	it("sign-in accepts exit 3 when scopes are merely missing, then verifies", async () => {
		const { service, entry } = await harness({ checkState: "connected", loginExit: 3, loginMissing: ["im:message"] });
		const offered: string[] = [];
		const { account, linkUrl } = await service.signIn(entry, url => offered.push(url));
		expect(account.state).toBe("connected");
		expect(offered).toEqual(["https://accounts.feishu.cn/oauth/device?code=1"]);
		expect(linkUrl).toBe("https://accounts.feishu.cn/oauth/device?code=1");
	});

	it("sign-in without a completion event is refused", async () => {
		const { service, entry } = await harness({ checkState: "connected", loginExit: 1 });
		await expect(service.signIn(entry)).rejects.toThrow(/did not complete|did not verify/);
	});

	it("sign-out runs logout then re-checks", async () => {
		const h = await harness({ checkState: "connected" });
		const { account } = await h.service.signOut(h.entry);
		expect(account.state).toBe("signed-out");
	});

	it("serializes operations on one connector", async () => {
		const h = await harness({ checkState: "connected", delayMs: 40 });
		const [first, second] = await Promise.all([h.service.check(h.entry), h.service.check(h.entry)]);
		expect(first.account.state).toBe("connected");
		expect(second.account.state).toBe("connected");
		expect(h.scenario.calls).toEqual(["auth status --verify --json", "auth status --verify --json"]);
	});
});

describe("prepare", () => {
	it("accepts an already-present pinned binary without reinstalling", async () => {
		const h = await harness();
		const { account } = await h.service.prepare(h.entry);
		expect(account.state).toBe("prepared");
		expect(account.binaryPath).toBe(h.scenario.binaryPath);
	});

	it("rejects when the install script leaves no executable (digest failure shape)", async () => {
		const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-cli-account-"));
		dirs.push(agentDir);
		const scenario = { binaryPath: "", installWritesBinary: false };
		const service = new CliAccountService({
			agentDir,
			runner: fakeRunner(scenario as Parameters<typeof fakeRunner>[0]),
			installPackage: async () => ({ ok: true, stdout: "", stderr: "" }),
		});
		scenario.binaryPath = service.binaryPath(entry());
		await expect(service.prepare(entry())).rejects.toThrow(/no executable/);
	});
});
