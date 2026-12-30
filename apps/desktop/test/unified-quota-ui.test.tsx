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
	QuotaSummaryGrid,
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

		await act(async () => {
			setQuotaDisplayMode("remaining");
		});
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

	it("groups multi-family limits, separates pace pills from labels, deduplicates plan chips, and falls back outer ring to monthly", async () => {
		const now = Date.now();
		const reports: UsageReportView[] = [
			{
				provider: "google-antigravity",
				fetchedAt: now,
				limits: [
					{
						id: "ag-g-w",
						label: "Gemini Models · Weekly",
						window: { id: "weekly", label: "Weekly", resetsAt: now + 2 * 3_600_000 },
						amount: { unit: "percent", usedFraction: 0.4 },
						status: "ok",
					},
					{
						id: "ag-g-5h",
						label: "Gemini Models · 5-hour",
						window: { id: "5h", label: "5-hour", resetsAt: now + 24 * 60_000 },
						amount: { unit: "percent", usedFraction: 0.89 },
						status: "warning",
					},
					{
						id: "ag-c-w",
						label: "Claude and GPT models · Weekly",
						window: { id: "weekly", label: "Weekly", resetsAt: now + 6 * 86_400_000 },
						amount: { unit: "percent", usedFraction: 0.26 },
						status: "ok",
					},
					{
						id: "ag-c-5h",
						label: "Claude and GPT models · 5-hour",
						window: { id: "5h", label: "5-hour", resetsAt: now + 5 * 3_600_000 },
						amount: { unit: "percent", usedFraction: 0.02 },
						status: "ok",
					},
				],
				metadata: { source: "local-cli", engineName: "Antigravity" },
			},
			{
				provider: "opencode-go",
				fetchedAt: now,
				limits: [
					{
						id: "weekly",
						label: "Weekly limit",
						window: { id: "7d", label: "Weekly", resetsAt: now + 5 * 86_400_000 },
						amount: { unit: "percent", usedFraction: 0 },
						status: "ok",
					},
					{
						id: "rolling-5h",
						label: "5 Hour limit",
						window: { id: "5h", label: "5 Hour", resetsAt: now + 4 * 3_600_000 },
						amount: { unit: "percent", usedFraction: 0 },
						status: "ok",
					},
					{
						id: "monthly",
						label: "Monthly limit",
						window: { id: "monthly", label: "Monthly", resetsAt: now + 10 * 86_400_000 },
						amount: { unit: "percent", usedFraction: 0.74 },
						status: "ok",
					},
				],
				metadata: { source: "builtin", planType: "OpenCode Go", email: "dev@example.com" },
			},
		];
		const host = await mount(
			<QuotaSummaryGrid
				data={{
					reports: [...reports, { ...sampleReports[1] }],
					activeAccount: null,
					unreportedAccounts: [],
					disabledCredentials: [],
					reloginDeadlines: [],
					fetchedAt: now,
				}}
			/>,
		);
		const agCard = host.querySelector<HTMLElement>('[data-quota-provider="google-antigravity"]');
		expect(agCard !== null).toBe(true);
		const groups = [...(agCard?.querySelectorAll(".gui-quota-limit-group") ?? [])];
		expect(groups.length).toBe(2);
		expect(groups[0]?.querySelector(".gui-quota-group-title")?.textContent).toBe("Gemini Models");
		expect(groups[1]?.querySelector(".gui-quota-group-title")?.textContent).toBe("Claude and GPT models");
		expect(groups[0]?.querySelector(".gui-quota-meter-label")?.textContent).toBe("Weekly");
		// Pace pill sits in .gui-quota-meter-right, never inside .gui-quota-meter-label.
		expect(agCard?.querySelectorAll(".gui-quota-meter-label .gui-usage-pace-pill").length).toBe(0);
		expect((agCard?.querySelectorAll(".gui-quota-meter-right .gui-usage-pace-pill").length ?? 0) > 0).toBe(true);

		// Duplicate plan chip suppressed on opencode-go, distinct plan chip preserved on claude.
		const ocCard = host.querySelector<HTMLElement>('[data-quota-provider="opencode-go"]');
		expect(ocCard !== null).toBe(true);
		expect(ocCard?.querySelectorAll(".gui-quota-plan-chip").length).toBe(0);
		const ocOuterArc = ocCard?.querySelector('.gui-quota-ring-layer[data-ring="weekly"] .gui-quota-ring-arc');
		expect(ocOuterArc?.getAttribute("stroke-dasharray")).toContain("74");

		const claudeCard = host.querySelector<HTMLElement>('[data-quota-provider="claude"]');
		expect(claudeCard?.querySelector(".gui-quota-plan-chip")?.textContent).toBe("Max");
	});

	it("renders linear expected pace ticks mirrored between used and remaining modes", async () => {
		const now = Date.now();
		const weekMs = 7 * 86_400_000;
		const report: UsageReportView = {
			provider: "claude",
			fetchedAt: now,
			limits: [
				{
					id: "claude-week-near-reset",
					label: "Quota Pool",
					window: { id: "weekly", label: "Weekly", durationMs: weekMs, resetsAt: now + 3.5 * 86_400_000 },
					amount: { unit: "percent", usedFraction: 0.65 },
					status: "ok",
				},
			],
			metadata: { source: "builtin", planType: "pro" },
		};

		setQuotaDisplayMode("used");
		const usedHost = await mount(
			<QuotaSummaryGrid
				data={{
					reports: [report],
					activeAccount: null,
					unreportedAccounts: [],
					disabledCredentials: [],
					reloginDeadlines: [],
					fetchedAt: now,
				}}
			/>,
		);
		const usedTick = usedHost.querySelector<HTMLElement>(".gui-quota-meter-tick");
		expect(usedTick !== null).toBe(true);
		expect(usedTick?.getAttribute("data-trend")).toBe("fast");
		const usedLeft = Number.parseFloat(usedTick?.style.left ?? "0");
		expect(usedLeft).toBeGreaterThan(48);
		expect(usedLeft).toBeLessThan(52);

		await act(async () => {
			setQuotaDisplayMode("remaining");
		});
		const remHost = await mount(
			<QuotaSummaryGrid
				data={{
					reports: [report],
					activeAccount: null,
					unreportedAccounts: [],
					disabledCredentials: [],
					reloginDeadlines: [],
					fetchedAt: now,
				}}
			/>,
		);
		const remTick = remHost.querySelector<HTMLElement>(".gui-quota-meter-tick");
		expect(remTick !== null).toBe(true);
		const remLeft = Number.parseFloat(remTick?.style.left ?? "0");
		expect(remLeft).toBeCloseTo(100 - usedLeft, 0);
	});
});
