import "./happy-dom-shim";
import { afterEach, describe, expect, test } from "bun:test";
import { setLocale } from "@musepi/client-core";
import type { RemoteHost } from "@musepi/client-core/src/lib/remote-hosts";
import { InstanceManagerDialog } from "@musepi/client-ui-connection/src/client/InstanceManagerDialog";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

/**
 * Keyboard, focus order and containment for the two-axis dialog.
 *
 * Escape must close the dialog itself, not an inner panel: the manager is one
 * surface with two sections, so an Escape that only collapsed a section would
 * leave the user pressing it twice for one intent. Focus order follows reading
 * order, which is the order the axes are stated in.
 */

setLocale("zh-CN");

const mounted = new Set<Root>();

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
	delete (globalThis as { musepiShell?: unknown }).musepiShell;
});

const HOSTS: RemoteHost[] = [{ id: "h1", label: "build-box", url: "ws://192.168.1.20:8300" }];

async function render(overrides: Partial<Parameters<typeof InstanceManagerDialog>[0]> = {}): Promise<{
	closes: number;
	host: HTMLElement;
}> {
	const state = { closes: 0 };
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.add(root);
	await act(async () => {
		root.render(
			<InstanceManagerDialog
				open
				onClose={() => {
					state.closes += 1;
				}}
				rpc={{ request: async () => ({ hosts: [], sshfs: true }) } as never}
				connected
				daemonUrl="ws://127.0.0.1:8300"
				hosts={HOSTS}
				onSwitchHost={() => {}}
				onAddTarget={() => {}}
				onRemoveHost={() => {}}
				onDisconnect={() => {}}
				onOpenDisclaimer={() => {}}
				{...overrides}
			/>,
		);
		await Bun.sleep(20);
	});
	return { closes: state.closes, host };
}

const dialog = (): HTMLElement => document.body.querySelector(".gui-dialog") as HTMLElement;

describe("keyboard and containment", () => {
	test("Escape closes the dialog rather than an inner panel", async () => {
		let closes = 0;
		await render({
			onClose: () => {
				closes += 1;
			},
		});
		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		expect(closes).toBe(1);
		// The surface survives the press: nothing collapsed.
		expect(document.body.querySelectorAll(".gui-loc-section")).toHaveLength(1);
	});

	test("focus starts inside the dialog, not on the page behind it", async () => {
		await render();
		expect(dialog().contains(document.activeElement)).toBe(true);
	});

	test("focus order starts inside the instance surface", async () => {
		await render();
		const focusable = Array.from(
			dialog().querySelectorAll<HTMLElement>(
				'button:not([disabled]), input, select, [tabindex]:not([tabindex="-1"])',
			),
		);
		// The dialog owns one axis now, so every focusable control belongs to it.
		expect(focusable.length).toBeGreaterThan(0);
		// The add form and the list live inside the one section; the dialog head's
		// close button and the footer's two actions are deliberately outside it.
		const inside = focusable.filter(node => node.closest(".gui-loc-section") !== null);
		expect(inside.length).toBeGreaterThan(0);
		expect(focusable.length - inside.length).toBeLessThanOrEqual(3);
	});

	test("a section is reachable by its own heading id", async () => {
		await render();
		// `aria-labelledby` pointing at nothing is the silent a11y regression.
		const sections = Array.from(document.body.querySelectorAll<HTMLElement>(".gui-loc-section"));
		expect(sections).toHaveLength(1);
		for (const section of sections) {
			const id = section.getAttribute("aria-labelledby");
			expect(id === null).toBe(false);
			expect(document.getElementById(id as string) === null).toBe(false);
		}
	});

	test("the remove control is keyboard reachable, not hover-only", async () => {
		await render();
		const remove = document.body.querySelector<HTMLButtonElement>(".gui-loc-remove");
		expect(remove === null).toBe(false);
		// Hover reveal without `:focus-visible` is the defect M86 named; the
		// class is styled by both, and the element must be a real button.
		expect(remove?.tagName).toBe("BUTTON");
		expect(remove?.disabled).toBe(false);
	});
});

describe("no nested scroller", () => {
	test("the embedded list does not declare its own scroll box", async () => {
		// Inside the dialog body, a scrolling list would be the nested-scrollbar
		// shape M80's contract forbids.
		await render();
		for (const list of Array.from(document.body.querySelectorAll<HTMLElement>(".gui-loc-list"))) {
			expect(list.classList.contains("gui-loc-list--scroll")).toBe(false);
		}
	});

	test("the dialog body is the one scroller and it declares both axes", async () => {
		await render();
		const body = document.body.querySelector(".gui-instance-manager-body");
		expect(body === null).toBe(false);
		const css = await Bun.file(new URL("../src/styles/gui-chrome.css", import.meta.url)).text();
		const rule = css.slice(css.indexOf(".gui-instance-manager-body {"));
		const block = rule.slice(0, rule.indexOf("}"));
		expect(block).toContain("overflow-y: auto");
		expect(block).toContain("overflow-x: clip");
		expect(block).toContain("overscroll-behavior: contain");
	});

	test("the dialog width rule is declared once", async () => {
		// Two declarations at equal specificity make the winner depend on sheet
		// order — the exact failure the shortcuts dialog recorded.
		const css = await Bun.file(new URL("../src/styles/gui-chrome.css", import.meta.url)).text();
		const matches = css.match(/\.gui-dialog\.gui-dialog--instance-manager\s*\{/g) ?? [];
		expect(matches).toHaveLength(1);
	});
});
