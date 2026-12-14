import "./happy-dom-shim";
import { afterAll, describe, expect, it } from "bun:test";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import * as plugin from "@musepi/client-ui-settings-migration";
import { apply } from "@musepi/client-ui-settings-migration";
import {
	declaredInject,
	declaredProvide,
	resolvePluginEntry,
} from "../../../packages/coding-agent/src/extensibility/plugins/runtime/cordis-entry";
import { navGroups } from "../src/plugins/settings-shell/SettingsNav";

const previousLocale = getLocaleSnapshot();
setLocale("zh-CN");

afterAll(() => setLocale(previousLocale));

describe("ui-settings-migration Cordis plugin", () => {
	it("loads as a Cordis triple rather than a bare legacy factory", () => {
		const entry = resolvePluginEntry(plugin as never);
		expect(declaredInject(entry)).toEqual(["slots"]);
		expect(declaredProvide(entry)).toEqual([]);
	});

	it("registers the settings.section entry with id migration and takes over that page", () => {
		const registrations: unknown[] = [];
		apply({
			slots: {
				register(component) {
					registrations.push(component);
				},
			},
		});
		expect(registrations).toEqual([
			{
				slot: "settings.section",
				id: "migration",
				moduleUrl: "./page.tsx",
				label: "导入与导出",
				icon: "download",
				order: 15,
				keywords: ["迁移", "migration", "导入", "import", "导出", "export", "数据", "data", "安装", "install"],
				availability: "always",
			},
		]);
		// The page is plugin-owned: no contribution means no nav row, never a blank page.
		const unclaimed = navGroups([]).flatMap(group => group.items);
		expect(unclaimed.some(item => item.id === "migration")).toBe(false);

		const items = navGroups([{ id: "migration", label: "数据迁移" }]).flatMap(group => group.items);
		expect(items.some(item => item.id === "migration")).toBe(true);
		expect(items.some(item => item.id === "ext:migration")).toBe(false);
	});
});
