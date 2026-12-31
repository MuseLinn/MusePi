import "./happy-dom-shim";
import { afterAll, describe, expect, it } from "bun:test";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import {
	declaredInject,
	declaredProvide,
	resolvePluginEntry,
} from "../../../packages/coding-agent/src/extensibility/plugins/runtime/cordis-entry";
import { navGroups } from "../src/plugins/settings-shell/SettingsNav";
import * as plugin from "../src/plugins/ui-settings-general/index";
import { apply } from "../src/plugins/ui-settings-general/index";

const previousLocale = getLocaleSnapshot();
setLocale("zh-CN");

afterAll(() => setLocale(previousLocale));

describe("ui-settings-general Cordis plugin", () => {
	it("loads as a Cordis triple rather than a bare legacy factory", () => {
		const entry = resolvePluginEntry(plugin as never);
		expect(declaredInject(entry)).toEqual(["slots"]);
		expect(declaredProvide(entry)).toEqual([]);
	});

	it("registers the settings.section entry with id general and takes over that page", () => {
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
				id: "general",
				moduleUrl: "./page.tsx",
				label: "通用",
				icon: "settings-3",
				order: 0,
				keywords: [
					"通用",
					"general",
					"版本",
					"version",
					"更新",
					"update",
					"更新通道",
					"channel",
					"stable",
					"beta",
					"稳定版",
					"测试版",
					"数据目录",
					"welcome",
					"欢迎",
					"关于",
					"about",
					"仓库",
					"repository",
					"反馈",
					"feedback",
					"issue",
					"输入",
					"input",
					"markdown",
					"Markdown",
					"输入框",
					"composer",
				],
				availability: "always",
				// dsh `children`: this page declares (and renders) its row seat.
				provides: ["settings.general.item"],
			},
		]);
		// The page is plugin-owned: no contribution means no nav row, never a blank page.
		const unclaimed = navGroups([]).flatMap(group => group.items);
		expect(unclaimed.some(item => item.id === "general")).toBe(false);

		const items = navGroups([{ id: "general", label: "通用" }]).flatMap(group => group.items);
		expect(items.some(item => item.id === "general")).toBe(true);
		expect(items.some(item => item.id === "ext:general")).toBe(false);
	});
});
