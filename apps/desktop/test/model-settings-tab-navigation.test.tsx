import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { t } from "@musepi/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import ModelSettingsPage from "../src/plugins/ui-settings-models/page";

const mounted = new Set<Root>();

async function flush(frames = 6): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await Bun.sleep(5);
	});
}

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	window.sessionStorage.removeItem("musepi-gui-pending-model-settings-tab");
	document.body.innerHTML = "";
});

async function mountPage(): Promise<void> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	mounted.add(root);
	await act(async () => root.render(<ModelSettingsPage rpc={null} sessionId={null} />));
	await flush(10);
}

function activeTab(): string {
	const active = [...document.querySelectorAll<HTMLElement>(".gui-model-tabs .gui-seg-item")].find(
		node => node.getAttribute("aria-checked") === "true",
	);
	return active?.textContent?.trim() ?? "";
}

// W435: the bot pickers' single "本地 Agent 设置" door lands on this page's
// Local agents tab — whether Settings was closed (pending key read on mount) or
// the page had already been visited and kept alive (window event).
describe("model settings tab navigation", () => {
	it("starts on the roles tab", async () => {
		await mountPage();
		expect(activeTab()).toBe(t("general.roleModels"));
	});

	it("takes a pending local-agent tab on mount and consumes the key", async () => {
		window.sessionStorage.setItem("musepi-gui-pending-model-settings-tab", "local");
		await mountPage();
		expect(activeTab()).toBe(t("agents.localAgentsTab"));
		expect(window.sessionStorage.getItem("musepi-gui-pending-model-settings-tab")).toBeNull();
	});

	it("switches an already mounted page to local agents on the paired event", async () => {
		await mountPage();
		act(() => {
			window.dispatchEvent(new CustomEvent("musepi-gui-open-model-settings-tab", { detail: "local" }));
		});
		await flush(4);
		expect(activeTab()).toBe(t("agents.localAgentsTab"));
	});
});
