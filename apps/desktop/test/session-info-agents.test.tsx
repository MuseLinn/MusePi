import "./happy-dom-shim";
import { describe, expect, it } from "bun:test";
import * as path from "node:path";
import agentsSection from "@musepi/client-session-info/src/agents/entry";
import { collectSlotComponents } from "../../../packages/coding-agent/src/daemon/extension-artifact-compiler";
import { assertKnownComponentSlot } from "../../../packages/coding-agent/src/extensibility/extensions/loader";
import { SESSION_INFO_AGENTS_SLOT } from "../src/lib/slot-host";

describe("session-info / agents component", () => {
	it("registers the subagent section seat", () => {
		const seats: { slot: string; moduleUrl: string; label: string }[] = [];
		agentsSection({
			slots: {
				register: component => seats.push(component),
			},
		});
		expect(SESSION_INFO_AGENTS_SLOT).toBe("chat.session-info.agents");
		expect(seats).toEqual([{ slot: "chat.session-info.agents", moduleUrl: "./page.tsx", label: "子代理" }]);
		expect(() => assertKnownComponentSlot("chat.session-info.agents")).not.toThrow();
	});

	it("compiles through the real loader pipeline", async () => {
		const root = path.resolve(import.meta.dir, "..", "..", "..", "packages/client/session-info");
		const components = await collectSlotComponents(
			[
				{
					kind: "plugin-module",
					state: "active",
					path: path.join(root, "agents/entry.ts"),
				},
			],
			root,
		);
		expect(components.map(item => ({ slot: item.slot, error: item.error }))).toEqual([
			{ slot: "chat.session-info.agents", error: undefined },
		]);
	}, 60_000);
});
