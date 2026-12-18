import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ComputerAccessController, type ComputerAccessSession } from "../../src/computer/access";
import {
	listComputerAccessGrants,
	readComputerAccessState,
	revokeComputerAccessGrant,
} from "../../src/computer/access-store";
import type { ExtensionUIContext, ExtensionUIDialogOptions } from "../../src/extensibility/extensions/types";
import { ToolAbortError } from "../../src/tools/tool-errors";

interface SelectCall {
	title: string;
	options: string[];
	optionsArg: ExtensionUIDialogOptions | undefined;
}

function tempDir(): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), "musepi-computer-access-"));
}

function fakeUI(
	answer: (call: SelectCall) => string | undefined,
	options: { countdown?: boolean } = {},
): { ui: ExtensionUIContext; calls: SelectCall[] } {
	const calls: SelectCall[] = [];
	const select: ExtensionUIContext["select"] = async (title, choices, dialogOptions) => {
		const call: SelectCall = {
			title,
			options: choices.map(choice => (typeof choice === "string" ? choice : choice.label)),
			optionsArg: dialogOptions,
		};
		calls.push(call);
		return answer(call);
	};
	const ui = {
		select,
		...(options.countdown === false ? {} : { widgetAnswers: true }),
	} as unknown as ExtensionUIContext;
	return { ui, calls };
}

function session(agentDir: string, extra: Partial<ComputerAccessSession> = {}): ComputerAccessSession {
	return {
		settings: { getAgentDir: () => agentDir },
		botId: "bot-a",
		botLane: true,
		hasUI: true,
		...extra,
	};
}

const request = { app: "Notepad", title: "Untitled", windowId: "42", action: "observe" as const };

describe("computer access store", () => {
	it("reads corrupt or missing files as no grants and keeps owners isolated", () => {
		const dir = tempDir();
		try {
			fs.writeFileSync(path.join(dir, "computer-access.json"), "{not json", "utf8");
			expect(readComputerAccessState(dir)).toEqual({ version: 1, owners: {} });
			expect(listComputerAccessGrants(dir)).toEqual({});
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("ComputerAccessController", () => {
	it("fails closed with no interactive UI and records nothing", async () => {
		const dir = tempDir();
		try {
			const controller = new ComputerAccessController(session(dir));
			await expect(controller.ensureAccess(request)).rejects.toThrow(/ComputerAccessUnavailable/);
			expect(readComputerAccessState(dir)).toEqual({ version: 1, owners: {} });

			const { ui, calls } = fakeUI(() => "Allow for this session");
			const headless = new ComputerAccessController(session(dir, { uiContext: ui, hasUI: false }));
			await expect(headless.ensureAccess(request)).rejects.toThrow(/ComputerAccessUnavailable/);
			expect(calls).toHaveLength(0);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("shows first-use once and asks for app consent with a 30 s countdown defaulting to Deny", async () => {
		const dir = tempDir();
		try {
			const { ui, calls } = fakeUI(call => {
				if (call.title === "New feature: computer use") return "Got it";
				return call.options.find(option => option.includes("session")) ?? undefined;
			});
			const controller = new ComputerAccessController(session(dir, { uiContext: ui }));
			await controller.ensureAccess(request);
			expect(calls).toHaveLength(2);
			expect(calls[0]!.title).toBe("New feature: computer use");
			expect(calls[0]!.options).toEqual(["Got it", "Not now"]);
			expect(calls[0]!.optionsArg?.timeout).toBe(30_000);
			expect(calls[0]!.optionsArg?.initialIndex).toBe(1);
			const consent = calls[1]!;
			expect(consent.title).toContain("Notepad");
			expect(consent.options).toHaveLength(4);
			expect(consent.optionsArg?.timeout).toBe(30_000);
			expect(consent.optionsArg?.initialIndex).toBe(consent.options.indexOf("Deny"));
			expect(typeof consent.optionsArg?.onTimeout).toBe("function");

			await controller.ensureAccess(request);
			expect(calls).toHaveLength(2);
			expect(readComputerAccessState(dir).firstUseDismissed).toBe(true);
			expect(readComputerAccessState(dir).owners).toEqual({});

			// A new session for the same bot skips first-use, but a session-only
			// grant is not remembered.
			const next = fakeUI(call => call.options.find(option => option.includes("session")));
			const second = new ComputerAccessController(session(dir, { uiContext: next.ui }));
			await second.ensureAccess(request);
			expect(next.calls).toHaveLength(1);
			expect(next.calls[0]!.title).toContain("Notepad");
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("persists Always allow and Always deny per bot and supports revocation", async () => {
		const dir = tempDir();
		try {
			const allow = fakeUI(call =>
				call.title === "New feature: computer use"
					? "Got it"
					: call.options.find(option => option === "Always allow"),
			);
			const first = new ComputerAccessController(session(dir, { uiContext: allow.ui }));
			await first.ensureAccess(request);
			expect(listComputerAccessGrants(dir, "bot:bot-a")["bot:bot-a"]).toHaveLength(1);
			expect(listComputerAccessGrants(dir, "bot:bot-a")["bot:bot-a"]?.[0]?.decision).toBe("allow");

			const quiet = fakeUI(() => {
				throw new Error("should not prompt");
			});
			const sameBot = new ComputerAccessController(session(dir, { uiContext: quiet.ui }));
			await sameBot.ensureAccess(request);
			expect(quiet.calls).toHaveLength(0);

			const otherAllow = fakeUI(call => call.options.find(option => option === "Always deny"));
			const other = new ComputerAccessController(session(dir, { uiContext: otherAllow.ui, botId: "bot-b" }));
			await expect(other.ensureAccess(request)).rejects.toThrow(/all future access/);
			await expect(other.ensureAccess(request)).rejects.toThrow(/all future access/);
			expect(otherAllow.calls).toHaveLength(1);
			expect(listComputerAccessGrants(dir, "bot:bot-b")["bot:bot-b"]?.[0]?.decision).toBe("deny");

			revokeComputerAccessGrant(dir, "bot:bot-a", "notepad");
			const retry = fakeUI(call => call.options.find(option => option.includes("session")));
			const afterRevoke = new ComputerAccessController(session(dir, { uiContext: retry.ui }));
			await afterRevoke.ensureAccess(request);
			expect(retry.calls).toHaveLength(1);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("treats timeout and refusal as denial without saving a grant", async () => {
		const dir = tempDir();
		try {
			const timedOut = fakeUI(call => {
				if (call.title === "New feature: computer use") return "Got it";
				call.optionsArg?.onTimeout?.();
				return "Deny";
			});
			const controller = new ComputerAccessController(session(dir, { uiContext: timedOut.ui }));
			await expect(controller.ensureAccess(request)).rejects.toThrow(/ComputerAccessTimedOut/);
			expect(listComputerAccessGrants(dir, "bot:bot-a")).toEqual({});

			const noCountdown = fakeUI(call => (call.title.startsWith("Allow computer use") ? undefined : "Got it"), {
				countdown: false,
			});
			const controller2 = new ComputerAccessController(session(dir, { uiContext: noCountdown.ui, botId: "bot-c" }));
			await expect(controller2.ensureAccess(request)).rejects.toThrow(/ComputerAccessDenied/);
			expect(noCountdown.calls.at(-1)?.optionsArg?.timeout).toBeUndefined();
			expect(listComputerAccessGrants(dir, "bot:bot-c")).toEqual({});
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("offers only session allow for workbench sessions and skips first-use for delegated sessions", async () => {
		const dir = tempDir();
		try {
			const workbench = fakeUI(call => call.options.find(option => option.includes("session")));
			const controller = new ComputerAccessController(
				session(dir, { uiContext: workbench.ui, botId: undefined, botLane: false }),
			);
			await controller.ensureAccess(request);
			expect(workbench.calls).toHaveLength(2);
			expect(workbench.calls[1]!.options).toHaveLength(2);
			expect(fs.existsSync(path.join(dir, "computer-access.json"))).toBe(false);

			const child = fakeUI(call => call.options.find(option => option.includes("session")));
			const subagent = new ComputerAccessController(session(dir, { uiContext: child.ui, taskDepth: 1 }));
			await subagent.ensureAccess(request);
			expect(child.calls).toHaveLength(1);
			expect(child.calls[0]!.title.startsWith("Allow computer use to access")).toBe(true);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("fails closed when the signal aborts before prompting", async () => {
		const dir = tempDir();
		try {
			const { ui, calls } = fakeUI(() => "Always allow");
			const controller = new ComputerAccessController(session(dir, { uiContext: ui }));
			const ac = new AbortController();
			ac.abort();
			await expect(controller.ensureAccess(request, ac.signal)).rejects.toBeInstanceOf(ToolAbortError);
			expect(calls).toHaveLength(0);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});
