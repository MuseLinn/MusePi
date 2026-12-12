import "./happy-dom-shim";
import { describe, expect, it } from "bun:test";
import { setLocale } from "@musepi/client-core";
import {
	builtinDescription,
	builtinDisplayName,
	heldBackPluginsFor,
	isHeldBackOfficial,
	isPluginLaneEntry,
	manageablePluginCount,
	officialPluginsFor,
	type PluginPackageEntry,
	packageKeyOf,
	packageLabelOf,
	pluginGroupOf,
	pluginSurface,
} from "@musepi/client-ui-plugin-market/src/client/UnifiedPluginsView";
import type { ExtensionItem } from "../src/lib/slot-host";

function builtin(overrides: Partial<ExtensionItem> & Pick<ExtensionItem, "id" | "name">): ExtensionItem {
	return {
		kind: "plugin-module",
		displayName: overrides.name,
		path: `/plugins/${overrides.name}/index.ts`,
		source: { provider: "musepi-extensions", providerName: "MusePi Plugins", level: "native" },
		state: "active",
		builtin: true,
		...overrides,
	};
}

/**
 * 两个插件入口的层级契约：能力中心只列用户能启停或配置的官方插件，
 * 设置保留完整库存（只读单元与预设专用 persona 只在这里出现）。
 * 判定只吃清单事实，不依赖第二份插件名单。
 */
describe("plugin surface layering", () => {
	const manageable = builtin({ id: "musepi-board", name: "board" });
	const configurable = builtin({
		id: "musepi-terminal",
		name: "terminal",
		readonly: true,
		config: [{ key: "backend", type: "string", label: "Backend" }],
	});
	const readonlyPack = builtin({ id: "musepi-tool-cards", name: "tool-cards", readonly: true });
	const presetPersona = builtin({ id: "musepi-preset-chat", name: "preset-chat", presetOnly: true });
	const installed = {
		...builtin({ id: "third-party", name: "third-party" }),
		builtin: false,
		source: { provider: "musepi-plugins", providerName: "Plugins", level: "user" as const },
	};

	it("keeps Track B extension-module rows out of the Cordis plugin lane", () => {
		const cordis = builtin({ id: "cordis-plugin", name: "cordis-plugin" });
		const legacy = {
			...cordis,
			id: "legacy-extension",
			name: "legacy-extension",
			kind: "extension-module" as const,
			builtin: false,
			source: { provider: "musepi-extensions", providerName: "MusePi Plugins", level: "user" as const },
		};
		expect(isPluginLaneEntry(cordis)).toBe(true);
		expect(isPluginLaneEntry(legacy)).toBe(false);
	});

	it("keeps read-only packs and preset-only personas out of the capability center", () => {
		expect(pluginSurface(manageable)).toBe("manage");
		expect(pluginSurface(configurable)).toBe("manage");
		expect(pluginSurface(readonlyPack)).toBe("inventory");
		expect(pluginSurface(presetPersona)).toBe("inventory");
		// 用户安装的模块不属于内置库存，永远可管理。
		expect(pluginSurface(installed)).toBe("manage");
	});

	it("lists a different official set per entrance", () => {
		const modules = [manageable, configurable, readonlyPack, presetPersona, installed];
		expect(officialPluginsFor("list", modules).map(e => e.name)).toEqual(["board", "terminal"]);
		expect(officialPluginsFor("cards", modules).map(e => e.name)).toEqual([
			"board",
			"terminal",
			"tool-cards",
			"preset-chat",
		]);
	});

	it("groups the management lane by configuration, experimental status, and origin", () => {
		// dsh 插件页同口径：只有声明配置项的插件进「内置插件配置」；实验性
		// 单独成组；随应用提供的官方包自成一组；「已安装」只收非官方条目。
		expect(pluginGroupOf(configurable)).toBe("settings");
		expect(pluginGroupOf(manageable)).toBe("official");
		expect(pluginGroupOf(builtin({ id: "musepi-voice", name: "voice", experimental: true }))).toBe("experimental");
		// Experimental outranks configuration so a plugin never appears twice.
		expect(pluginGroupOf({ ...configurable, id: "exp", name: "exp", experimental: true })).toBe("experimental");
		// 用户安装的模块不是官方包——它才是「已安装」。
		expect(pluginGroupOf(installed)).toBe("installed");
	});

	it("holds listedByDefault:false officials out of the main list until enabled", () => {
		const held = builtin({
			id: "musepi-subagent-codex",
			name: "subagent-codex",
			listedByDefault: false,
			state: "disabled",
		});
		const enabledHeld = {
			...held,
			id: "musepi-subagent-claude-code",
			name: "subagent-claude-code",
			state: "active" as const,
		};
		expect(isHeldBackOfficial(held)).toBe(true);
		expect(isHeldBackOfficial(enabledHeld)).toBe(false);
		expect(heldBackPluginsFor([held, enabledHeld, manageable]).map(e => e.name)).toEqual(["subagent-codex"]);
		// 主列表不含被扣住的，设置库存面照常全量；启用后 pin 回主列表。
		expect(officialPluginsFor("list", [held, enabledHeld]).map(e => e.name)).toEqual(["subagent-claude-code"]);
		expect(officialPluginsFor("cards", [held, enabledHeld]).map(e => e.name)).toEqual([
			"subagent-codex",
			"subagent-claude-code",
		]);
		// 计数含主列表 + 更多区（面板能看到的全部，不重复）。
		expect(manageablePluginCount([held, enabledHeld, manageable], [], "list")).toBe(3);
	});

	it("groups same-package modules under their daemon package identity", () => {
		const a = builtin({ id: "voice-stt", name: "stt", packageName: "musepi-voice", packagePath: "/pkg/voice" });
		const b = builtin({ id: "voice-tts", name: "tts", packageName: "musepi-voice", packagePath: "/pkg/voice" });
		const solo = builtin({ id: "board", name: "board" });
		expect(packageKeyOf(a)).toBe("/pkg/voice");
		expect(packageKeyOf(a)).toBe(packageKeyOf(b));
		expect(packageLabelOf(a)).toBe("musepi-voice");
		// 没有 packagePath 的模块自成一组，不会被别的模块误并。
		expect(packageKeyOf(solo)).toBe(solo.id);
	});

	it("resolves builtin display text from the package's own locale first", () => {
		setLocale("zh-CN");
		try {
			const localized = builtin({
				id: "musepi-voice",
				name: "voice",
				displayName: "MusePi Voice",
				description: "Voice bundle",
				displayNameI18n: { en: "MusePi Voice", "zh-CN": "MusePi 语音" },
				descriptionI18n: { en: "Voice bundle", "zh-CN": "语音包" },
			});
			expect(builtinDisplayName(localized)).toBe("MusePi 语音");
			expect(builtinDescription(localized)).toBe("语音包");
			// 没有自带文案的旧注册表单元仍走 GUI 覆盖表（ext builtin shell 有现成译文）。
			const legacy = builtin({ id: "shell", name: "shell", displayName: "Shell" });
			expect(builtinDisplayName(legacy)).toBe("MusePi 桌面外壳");
			// 两者皆无时回退 daemon 原文，不留空。
			const bare = builtin({ id: "zzz-none", name: "zzz-none", displayName: "Zzz None" });
			expect(builtinDisplayName(bare)).toBe("Zzz None");
		} finally {
			setLocale("en-US");
		}
	});

	it("counts what the pane can show, without double-counting packaged modules", () => {
		const pkg = {
			name: "foo",
			version: "1.0.0",
			path: "/plugins/foo",
			scope: "user",
			enabled: true,
			description: null,
			icon: null,
			tools: 0,
			commands: 0,
			handlers: 0,
		} satisfies PluginPackageEntry;
		const packagedModule = {
			...builtin({ id: "foo-index", name: "foo" }),
			builtin: false,
			path: "/plugins/foo/index.ts",
			source: { provider: "musepi-plugins", providerName: "Plugins", level: "user" as const },
		};
		const modules = [manageable, configurable, readonlyPack, presetPersona, installed, packagedModule];

		// official manage (2) + package (1) + standalone user module (1);
		// the module inside the package belongs to its package row.
		expect(manageablePluginCount(modules, [pkg], "list")).toBe(4);
	});
});
