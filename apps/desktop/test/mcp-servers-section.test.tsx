import "./happy-dom-shim";
import { describe, expect, test } from "bun:test";
import { setLocale, t } from "@musepi/client-core";
import { McpServersSection } from "@musepi/client-ui-settings-form/src/client/mcp-servers";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";

setLocale("zh-CN");

describe("McpServersSection header actions", () => {
	test("renders copy config path, import, and add buttons and submits mcp.servers.add", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		let imported = 0;
		const rpc = {
			request: async (method: string, params?: unknown) => {
				calls.push({ method, params });
				if (method === "mcp.servers.list") {
					return { configPath: "C:\\Users\\demo\\.musepi\\mcp.json", servers: [] };
				}
				if (method === "mcp.servers.add") {
					return { ok: true, name: (params as { name: string }).name };
				}
				return { extensions: [] };
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					createElement(McpServersSection, {
						rpc,
						defaultOpen: false,
						onImport: () => {
							imported += 1;
						},
					}),
				);
			});
			await act(async () => {
				await Bun.sleep(20);
			});

			const copyBtn = host.querySelector<HTMLButtonElement>(
				`button[aria-label="${t("settings.mcpCopyConfigPath")}"]`,
			);
			expect(copyBtn !== null).toBe(true);
			const importBtn = host.querySelector<HTMLButtonElement>(`button[aria-label="${t("settings.mcpImport")}"]`);
			expect(importBtn !== null).toBe(true);
			await act(async () => importBtn?.click());
			expect(imported).toBe(1);

			const addBtn = host.querySelector<HTMLButtonElement>("[data-mcp-add-button]");
			expect(addBtn !== null).toBe(true);
			await act(async () => addBtn?.click());
			await act(async () => {
				await Bun.sleep(20);
			});

			const nameInput = document.querySelector<HTMLInputElement>(
				`input[placeholder="${t("settings.mcpAddNamePlaceholder")}"]`,
			);
			const urlInput = document.querySelector<HTMLInputElement>('input[placeholder="https://example.com/mcp"]');
			expect(nameInput !== null).toBe(true);
			expect(urlInput !== null).toBe(true);

			const setValue = (el: HTMLInputElement, value: string): void => {
				const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
				setter?.call(el, value);
				el.dispatchEvent(new Event("input", { bubbles: true }));
			};
			await act(async () => {
				setValue(nameInput!, "docs-mcp");
				setValue(urlInput!, "https://docs.example.com/mcp");
			});
			const submitBtn = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
				b => b.textContent === t("settings.mcpAddSubmit"),
			);
			expect(submitBtn !== undefined).toBe(true);
			await act(async () => submitBtn?.click());
			await act(async () => {
				await Bun.sleep(20);
			});

			const addCall = calls.find(c => c.method === "mcp.servers.add");
			expect(addCall?.params).toEqual({ name: "docs-mcp", url: "https://docs.example.com/mcp" });
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});
});
