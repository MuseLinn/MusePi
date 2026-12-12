import "./happy-dom-shim";
import { afterAll, describe, expect, it } from "bun:test";
import { getLocaleSnapshot, setLocale, t } from "@musepi/client-core";
import {
	declaredInject,
	declaredProvide,
	resolvePluginEntry,
} from "../../../packages/coding-agent/src/extensibility/plugins/runtime/cordis-entry";
import { navGroups } from "../src/plugins/settings-shell/SettingsNav";
import * as memoryPlugin from "../src/plugins/memory/index";
import { apply } from "../src/plugins/memory/index";

const previousLocale = getLocaleSnapshot();
setLocale("zh-CN");

afterAll(() => setLocale(previousLocale));

describe("memory Cordis plugin", () => {
	it("loads as a Cordis triple rather than a bare legacy factory", () => {
		const entry = resolvePluginEntry(memoryPlugin as never);
		// The entry reads `ctx.slots` to register its settings section; a Cordis
		// triple declares that read instead of relying on a permissive context.
		expect(declaredInject(entry)).toEqual(["slots"]);
		expect(declaredProvide(entry)).toEqual([]);
	});

	it("registers the settings.section entry with id memory as 记忆", () => {
		const registrations: unknown[] = [];
		apply({
			setLabel() {},
			slots: {
				register(component) {
					registrations.push(component);
				},
			},
		});
		expect(registrations).toEqual([
			{
				slot: "settings.section",
				id: "memory",
				moduleUrl: "./page.tsx",
				label: "记忆",
				availability: "always",
			},
		]);
		// The memory page is no longer its own nav row: the merged 会话与记忆 page
		// owns the row, and this slot renders inside its memory group. The slot
		// still must not appear as a duplicate extension row.
		const items = navGroups([{ id: "memory", label: "记忆" }, { id: "session-memory" }]).flatMap(
			group => group.items,
		);
		expect(items.some(item => item.id === "ext:memory")).toBe(false);
		expect(items.find(item => item.id === "memory")).toBeUndefined();
		expect(items.find(item => item.id === "session-memory")?.label).toBe(t("settings.sessionMemory"));
	});
});

describe("memory page ownership", () => {
	it("ships the page body in the package instead of wrapping a host component", async () => {
		const source = await Bun.file(new URL("../src/plugins/memory/page.tsx", import.meta.url)).text();
		expect(source).not.toContain("components/settings-sections/memory");
		expect(source).toContain("export default function MemorySettingsPage");
	});

	it("is the only source of the 会话与记忆 memory tab, with no host fallback", async () => {
		// The session-memory plugin page renders `memorySlot` verbatim; unclaimed means the
		// tab has no body rather than a host copy of the page.
		const source = await Bun.file(new URL("../src/plugins/settings-session-memory/page.tsx", import.meta.url)).text();
		expect(source).not.toContain("settings-sections/memory");
		expect(source).not.toContain("<MemorySection");
	});
});
