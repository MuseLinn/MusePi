import "./happy-dom-shim";
import { afterEach, describe, expect, test } from "bun:test";
import { QUOTA_DISPLAY_MODE_KEY, setQuotaDisplayMode } from "@musepi/client-core/src/lib/usage-quota-store";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Menu, type TraySnapshot } from "../src/tray-menu-main";

const roots = new Set<Root>();

async function renderMenu(snap: TraySnapshot): Promise<HTMLDivElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.add(root);
	await act(async () => {
		root.render(<Menu snap={snap} />);
	});
	return host;
}

afterEach(async () => {
	for (const root of roots) {
		await act(async () => {
			root.unmount();
		});
	}
	roots.clear();
	document.body.innerHTML = "";
	localStorage.removeItem(QUOTA_DISPLAY_MODE_KEY);
});

describe("tray menu unified subscription usage", () => {
	test("renders builtin and local-cli reports sorted by urgency with badges and synced display mode", async () => {
		const now = Date.now();
		const snap: TraySnapshot = {
			usage: {
				totalTokens: 120_000,
				totalCost: 0.42,
				reports: [
					{
						provider: "anthropic",
						fetchedAt: now,
						limits: [
							{
								id: "anth-5h",
								label: "5-hour",
								window: { id: "5h", label: "5-hour", resetsAt: now + 3_600_000 },
								amount: { unit: "percent", used: 35, usedFraction: 0.35 },
							},
						],
						metadata: { source: "builtin", email: "dev@example.com", planType: "max" },
					},
					{
						provider: "codex",
						fetchedAt: now,
						limits: [
							{
								id: "codex-5h",
								label: "5-hour",
								window: { id: "5h", label: "5-hour", resetsAt: now + 7_200_000 },
								amount: { unit: "percent", used: 62, usedFraction: 0.62, remainingFraction: 0.38 },
							},
						],
						metadata: {
							source: "local-cli",
							engineName: "Codex",
							profileName: "Work",
							planType: "pro",
							stale: true,
						},
					},
				],
			},
		};

		const host = await renderMenu(snap);
		const cards = Array.from(host.querySelectorAll<HTMLElement>(".gui-tray-menu__provider"));
		expect(cards).toHaveLength(2);
		expect(cards[0]?.dataset.quotaSource).toBe("local-cli");
		expect(cards[0]?.textContent).toContain("Codex");
		expect(cards[0]?.textContent).toContain("Pro");
		expect(cards[0]?.textContent).toContain("Work");
		expect(cards[0]?.querySelector(".gui-tray-menu__stale-chip") !== null).toBe(true);
		expect(cards[0]?.querySelector(".gui-tray-menu__win-pct")?.textContent).toContain("62%");

		expect(cards[1]?.dataset.quotaSource).toBe("builtin");
		expect(cards[1]?.textContent).toContain("Anthropic");
		expect(cards[1]?.textContent).toContain("Max");
		expect(cards[1]?.textContent).toContain("dev@example.com");
		expect(cards[1]?.querySelector(".gui-tray-menu__win-pct")?.textContent).toContain("35%");

		await act(async () => {
			setQuotaDisplayMode("remaining");
		});
		expect(cards[0]?.querySelector(".gui-tray-menu__win-pct")?.textContent).toContain("38%");
		expect(cards[1]?.querySelector(".gui-tray-menu__win-pct")?.textContent).toContain("65%");
		const codexBar = cards[0]?.querySelector<HTMLElement>(".gui-tray-menu__limit-bar");
		expect(codexBar?.style.width).toBe("62%");
	});

	test("falls back to legacy accounts projection when reports are absent", async () => {
		const snap: TraySnapshot = {
			usage: {
				totalTokens: 50_000,
				totalCost: 0.12,
				accounts: [
					{
						provider: "opencode-go",
						plan: "OpenCode Go",
						windows: [
							{
								label: "WEEKLY LIMIT",
								windowLabel: "WEEKLY",
								accounts: [{ label: "account 1", used: 41, fraction: 0.41, resetsIn: 58 * 3_600_000 }],
							},
						],
					},
				],
			},
		};

		const host = await renderMenu(snap);
		const cards = Array.from(host.querySelectorAll<HTMLElement>(".gui-tray-menu__provider"));
		expect(cards).toHaveLength(1);
		expect(cards[0]?.textContent).toContain("opencode-go");
		expect(cards[0]?.textContent).toContain("OpenCode Go");
		expect(cards[0]?.querySelector(".gui-tray-menu__win-pct")?.textContent).toContain("41%");
		expect(cards[0]?.querySelector(".gui-tray-menu__source-chip") === null).toBe(true);
	});
});
