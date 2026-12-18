import "./happy-dom-shim";
import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import { BotComputerPane } from "@musepi/client-ui-agents/src/client/BotComputerPane";
import { BotManagePane } from "@musepi/client-ui-agents/src/client/BotManagePane";
import { ControlBar } from "@musepi/client-ui-agents/src/client/ComputerControlBar";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { hasComputerGlowActivity } from "../src/lib/computer-glow";

const roots = new Set<Root>();
afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
});

async function flush(frames = 6): Promise<void> {
	await act(async () => {
		for (let i = 0; i < frames; i++) await Bun.sleep(10);
	});
}
async function until(probe: () => boolean, label: string): Promise<void> {
	for (let i = 0; i < 120; i++) {
		if (probe()) return;
		await act(async () => {
			await Bun.sleep(10);
		});
	}
	throw new Error(`until(${label}) timed out`);
}
async function mount(ui: React.ReactNode): Promise<HTMLDivElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.add(root);
	await act(async () => root.render(ui));
	await flush();
	return host;
}

describe("W531 glow trigger only on real input", () => {
	test("read-only queries, viewer frames and empty computer runs do not light the glow", () => {
		expect(hasComputerGlowActivity([])).toBe(false);
		expect(hasComputerGlowActivity([{ toolName: "computer" }])).toBe(false);
		expect(
			hasComputerGlowActivity([
				{ toolName: "computer", partialResult: { details: { screenshots: [], viewer: { data: "x" } } } },
			]),
		).toBe(false);
		expect(
			hasComputerGlowActivity([
				{ toolName: "computer", partialResult: { details: { readOnly: true, inputEvents: [{ kind: "click" }] } } },
			]),
		).toBe(false);
		expect(
			hasComputerGlowActivity([{ toolName: "browser", partialResult: { details: { inputEvents: [{}] } } }]),
		).toBe(false);
		expect(
			hasComputerGlowActivity([
				{ toolName: "computer", partialResult: { details: { inputEvents: [{ kind: "type" }] } } },
			]),
		).toBe(true);
	});

	test("desktop app wires the input-driven helper into glow and main reuses hidden windows", () => {
		const repo = path.resolve(import.meta.dir, "../../..");
		const app = fs.readFileSync(path.join(repo, "apps/desktop/src/app.tsx"), "utf8");
		expect(app).toContain("hasComputerGlowActivity(tools)");
		const main = fs.readFileSync(path.join(repo, "apps/desktop/electron/main.cjs"), "utf8");
		const glow = main.slice(
			main.indexOf("function setComputerGlow("),
			main.indexOf("// Computer-use identity indicator"),
		);
		expect(glow).not.toContain(".destroy()");
		expect(glow).toContain("w.hide()");
		expect(glow).toContain("const reusable = glowWindows.find(");
		expect(glow).toContain('reusable.webContents.send("glow:restart")');
	});
});

describe("W531 control bar callbacks", () => {
	test("only renders actions that have a callback and invokes them", async () => {
		let stopped = 0;
		let taken = 0;
		const host = await mount(
			createElement(ControlBar, {
				control: { state: "agent" },
				onTakeOver: () => {
					taken += 1;
				},
				onStop: () => {
					stopped += 1;
				},
			}),
		);
		const take = host.querySelector<HTMLButtonElement>('[data-computer-control-action="takeover"]')!;
		const stop = host.querySelector<HTMLButtonElement>('[data-computer-control-action="stop"]')!;
		await act(async () => take.click());
		await act(async () => stop.click());
		expect(taken).toBe(1);
		expect(stopped).toBe(1);

		const emptyHost = await mount(createElement(ControlBar, { control: { state: "agent" } }));
		expect(emptyHost.querySelector('[data-computer-control-action="takeover"]') === null).toBe(true);
		expect(emptyHost.querySelector('[data-computer-control-action="stop"]') === null).toBe(true);

		const waitingHost = await mount(
			createElement(ControlBar, { control: { state: "waiting", waitingFor: "approval" }, onStop: () => {} }),
		);
		// Continue has no backend callback here, so it must not render a dead button.
		expect(waitingHost.querySelector('[data-computer-control-action="continue"]') === null).toBe(true);
	});
});

describe("W531 BotComputerPane stop is abort, not disable", () => {
	test("running stop calls onStopRun and never flips the tool toggle", async () => {
		const calls: string[] = [];
		const tools = new Map([
			["call-1", { toolCallId: "call-1", toolName: "computer", partialResult: { details: {} } }],
		]);
		const host = await mount(
			createElement(BotComputerPane, {
				rpc: { request: async () => ({}) } as never,
				sessionId: "sess-1",
				enabled: true,
				activeTools: tools,
				onToggle: () => calls.push("toggle"),
				onStopRun: () => calls.push("abort"),
				onOpenWindow: () => {},
			}),
		);
		const stop = host.querySelector<HTMLButtonElement>("[data-bot-computer-stop]")!;
		expect((stop.textContent ?? "").trim().length).toBeGreaterThan(0);
		await act(async () => stop.click());
		expect(calls).toEqual(["abort"]);
	});

	test("idle tool shows no stop-run button; the switch stays a separate control", async () => {
		const host = await mount(
			createElement(BotComputerPane, {
				rpc: { request: async () => ({}) } as never,
				sessionId: "sess-1",
				enabled: true,
				activeTools: new Map(),
				onToggle: () => {},
				onStopRun: () => {},
			}),
		);
		expect(host.querySelector("[data-bot-computer-stop]") === null).toBe(true);
		expect(Boolean(host.querySelector("[data-bot-computer-toggle]"))).toBe(true);
	});
});

describe("W531 BotManagePane control wiring", () => {
	test("ComputerWindow Stop/TakeOver abort the session instead of disabling the computer tool", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params?: unknown) => {
				calls.push({ method, params });
				if (method === "computer.capabilities") return { capture: true, ax: true, input: true };
				if (method === "session.modes") return { computerEnabled: true };
				if (method === "localAgents.list") return [];
				if (method === "models.listAvailable") return [];
				if (method === "presets.list") return { modes: [] };
				if (method === "bot.permissionHistory") return { rows: [], entries: [] };
				return {};
			},
		};
		const activeTools = new Map([
			["call-1", { toolCallId: "call-1", toolName: "computer", partialResult: { details: {} } }],
		]);
		const host = await mount(
			createElement(
				PromptProvider,
				null,
				createElement(BotManagePane, {
					rpc: rpc as never,
					bot: { id: "bot-1", name: "Tester", avatar: "punk:notes", color: "#4f7cff" },
					sessionId: "sess-1",
					computerEnabled: true,
					activeTools,
				}),
			),
		);
		await act(async () => host.querySelector<HTMLButtonElement>("[data-bot-computer-open-entry]")?.click());
		await until(() => host.querySelector("[data-bot-computer-stop]") !== null, "computer pane running stop");
		await act(async () => host.querySelector<HTMLButtonElement>("[data-bot-computer-stop]")?.click());
		await until(() => calls.some(call => call.method === "session.abort"), "pane stop aborts session");
		expect(calls.find(call => call.method === "session.abort")?.params).toEqual({
			sessionId: "sess-1",
			clearQueue: true,
		});
		expect(calls.some(call => call.method === "session.setComputerEnabled")).toBe(false);

		// Open the full window: takeover is wired to the same real abort path.
		await act(async () => host.querySelector<HTMLButtonElement>("[data-bot-computer-open]")?.click());
		await until(() => host.querySelector('[data-computer-control-action="takeover"]') !== null, "takeover button");
		calls.length = 0;
		await act(async () =>
			host.querySelector<HTMLButtonElement>('[data-computer-control-action="takeover"]')?.click(),
		);
		await until(() => calls.some(call => call.method === "session.abort"), "window takeover aborts session");
		expect(calls.some(call => call.method === "session.setComputerEnabled")).toBe(false);

		// The tool switch remains separate: toggling it writes setComputerEnabled.
		calls.length = 0;
		await act(async () => host.querySelector<HTMLButtonElement>("[data-bot-computer-toggle]")?.click());
		await until(() => calls.some(call => call.method === "session.setComputerEnabled"), "toggle switch");
		expect(calls.find(call => call.method === "session.setComputerEnabled")?.params).toEqual({
			sessionId: "sess-1",
			enabled: false,
		});
	});
});
