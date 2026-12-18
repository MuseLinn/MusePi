import "./happy-dom-shim";
import { afterAll, describe, expect, it } from "bun:test";
import { getLocaleSnapshot, setLocale, t } from "@musepi/client-core";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import {
	declaredInject,
	declaredProvide,
	resolvePluginEntry,
} from "../../../packages/coding-agent/src/extensibility/plugins/runtime/cordis-entry";
import { navGroups } from "../src/plugins/settings-shell/SettingsNav";
import * as secretsPlugin from "../src/plugins/ui-secrets/index";
import { apply } from "../src/plugins/ui-secrets/index";
import SecretsSettingsPage from "../src/plugins/ui-secrets/page";

const previousLocale = getLocaleSnapshot();
setLocale("zh-CN");

afterAll(() => setLocale(previousLocale));

describe("ui-secrets Cordis plugin", () => {
	it("loads as a Cordis triple rather than a bare legacy factory", () => {
		const entry = resolvePluginEntry(secretsPlugin as never);
		expect(declaredInject(entry)).toEqual(["slots"]);
		expect(declaredProvide(entry)).toEqual([]);
	});

	it("registers the settings.section entry with id secrets and takes over that page", () => {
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
				id: "secrets",
				moduleUrl: "./page.tsx",
				label: "保险库",
				icon: "key",
				order: 3,
				keywords: ["保险库", "secret", "secrets", "vault", "凭据", "密钥", "env"],
				availability: "always",
			},
		]);
		// The page keeps its own nav row: only the content is plugin-owned.
		const items = navGroups([{ id: "secrets", label: t("settings.secrets") }]).flatMap(group => group.items);
		expect(items.some(item => item.id === "ext:secrets")).toBe(false);
	});

	it("renders the vault page with the Add login entry and honors a locked vault", async () => {
		const rpc = {
			request: async (method: string) => {
				if (method === "secret.status")
					return {
						mode: "encrypted",
						count: 0,
						protectedBy: "passphrase",
						locked: true,
						reason: "missing-passphrase",
					};
				if (method === "secret.list") return { entries: [], count: 0 };
				if (method === "secret.mcpGrants") return { servers: [] };
				return {};
			},
		} as never;
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		await act(async () => {
			root.render(createElement(PromptProvider, null, createElement(SecretsSettingsPage, { rpc })));
		});
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 0));
		});
		const addLogin = [...host.querySelectorAll("button")].find(button =>
			(button.textContent ?? "").includes("添加登录"),
		);
		expect(addLogin !== undefined).toBe(true);
		expect(host.textContent).toContain("保险库已锁定");
		expect((addLogin as HTMLButtonElement).disabled).toBe(true);
		await act(async () => root.unmount());
		host.remove();
	});
});
