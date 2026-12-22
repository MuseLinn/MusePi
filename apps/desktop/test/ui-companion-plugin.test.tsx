import "./happy-dom-shim";
import { afterAll, describe, expect, it } from "bun:test";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import {
	declaredInject,
	declaredProvide,
	resolvePluginEntry,
} from "../../../packages/coding-agent/src/extensibility/plugins/runtime/cordis-entry";
import { navGroups } from "../src/plugins/settings-shell/SettingsNav";
import * as plugin from "../src/plugins/ui-companion/index";
import { apply } from "../src/plugins/ui-companion/index";

const previousLocale = getLocaleSnapshot();
setLocale("zh-CN");

afterAll(() => setLocale(previousLocale));

describe("ui-companion Cordis plugin", () => {
	it("loads as a Cordis triple rather than a bare legacy factory", () => {
		const entry = resolvePluginEntry(plugin as never);
		expect(declaredInject(entry)).toEqual(["slots"]);
		expect(declaredProvide(entry)).toEqual([]);
	});

	it("registers the settings.section entry with id pet and takes over that page", () => {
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
				id: "pet",
				moduleUrl: "./page.tsx",
				label: "迷你界面和伙伴",
				icon: "robot-2",
				order: 14,
				keywords: [
					"迷你界面",
					"伙伴",
					"mini interface",
					"companions",
					"pet",
					"形象",
					"art",
					"胶囊",
					"capsule",
					"桌面样式",
					"desktop style",
					"装饰",
					"decor",
					"市场",
					"market",
					"companion",
					"多宠",
					"叠罗汉",
					"弹弓",
					"slingshot",
					"棱镜",
					"prism",
					"羁绊",
					"bond",
				],
				availability: "always",
			},
		]);
		// The page is plugin-owned: no contribution means no nav row, never a blank page.
		const unclaimed = navGroups([]).flatMap(group => group.items);
		expect(unclaimed.some(item => item.id === "pet")).toBe(false);

		const items = navGroups([{ id: "pet", label: "迷你界面和伙伴" }]).flatMap(group => group.items);
		expect(items.some(item => item.id === "pet" && item.label === "迷你界面和伙伴")).toBe(true);
		expect(items.some(item => item.id === "ext:pet")).toBe(false);
	});
});
