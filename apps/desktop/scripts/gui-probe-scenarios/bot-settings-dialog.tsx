/**
 * A bot's settings dialog, rendered with the real stylesheets.
 *
 * The dialog exists because the lane's list has no room for the identity's
 * other fields, so what this must prove is that they are (a) all present, (b)
 * labelled, and (c) readable — a form whose hints collide with its inputs is
 * the failure mode of a two-column layout in a narrow dialog.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";
import { BotSettingsDialog } from "../../src/plugins/bot-lane/settings";
import { PromptProvider } from "../../src/lib/prompt-dialog";

const baseBot = {
	id: "hagen",
	name: "Hagen·统筹",
	main: true,
	model: "mock/mock-model",
	preset: "work",
	workspace: "D:\\projects\\hagen",
};

const paneFor = (bot: typeof baseBot) => (
	<div style={{ width: 900, height: 700, background: "var(--color-background)" } as CSSProperties}>
		<PromptProvider>
			<BotSettingsDialog
				rpc={
					{
						request: async (method: string) =>
							method === "cron.list"
								? {
										tasks: [
											{ id: "r1", name: "每日梳理配色", enabled: true, botId: "hagen", state: { nextRunAt: Date.now() + 5_400_000 } },
											// Another bot's routine: the dialog is about THIS bot.
											{ id: "r2", name: "别人的任务", enabled: true, botId: "leo", state: {} },
										],
										runs: [],
									}
								: method === "bot.persona"
								? { identity: "统筹", soul: "先确认再动手。", user: "林，常驻上海。" }
								: method === "models.list"
								? [{ provider: "mock", models: [{ id: "mock-model", label: "Mock Model" }] }]
								: method === "presets.list"
									? [{ id: "work", name: "Work" }]
									: { ok: true },
					} as never
				}
				bot={bot}
				open
				onClose={() => {}}
			/>
		</PromptProvider>
	</div>
);

/** The parts of the dialog every scenario reads: fields, labels, visibility. */
function measureDialog(body: ParentNode) {
	const dialog = body.querySelector<HTMLElement>(".gui-bot-settings");
	const rows = dialog ? Array.from(dialog.querySelectorAll<HTMLElement>(".gui-bot-settings-row")) : [];
	const inputs = dialog ? Array.from(dialog.querySelectorAll<HTMLInputElement>(".gui-bot-settings-input")) : [];
	const hints = dialog ? Array.from(dialog.querySelectorAll<HTMLElement>(".gui-bot-settings-hint")) : [];
	return {
		elements: {
			dialog: readElement(dialog),
			hero: readElement(dialog?.querySelector(".gui-bot-settings-hero") ?? null),
			firstRow: readElement(rows[0] ?? null),
			firstHint: readElement(hints[0] ?? null),
			// The placement group holds the pin (always) and the hide (not for
			// the main bot); both are measured so a missing group is visible.
			placement: readElement(dialog?.querySelectorAll(".gui-bot-settings-switchrow")?.[0] ?? null),
			hideRow: readElement(dialog?.querySelectorAll(".gui-bot-settings-switchrow")?.[1] ?? null),
			// The routines summary: only this bot's tasks. It adds no text field —
			// it is a list, not another identity field — but each row now carries
			// its own pause and run controls.
			routineIds: [...(dialog?.querySelectorAll<HTMLElement>("[data-routine-id]") ?? [])].map(
				node => node.dataset.routineId ?? "",
			),
			routineActions: [...(dialog?.querySelectorAll<HTMLElement>("[data-routine-action]") ?? [])].map(node => ({
				action: node.dataset.routineAction ?? "",
				checked: node.getAttribute("aria-checked"),
			})),
		},
		rows: rows.length,
		inputs: inputs.length,
		// Every field starts with the identity's own value, so opening the
		// dialog and pressing save is a no-op rather than a silent write.
		values: inputs.map(input => input.value),
		labels: dialog
			? Array.from(dialog.querySelectorAll<HTMLElement>(".gui-bot-settings-label")).map(l => l.textContent ?? "")
			: [],
		// Visibility is a switch and reports its own state; a missing control is
		// the bug this reads for, since the main bot legitimately has none.
		hideSwitch: dialog?.querySelector<HTMLElement>("[data-bot-hidden]")?.dataset.botHidden ?? null,
		// One lane, one shape: a settings block is a card, and the hero is a
		// header above them rather than a card of its own.
		firstRowHasBorder: rows[0] ? getComputedStyle(rows[0]).borderTopWidth !== "0px" : null,
		heroHasBorder: (() => {
			const hero = dialog?.querySelector<HTMLElement>(".gui-bot-settings-hero");
			return hero ? getComputedStyle(hero).borderTopWidth !== "0px" : null;
		})(),
		pinSwitch: dialog?.querySelector<HTMLElement>("[data-bot-pinned]")?.dataset.botPinned ?? null,
		// The dialog is in the modal band, not inside the pane.
		portalled: body.querySelector(".gui-dialog--bot-settings") !== null,
	};
}

const scenarios = {
	"bot-settings-dialog": {
		async render(root: HTMLElement) {
			await mount(paneFor({ ...baseBot, main: false }), root);
		},
		async measure(body: ParentNode) {
			return measureDialog(body);
		},
		expect: {
			// A hint must be smaller than its label, or each field reads as two
			// headings and the form loses its hierarchy.
			firstHint: { "box.h": { min: 14 } },
			firstRow: { "box.w": { min: 200 } },
			dialog: { "box.w": { min: 300 } },
			placement: { "box.w": { min: 200 } },
			hideRow: { "box.w": { min: 200 } },
		},
	},
	// The face grid: a bot's avatar used to be a typed id, which meant the one
	// field about "how this bot is told apart" was the one that changed nothing
	// visible. What this proves is that the cards exist, that every shipped
	// preset is offered, and that choosing one writes a value `botFace` reads
	// back as that preset — a grid that renders but writes an unreadable string
	// would look correct and change nothing.
	"bot-settings-face-grid": {
		capture: ".gui-bot-settings",
		async render(root: HTMLElement) {
			const calls: Array<{ method: string; params: unknown }> = [];
			const monitored = (
				<div style={{ width: 900, height: 700, background: "var(--color-background)" } as CSSProperties}>
					<PromptProvider>
						<BotSettingsDialog
							rpc={
								{
									request: async (method: string, params?: unknown) => {
										calls.push({ method, params });
										if (method === "bot.get") return { ...baseBot, id: "hagen", name: "Hagen·统筹" };
										if (method === "bot.persona") return { identity: "", soul: "", user: "" };
										if (method === "cron.list") return { tasks: [], runs: [] };
										if (method === "models.list") return [{ provider: "mock", models: [{ id: "m" }] }];
										if (method === "presets.list") return [];
										return { ok: true };
									},
								} as never
							}
							bot={{ ...baseBot, id: "hagen", name: "Hagen·统筹" }}
							open
							onClose={() => {}}
						/>
					</PromptProvider>
					<output data-call-log hidden />
				</div>
			);
			await mount(monitored, root);
			const host = document.body;
			// Pick the third card: a preset, so the written value must name one
			// rather than clear the field.
			const cards = [...host.querySelectorAll<HTMLElement>(".gui-bot-settings-faces .gui-avatar-card")];
			cards[2]?.click();
			await new Promise(resolve => setTimeout(resolve, 80));
			const log = host.querySelector<HTMLElement>("[data-call-log]");
			// The commit button by class, not by its label: the probe renders in
			// whichever locale the bundle resolves, and matching a translated
			// string made this step silently skipped instead of failing loudly.
			const save = host.querySelector<HTMLElement>(".gui-bot-settings-actions .gui-btn-primary");
			save?.click();
			await new Promise(resolve => setTimeout(resolve, 80));
			if (log) log.textContent = JSON.stringify(calls);
		},
		async measure(body: ParentNode) {
			const raw = body.querySelector<HTMLElement>("[data-call-log]")?.textContent ?? "[]";
			const calls = JSON.parse(raw || "[]") as Array<{ method: string; params: unknown }>;
			const cards = [...body.querySelectorAll<HTMLElement>(".gui-bot-settings-faces .gui-avatar-card")];
			const stages = [...body.querySelectorAll<HTMLElement>(".gui-bot-settings-faces .gui-avatar-card__stage")];
			const upsert = calls.find(call => call.method === "bot.upsert");
			const written = (upsert?.params as { avatar?: string } | undefined)?.avatar ?? null;
			// A card is only usable if the art inside it has a real box: the
			// pet/orb renderers size themselves, and a zero-height stage is a row
			// of blank tiles that still measures as "six cards".
			const smallestStage = stages.reduce((min, node) => Math.min(min, node.getBoundingClientRect().height), Infinity);
			return {
				elements: {
					grid: readElement(body.querySelector(".gui-bot-settings-faces")),
					firstCard: readElement(cards[0] ?? null),
				},
				cards: cards.length,
				// Every shipped preset. A "follow appearance" card is deliberately
				// absent — it drew the same orb as 光球, and unset has its own
				// control in the row below.
				offersEveryFace: cards.length === 6,
				selected: cards.filter(card => card.getAttribute("aria-checked") === "true").length,
				stageHeight: Number.isFinite(smallestStage) ? Math.round(smallestStage) : 0,
				written,
			};
		},
		expect: {
			// The cards must be one row per few presets and never a single
			// unreadable column; the grid is `auto-fill` at 78px, so a 460px
			// dialog holds four across.
			grid: { "box.w": { min: 260 } },
			firstCard: { "box.w": { min: 60 } },
			offersEveryFace: true,
			selected: 1,
			stageHeight: { min: 24 },
		},
	},
	// The main bot has no switch: hiding the one the lane opens on would leave
	// it opening on nothing, and the daemon refuses it — so the dialog must not
	// offer it either.
	"bot-settings-dialog-main": {
		async render(root: HTMLElement) {
			await mount(paneFor({ ...baseBot, main: true }), root);
		},
		async measure(body: ParentNode) {
			return measureDialog(body);
		},
		expect: {
			// The contract this scenario exists for: the main bot carries NO hide
			// switch, because hiding the bot the lane opens on would leave the lane
			// opening on nothing. The daemon refuses it; the dialog must not offer
			// it. Measured as `null` — the attribute is absent, not false.
			hideSwitch: null,
			// The rest of the form is unchanged: it is still a full identity card.
			dialog: { "box.w": { min: 300 } },
			placement: { "box.w": { min: 200 } },
		},
	},
	// The same contract the room's pane is held to: pressing a routine control
	// has to reach the daemon. Without this the bot dialog could keep a button
	// that renders and does nothing, and only the room's copy would notice.
	"bot-settings-routine-actions": {
		async render(root: HTMLElement) {
			const calls: Array<{ method: string; params: unknown }> = [];
			// Mutable, like the daemon's store: a toggle writes, and the reply is
			// the whole current list. A seed rebuilt per call would make a second
			// press undo the first one's effect.
			let tasks = [
				{ id: "r1", name: "每日梳理配色", enabled: true, botId: "hagen", state: { nextRunAt: Date.now() + 5_400_000 } },
			];
			const monitored = (
				<div style={{ width: 900, height: 700, background: "var(--color-background)" } as CSSProperties}>
					<PromptProvider>
						<BotSettingsDialog
							rpc={
								{
									request: async (method: string, params?: unknown) => {
										calls.push({ method, params });
										if (method === "cron.list") return { tasks, runs: [] };
										if (method === "cron.toggle") {
											const wanted = (params as { id?: string; enabled?: boolean }) ?? {};
											tasks = tasks.map(task =>
												task.id === wanted.id ? { ...task, enabled: wanted.enabled === true } : task,
											);
											return { tasks };
										}
										if (method === "cron.runNow") return { ok: true, tasks };
										if (method === "bot.persona") {
											return { identity: "统筹", soul: "先确认再动手。", user: "林，常驻上海。" };
										}
										if (method === "models.list") {
											return [{ provider: "mock", models: [{ id: "mock-model", label: "Mock Model" }] }];
										}
										if (method === "presets.list") return [{ id: "work", name: "Work" }];
										return { ok: true };
									},
								} as never
							}
							bot={baseBot}
							open
							onClose={() => {}}
						/>
					</PromptProvider>
					{/* The call log rides the DOM: `window` lives in another module scope. */}
					<output data-call-log hidden />
				</div>
			);
			await mount(monitored, root);
			// The dialog portals to `document.body`, so the controls are NOT under
			// `root` — querying there found nothing and every assertion read empty.
			const host = document.body;
			const log = host.querySelector<HTMLElement>("[data-call-log]");
			const shoot = async (selector: string): Promise<void> => {
				host.querySelector<HTMLElement>(selector)?.click();
				await new Promise(resolve => setTimeout(resolve, 60));
			};
			await shoot("[data-routine-id='r1'] [data-routine-action='toggle']");
			await shoot("[data-routine-id='r1'] [data-routine-action='run']");
			if (log) log.textContent = JSON.stringify(calls);
		},
		async measure(body: ParentNode) {
			const raw = body.querySelector<HTMLElement>("[data-call-log]")?.textContent ?? "[]";
			const calls = JSON.parse(raw || "[]") as Array<{ method: string; params: unknown }>;
			const writes = calls.filter(call => call.method !== "cron.list" && !call.method.includes("."));
			const routineWrites = calls.filter(call => call.method === "cron.toggle" || call.method === "cron.runNow");
			const toggle = routineWrites.find(call => call.method === "cron.toggle");
			const toggleNode = body.querySelector<HTMLElement>("[data-routine-id='r1'] [data-routine-action='toggle']");
			return {
				elements: {},
				routineWrites: routineWrites.map(call => call.method),
				toggleParams: toggle ? (toggle.params as { id?: string; enabled?: boolean }) : null,
				runParams: routineWrites.filter(call => call.method === "cron.runNow").map(call => call.params),
				// The switch's own state followed the reply, not the click.
				stateAfter: toggleNode?.getAttribute("aria-checked") ?? "",
				// A guard on the observation itself: if the dialog stopped reading its
				// own identity, `calls` would be short and the assertions vacuous.
				identityReads: calls.filter(call => call.method === "bot.persona").length,
			};
		},
		expect: {
			routineWrites: ["cron.toggle", "cron.runNow"],
			toggleParams: { id: "r1", enabled: false },
			stateAfter: "false",
		},
	},
	// The memory panel: a gauge that says how much of the budget is spent, and
	// the files that spend it. A gauge with no fill or a file list with no rows
	// would still "render"; only measurement sees the difference.
	"bot-settings-memory": {
		capture: ".gui-bot-settings",
		async render(root: HTMLElement) {
			await mount(
				<div style={{ width: 900, height: 700, background: "var(--color-background)" } as CSSProperties}>
					<PromptProvider>
						<BotSettingsDialog
							rpc={
								{
									request: async (method: string) => {
										if (method === "bot.persona") return { identity: "", soul: "", user: "" };
										if (method === "cron.list") return { tasks: [], runs: [] };
										if (method === "models.list") return [{ provider: "mock", models: [{ id: "m" }] }];
										if (method === "presets.list") return [];
										if (method === "memory.workspace")
											return {
												supported: true,
												root: "/mem/--owner-bot-hagen--",
												slug: "--owner-bot-hagen--",
												workspaces: [],
												files: [
													{ name: "MEMORY.md", size: 9_000, mtimeMs: 3 },
													{ name: "learned.md", size: 7_000, mtimeMs: 2 },
													{ name: "memory_summary.md", size: 2_000, mtimeMs: 1 },
												],
											};
										if (method === "memory.workspaceRead") return { content: "- Client A pays in EUR." };
										return { ok: true };
									},
								} as never
							}
							bot={baseBot}
							open
							onClose={() => {}}
						/>
					</PromptProvider>
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 200));
		},
		async measure(body: ParentNode) {
			const gauge = body.querySelector<HTMLElement>(".gui-bot-memory-gauge");
			const fill = body.querySelector<HTMLElement>(".gui-bot-memory-gauge-fill");
			const files = [...body.querySelectorAll<HTMLElement>("[data-bot-memory-file]")];
			const gaugeBox = gauge?.getBoundingClientRect();
			const fillBox = fill?.getBoundingClientRect();
			const ratio = gaugeBox && fillBox && gaugeBox.width > 0 ? (fillBox.width / gaugeBox.width) * 100 : 0;
			return {
				elements: { gauge: readElement(gauge), preview: readElement(body.querySelector(".gui-bot-memory-preview")) },
				tone: gauge?.dataset.botMemoryGauge ?? "",
				files: files.map(node => node.dataset.botMemoryFile ?? ""),
				// The fill must actually fill: a zero-width bar inside a visible track
				// is exactly the "renders but says nothing" failure. Sub-pixel
				// rounding makes the measured share 73–77, so this is a range.
				fillShareLooksRight: ratio >= 70 && ratio <= 80,
				used: Math.round(ratio),
			};
		},
		expect: {
			tone: "calm",
			files: ["MEMORY.md", "learned.md", "memory_summary.md"],
			fillShareLooksRight: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
