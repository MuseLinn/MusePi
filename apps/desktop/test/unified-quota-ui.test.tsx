import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import {
	getUsageQuotaController,
	QUOTA_DISPLAY_MODE_KEY,
	setQuotaDisplayMode,
	sortReportsByUrgency,
	type UsageQuotaRpc,
	type UsageReportView,
} from "@musepi/client-core/src/lib/usage-quota-store";
import {
	QuotaConcentricRing,
	QuotaPillButton,
	QuotaRosterCard,
} from "@musepi/client-ui-composer/src/composer/QuotaDisplay";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const mounted = new Set<Root>();

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
	localStorage.removeItem(QUOTA_DISPLAY_MODE_KEY);
});

async function flush(frames = 6): Promise<void> {
	await act(async () => {
		for (let i = 0; i < frames; i++) await Bun.sleep(10);
	});
}

async function mount(node: React.ReactNode): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.add(root);
	await act(async () => root.render(node));
	await flush();
	return host;
}

const sampleReports: UsageReportView[] = [
	{
		provider: "codex",
		fetchedAt: Date.now(),
		limits: [
			{
				id: "codex-5h",
				label: "5-hour",
				window: { id: "5h", label: "5-hour", resetsAt: Date.now() + 2 * 3_600_000 },
				amount: { unit: "percent", usedFraction: 0.25 },
				status: "ok",
			},
		],
		metadata: { source: "local-cli", engineName: "Codex", route: "codex", planType: "pro" },
	},
	{
		provider: "claude",
		fetchedAt: Date.now(),
		limits: [
			{
				id: "claude-5h",
				label: "5-hour",
				window: { id: "5h", label: "5-hour", resetsAt: Date.now() + 3_600_000 },
				amount: { unit: "percent", usedFraction: 0.92 },
				status: "warning",
			},
			{
				id: "claude-7d",
				label: "Weekly",
				window: { id: "weekly", label: "Weekly", resetsAt: Date.now() + 3 * 86_400_000 },
				amount: { unit: "percent", usedFraction: 0.6 },
				status: "ok",
			},
		],
		metadata: { source: "builtin", email: "dev@example.com", planType: "max" },
	},
];

describe("unified quota store and dual-ring UI", () => {
	it("deduplicates concurrent usage.reports loads per RPC client", async () => {
		let calls = 0;
		const rpc: UsageQuotaRpc = {
			request: async () => {
				calls += 1;
				await Bun.sleep(15);
				return { reports: sampleReports } as never;
			},
		};
		const ctrl = getUsageQuotaController(rpc);
		const [a, b] = await Promise.all([ctrl.load({ force: true }), ctrl.load()]);
		expect(calls).toBe(1);
		expect(a?.reports.length).toBe(2);
		expect(b?.reports.length).toBe(2);
	});

	it("sorts reports by highest utilization first and switches used/remaining rings", async () => {
		const ordered = sortReportsByUrgency(sampleReports);
		expect(ordered[0]?.provider).toBe("claude");
		expect(ordered[1]?.provider).toBe("codex");

		setQuotaDisplayMode("remaining");
		const host = await mount(
			<QuotaConcentricRing
				weeklyUsed={0.6}
				shortUsed={0.92}
				displayMode="remaining"
				size={44}
				ariaLabel="Claude quota"
			/>,
		);
		const arcs = host.querySelectorAll(".gui-quota-ring-arc");
		expect(arcs.length).toBe(2);
		expect(arcs[0]?.getAttribute("stroke-dasharray")).toContain("40");
		expect(arcs[1]?.getAttribute("stroke-dasharray")).toContain("8");
	});

	it("renders QuotaRosterCard with builtin + local-cli sources and expands row details", async () => {
		const host = await mount(
			<QuotaRosterCard
				data={{
					reports: sampleReports,
					activeAccount: null,
					unreportedAccounts: [],
					disabledCredentials: [],
					reloginDeadlines: [],
					fetchedAt: Date.now(),
				}}
				loading={false}
				onClose={() => {}}
			/>,
		);
		const rows = [...host.querySelectorAll<HTMLElement>(".gui-quota-roster-row")];
		expect(rows.length).toBe(2);
		expect(rows[0]?.dataset.quotaSource).toBe("builtin");
		expect(rows[1]?.dataset.quotaSource).toBe("local-cli");

		const trigger = rows[0]?.querySelector<HTMLButtonElement>(".gui-quota-roster-trigger");
		expect(trigger !== null && trigger !== undefined).toBe(true);
		await act(async () => {
			trigger?.click();
		});
		await flush(4);
		expect(trigger?.getAttribute("aria-expanded")).toBe("true");
	});

	it("opens QuotaPillButton roster popover on click and loads usage.reports", async () => {
		let requested = 0;
		const rpc: UsageQuotaRpc = {
			request: async method => {
				if (method === "usage.reports") {
					requested += 1;
					return { reports: sampleReports } as never;
				}
				return {} as never;
			},
		};
		const host = await mount(<QuotaPillButton rpc={rpc} />);
		const button = host.querySelector<HTMLButtonElement>(".gui-quota-pill-btn");
		expect(button !== null).toBe(true);
		await act(async () => {
			button?.click();
		});
		await flush(8);
		expect(requested).toBe(1);
		const roster = document.querySelector("[data-quota-roster]");
		expect(roster !== null).toBe(true);
	});
});
