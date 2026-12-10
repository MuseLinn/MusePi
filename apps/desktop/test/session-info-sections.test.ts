/**
 * The `session-info` package owns three sections of one card: plugins,
 * subagents, resources.
 *
 * The card mounts every `chat.session-info.<id>` contribution by prefix, so a
 * section that stopped registering its seat would vanish from the card with no
 * host-side change to notice it. These tests are per COMPONENT, because each
 * entry is its own fiber and can be switched off alone.
 */
import { describe, expect, test } from "bun:test";
import agentsSection from "@musepi/client-session-info/src/agents/entry";
import pluginsSection from "@musepi/client-session-info/src/plugins/entry";
import resourcesSection from "@musepi/client-session-info/src/resources/entry";

function seats(entry: (ctx: never) => void): Array<{ slot: string; moduleUrl: string }> {
	const registered: Array<{ slot: string; moduleUrl: string }> = [];
	(entry as (ctx: unknown) => void)({
		slots: {
			register(component: { slot: string; moduleUrl: string }) {
				registered.push(component);
			},
		},
		logger: { info() {} },
	});
	return registered;
}

describe("session-info sections", () => {
	test("plugins registers its card seat", () => {
		expect(seats(pluginsSection)).toEqual([
			{ slot: "chat.session-info.plugins", moduleUrl: "./page.tsx", label: "插件" },
		]);
	});

	test("agents registers its card seat", () => {
		expect(seats(agentsSection).map(s => s.slot)).toEqual(["chat.session-info.agents"]);
	});

	test("resources registers its card seat", () => {
		expect(seats(resourcesSection)).toEqual([
			{ slot: "chat.session-info.resources", moduleUrl: "./ui/resources-section.tsx", label: "资源" },
		]);
	});

	test("the three sections never share a seat", () => {
		const all = [...seats(pluginsSection), ...seats(agentsSection), ...seats(resourcesSection)].map(s => s.slot);
		expect(new Set(all).size).toBe(all.length);
	});
});
