/**
 * A room's settings dialog.
 *
 * Two things must be true at a glance: the shared notice reads as the whole
 * room's instruction (not a member's persona), and "who answers" offers the
 * four rules with the chosen one visibly selected.
 */
import type { CSSProperties } from "react";
import { RoomSettingsPane } from "../../src/plugins/bot-lane/room-settings";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

const room = {
	id: "design",
	name: "设计组",
	memberIds: ["hagen", "leo", "dan"],
	members: [
		{ id: "hagen", name: "Hagen·统筹" },
		{ id: "leo", name: "Leo·研发" },
		{ id: "dan", name: "蛋总·HR" },
	],
	bulletin: "只在工作日回复。跨模块的改动先找 Hagen 编排。",
	responder: { kind: "member" as const, botId: "hagen" },
	hidden: true,
	busyBotId: "leo",
	todos: [
		{ id: "t1", text: "整理 r15 的配色改动", createdAt: 1 },
		{ id: "t2", text: "把发布说明补齐", createdAt: 2 },
		{ id: "t3", text: "回复 Hagen 的评审", done: true, createdAt: 3 },
	],
};

// A two-person room: the responder rule is never consulted, so the pane shows a
// sentence instead of a segmented control the person could set and never see
// take effect.
const directRoom = {
	id: "dm-hagen-leo",
	name: "Hagen ↔ Leo",
	memberIds: ["hagen", "leo"],
	members: [
		{ id: "hagen", name: "Hagen·统筹" },
		{ id: "leo", name: "Leo·研发" },
	],
	dm: true,
	responder: { kind: "member" as const, botId: "hagen" },
};

const directHost = (
	<div
		style={
			{
				display: "flex",
				justifyContent: "flex-end",
				width: 760,
				height: 720,
				background: "var(--color-background)",
				padding: 12,
			} as CSSProperties
		}
	>
		<RoomSettingsPane
			rpc={{ request: async () => null } as never}
			room={directRoom}
			bots={[
				{ id: "hagen", name: "Hagen·统筹" },
				{ id: "leo", name: "Leo·研发" },
			]}
			onClose={() => {}}
			onOpenBot={() => {}}
		/>
	</div>
);

const host = (
	<div
		style={
			{
				display: "flex",
				justifyContent: "flex-end",
				width: 760,
				height: 720,
				background: "var(--color-background)",
				padding: 12,
			} as CSSProperties
		}
	>
		<RoomSettingsPane
			rpc={
				{
					request: async (method: string) =>
						method === "cron.list"
							? {
									tasks: [
										// Two of this room's bots, one routine each, plus one
										// from a bot OUTSIDE the room: the filter is membership,
										// not "any routine that exists".
										{
											id: "r1",
											name: "每日梳理配色",
											enabled: true,
											botId: "leo",
											state: { nextRunAt: Date.now() + 3_600_000 },
										},
										{ id: "r2", name: "周五出周报", enabled: false, botId: "hagen", state: {} },
										{
											id: "r3",
											name: "别人的任务",
											enabled: true,
											botId: "outsider",
											state: { nextRunAt: Date.now() },
										},
									],
									runs: [],
								}
							: room,
				} as never
			}
			room={room}
			bots={[
				{ id: "hagen", name: "Hagen·统筹" },
				{ id: "leo", name: "Leo·研发" },
				{ id: "dan", name: "蛋总·HR" },
				{ id: "ruanqing", name: "阮青·画师" },
			]}
			onClose={() => {}}
			onOpenBot={() => {}}
		/>
	</div>
);

const scenarios = {
	"bot-room-settings": {
		async render(root: HTMLElement) {
			await mount(host, root);
			// The pane is taller than any reasonable window, so the screenshot
			// must show the BOTTOM of the form: the routines and the visibility
			// switch live there, and a capture of the top proves nothing about
			// them. Scrolling here does not affect the width/height assertions.
			// A 720px pane forces the body to scroll, which is the real shape on a
			// normal window; then park it at the end so the capture shows the
			// routines and the visibility switch rather than the members.
			const body = root.querySelector<HTMLElement>(".gui-room-settings-body");
			if (body) body.scrollTop = body.scrollHeight;
		},
		async measure(body: ParentNode) {
			const dialog = body.querySelector<HTMLElement>(".gui-room-settings");
			// Reveal the roster's hover action so the capture shows it: it is
			// transparent until hover, which a screenshot cannot perform.
			for (const node of dialog?.querySelectorAll<HTMLElement>("[data-member-open]") ?? []) {
				node.style.opacity = "1";
			}
			const rules = dialog ? [...dialog.querySelectorAll<HTMLElement>("[data-rule]")] : [];
			const selected = rules.find(rule => rule.getAttribute("aria-checked") === "true");
			const picker = dialog?.querySelector<HTMLSelectElement>("select");
			return {
				elements: {
					dialog: readElement(dialog),
					notice: readElement(dialog?.querySelector(".gui-room-settings-textarea") ?? null),
					firstRule: readElement(rules[0] ?? null),
					routineRunButton: readElement(dialog?.querySelector("[data-routine-action='run']") ?? null),
					routineToggle: readElement(dialog?.querySelector("[data-routine-action='toggle']") ?? null),
					hideRow: readElement(dialog?.querySelector(".gui-room-settings-switch") ?? null),
					// The shared list's header and its one input, so a collapsed or
					// missing list is a failed expectation rather than a photo.
					todoHead: readElement(dialog?.querySelector(".gui-room-settings-todos-head") ?? null),
					todoInput: readElement(
						dialog?.querySelector<HTMLElement>(".gui-room-settings-todos")?.nextElementSibling ?? null,
					),
				},
				rules: rules.map(rule => rule.dataset.rule ?? ""),
				selectedRule: selected?.dataset.rule ?? null,
				// The member rule names a bot, so a picker must be present with the
				// room's own members as its options.
				pickerOptions: picker ? [...picker.options].map(option => option.value) : [],
				pickerHeight: picker ? Math.round(picker.getBoundingClientRect().height) : 0,
				noticeText: (dialog?.querySelector<HTMLTextAreaElement>(".gui-room-settings-textarea")?.value ?? "").slice(
					0,
					12,
				),
				// Members: the room's three plus the one bot that could join, each
				// ticked state readable from `aria-checked`.
				// Visibility: a switch, and the only row whose control is not a
				// field. Its state must be readable, and it must sit in the same
				// column as the other labels rather than drifting to the edge.
				hideSwitch: dialog?.querySelector<HTMLElement>("[data-room-hidden]")?.dataset.roomHidden ?? null,
				// The roster's revealed action: one per known member, and it is a
				// target even while transparent (hover reveals it, focus reaches it).
				memberOpens: [...(dialog?.querySelectorAll<HTMLElement>("[data-member-open]") ?? [])].map(
					node => node.dataset.memberOpen ?? "",
				),
				// The shared list: open items first, completed last and struck
				// through. Measured by state rather than by order alone, because a
				// list that only LOOKS sorted would still put a ticked item above
				// an open one when the person is scanning for work.
				// Who is talking, read from the roster: the same fact the lane's row
				// shows, and the roster is where the whole room is visible.
				busyMember: dialog?.querySelector<HTMLElement>(".gui-room-settings-member-busy")?.textContent ?? null,
				// The room's routines: membership decides, so the outsider's task
				// must not appear, and a paused one says so instead of a time.
				routineIds: [...(dialog?.querySelectorAll<HTMLElement>("[data-routine-id]") ?? [])].map(
					node => node.dataset.routineId ?? "",
				),
				routineWhens: [...(dialog?.querySelectorAll<HTMLElement>(".gui-room-settings-routine-when") ?? [])].map(
					node => node.textContent ?? "",
				),
				// The two per-row actions. Their presence is the feature: a
				// read-only list rendered the name and the time and nothing else.
				routineActions: [...(dialog?.querySelectorAll<HTMLElement>("[data-routine-action]") ?? [])].map(node => ({
					action: node.dataset.routineAction ?? "",
					enabled: node.getAttribute("aria-checked"),
					disabled: (node as HTMLButtonElement).disabled,
					// The accessible name. These two controls are glyphs, so a missing
					// label means a screen reader announces "button" — and the toggle's
					// name has to follow its state, or a paused routine is announced
					// as "Pause" (the action it does not offer).
					label: node.getAttribute("aria-label") ?? "",
				})),
				routineSwitches: [...(dialog?.querySelectorAll<HTMLElement>("[data-routine-action='toggle']") ?? [])].map(
					node => ({
						checked: node.getAttribute("aria-checked"),
						state: node.dataset.enabled ?? "",
					}),
				),
				// The switch's colour is the only visible cue that a routine is on,
				// so it is measured rather than assumed.
				routineSwitchColour: (() => {
					const on = dialog?.querySelector<HTMLElement>("[data-routine-action='toggle'][data-enabled='true']");
					const off = dialog?.querySelector<HTMLElement>("[data-routine-action='toggle'][data-enabled='false']");
					return { on: on ? getComputedStyle(on).color : "", off: off ? getComputedStyle(off).color : "" };
				})(),
				// Read at the top level so `expect` can compare the strings directly:
				// a glyph-only button's name is the whole of what a screen reader says,
				// and the toggle must name the action it OFFERS, not the state.
				routineRunButtonLabel:
					dialog?.querySelector("[data-routine-action='run']")?.getAttribute("aria-label") ?? "",
				routineToggleLabel:
					dialog?.querySelector("[data-routine-action='toggle']")?.getAttribute("aria-label") ?? "",
				// The PAUSED switch's name, which is the half a flattened label
				// cannot fake: an on switch and a paused one must not both offer
				// "Pause", or the control lies about what pressing it does.
				routineToggleOffLabel:
					dialog
						?.querySelector("[data-routine-action='toggle'][data-enabled='false']")
						?.getAttribute("aria-label") ?? "",
				todoRows: [...(dialog?.querySelectorAll<HTMLElement>("[data-todo-id]") ?? [])].map(node => ({
					id: node.dataset.todoId ?? "",
					done: node.classList.contains("gui-room-settings-todo--done"),
				})),

				memberIds: [...(dialog?.querySelectorAll<HTMLElement>("[data-member]") ?? [])].map(
					node => node.dataset.member ?? "",
				),
				tickedMembers: [...(dialog?.querySelectorAll<HTMLElement>("[aria-checked='true'][data-member]") ?? [])].map(
					node => node.dataset.member ?? "",
				),
			};
		},
		expect: {
			// The notice needs room to read a real sentence, not a one-line field.
			notice: { "box.h": { min: 60 } },
			dialog: { "box.w": { min: 300 } },
			// The switch row is label-left, toggle-right; a zero width would mean
			// the copy collapsed in the 288px column.
			hideRow: { "box.w": { min: 200 }, "box.h": { min: 28 } },
			todoHead: { "box.w": { min: 180 } },
			todoInput: { "box.h": { min: 26 } },
			// The per-routine controls must be real targets, not decorative: 20px
			// is the shared row-verb box this shell uses elsewhere.
			routineRunButton: { "box.h": { min: 18 }, "box.w": { min: 18 } },
			routineToggle: { "box.h": { min: 18 } },
			// A glyph with no name is announced as "button". Both controls must
			// carry one, and the toggle's must describe the ACTION IT OFFERS —
			// an on switch offers "Pause", a paused one offers "Resume".
			routineRunButtonLabel: "立即运行",
			routineToggleLabel: "暂停",
			routineToggleOffLabel: "恢复",
		},
	},
	// The top of the same pane: the hero and the member roster. The other
	// scenario parks the scroller at the end, so this one is what proves the
	// cards start below the hero rather than swallowing it.
	"bot-room-settings-top": {
		async render(root: HTMLElement) {
			await mount(host, root);
		},
		async measure(body: ParentNode) {
			const dialog = body.querySelector<HTMLElement>(".gui-room-settings");
			for (const node of dialog?.querySelectorAll<HTMLElement>("[data-member-open]") ?? []) {
				node.style.opacity = "1";
			}
			const hero = dialog?.querySelector<HTMLElement>(".gui-room-settings-hero");
			const firstCard = dialog?.querySelector<HTMLElement>(".gui-room-settings-row");
			const heroBox = hero?.getBoundingClientRect();
			const cardBox = firstCard?.getBoundingClientRect();
			return {
				elements: {
					hero: readElement(hero ?? null),
					firstCard: readElement(firstCard ?? null),
				},
				// The hero is a header, not a card: it must have no border of its
				// own, and the first card must start below it.
				heroHasBorder: hero ? getComputedStyle(hero).borderTopWidth !== "0px" : null,
				cardStartsBelowHero: heroBox && cardBox ? cardBox.top >= heroBox.bottom - 1 : null,
			};
		},
		expect: {
			hero: { "box.h": { min: 40 } },
			firstCard: { "box.w": { min: 200 } },
		},
	},
	// A private chat has no "who answers" choice: routing settles it before any
	// rule is read. The pane must say so rather than offer a control whose value
	// is stored and then ignored.
	"bot-room-settings-dm": {
		capture: ".gui-room-settings",
		async render(root: HTMLElement) {
			await mount(directHost, root);
		},
		async measure(body: ParentNode) {
			const dialog = body.querySelector<HTMLElement>(".gui-room-settings");
			const hint = dialog?.querySelector<HTMLElement>("[data-rule-hint='dm']");
			return {
				elements: {
					dialog: readElement(dialog ?? null),
					hint: readElement(hint ?? null),
				},
				// The segmented control is gone in a two-person room…
				rules: dialog?.querySelectorAll("[data-rule]").length ?? -1,
				// …and the sentence explaining why is there instead.
				hintText: (hint?.textContent ?? "").trim(),
			};
		},
		expect: {
			hint: { "box.h": { min: 12 } },
		},
	},
	// The controls are only worth having if pressing them reaches the daemon.
	// A render-only probe could pass with a button that does nothing, so this
	// presses a real one and reads what crossed the RPC boundary.
	"bot-room-settings-actions": {
		async render(root: HTMLElement) {
			const calls: Array<{ method: string; params: unknown }> = [];
			// Mutable, like the daemon's own store: a toggle writes and the reply
			// carries the whole CURRENT list. A mock that rebuilt from the seed each
			// time made a second click undo the first one's effect — a defect in the
			// test double, not in the pane.
			let tasks = [
				{
					id: "r1",
					name: "每日梳理配色",
					enabled: true,
					botId: "leo",
					state: { nextRunAt: Date.now() + 3_600_000 },
				},
				{ id: "r2", name: "周五出周报", enabled: false, botId: "hagen", state: {} },
			];
			const monitor = (
				<div
					style={{ width: 760, height: 720, background: "var(--color-background)", padding: 12 } as CSSProperties}
				>
					<RoomSettingsPane
						rpc={
							{
								request: async (method: string, params?: unknown) => {
									calls.push({ method, params });
									if (method === "cron.list") return { tasks, runs: [] };
									if (method === "cron.toggle") {
										// Mirror the daemon: write, then reply with the whole
										// current list, which the pane re-derives from.
										const wanted = (params as { id?: string; enabled?: boolean }) ?? {};
										tasks = tasks.map(task =>
											task.id === wanted.id ? { ...task, enabled: wanted.enabled === true } : task,
										);
										return { tasks };
									}
									if (method === "cron.runNow") return { ok: true, tasks };
									return room;
								},
							} as never
						}
						room={room}
						bots={[
							{ id: "hagen", name: "Hagen·统筹" },
							{ id: "leo", name: "Leo·研发" },
						]}
						onClose={() => {}}
						onOpenBot={() => {}}
					/>
					{/* The call log rides the DOM so `measure` can read it: a value on
					 *  `window` lives in a different module scope than this bundle. */}
					<output data-call-log hidden />
				</div>
			);
			await mount(monitor, root);
			const log = root.querySelector<HTMLElement>("[data-call-log]");
			const flush = (): void => {
				if (log) log.textContent = JSON.stringify(calls);
			};

			// Pause the running routine…
			root.querySelector<HTMLElement>("[data-routine-id='r1'] [data-routine-action='toggle']")?.click();
			await new Promise(resolve => setTimeout(resolve, 60));
			// …then resume the paused one, which is the same control in the other state.
			root.querySelector<HTMLElement>("[data-routine-id='r2'] [data-routine-action='toggle']")?.click();
			await new Promise(resolve => setTimeout(resolve, 60));
			// …and run one now.
			root.querySelector<HTMLElement>("[data-routine-id='r2'] [data-routine-action='run']")?.click();
			await new Promise(resolve => setTimeout(resolve, 60));
			flush();
		},
		async measure(body: ParentNode) {
			const raw = body.querySelector<HTMLElement>("[data-call-log]")?.textContent ?? "[]";
			const calls = JSON.parse(raw || "[]") as Array<{ method: string; params: unknown }>;
			const writes = calls.filter(call => call.method !== "cron.list");
			// The states the reply re-derived into: r1 was on, r2 was paused.
			const toggles = [
				...(body.querySelectorAll<HTMLElement>("[data-routine-id] [data-routine-action='toggle']") ?? []),
			];
			return {
				elements: {
					hint: readElement(body.querySelector<HTMLElement>("[data-rule-hint='dm']") ?? null),
				},
				writes: writes.map(call => call.method),
				// The exact parameter shape: an id and the DESIRED state, not a flip.
				toggleParams: writes
					.filter(call => call.method === "cron.toggle")
					.map(call => call.params as { id?: string; enabled?: boolean }),
				runParams: writes.filter(call => call.method === "cron.runNow").map(call => call.params as { id?: string }),
				// After a real round trip, r1 must read paused and r2 resumed.
				statesAfter: toggles.map(node => ({
					id: node.closest<HTMLElement>("[data-routine-id]")?.dataset.routineId ?? "",
					checked: node.getAttribute("aria-checked"),
				})),
			};
		},
		expect: {
			// Pressing the controls has to reach the daemon: a render-only check
			// passes on a button that does nothing.
			writes: ["cron.toggle", "cron.toggle", "cron.runNow"],
			toggleParams: [
				{ id: "r1", enabled: false },
				{ id: "r2", enabled: true },
			],
			runParams: [{ id: "r2" }],
			// And the reply is re-derived, so the row's own state follows the write
			// rather than staying as it was drawn.
			statesAfter: [
				{ id: "r1", checked: "false" },
				{ id: "r2", checked: "true" },
			],
		},
	},
	// A routine write must not close the pane's Save gate. Both were once a
	// single `busy` flag, so pausing a task disabled Save — two unrelated facts
	// sharing one piece of state. This holds a toggle request OPEN and reads the
	// Save button while it is in flight, which is the only moment the coupling
	// was observable.
	"bot-room-settings-toggle-isolation": {
		async render(root: HTMLElement) {
			const tasks = [
				{
					id: "r1",
					name: "每日梳理配色",
					enabled: true,
					botId: "leo",
					state: { nextRunAt: Date.now() + 3_600_000 },
				},
			];
			const hanging = (
				<div
					style={{ width: 760, height: 720, background: "var(--color-background)", padding: 12 } as CSSProperties}
				>
					<RoomSettingsPane
						rpc={
							{
								request: async (method: string) => {
									if (method === "cron.list") return { tasks, runs: [] };
									// Never settles: the pane stays in "toggle in flight".
									if (method === "cron.toggle") return new Promise(() => {});
									return room;
								},
							} as never
						}
						room={room}
						bots={[
							{ id: "hagen", name: "Hagen·统筹" },
							{ id: "leo", name: "Leo·研发" },
						]}
						onClose={() => {}}
						onOpenBot={() => {}}
					/>
				</div>
			);
			await mount(hanging, root);
			await new Promise(resolve => setTimeout(resolve, 60));
			// Make the pane dirty FIRST, so Save would otherwise be enabled: an
			// untouched pane disables Save for its own reason (`!dirty`), and
			// reading that as a coupling failure measured the wrong thing.
			const nameInput = root.querySelector<HTMLInputElement>(".gui-room-settings-input");
			if (nameInput) {
				const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
				setter?.call(nameInput, `${nameInput.value} · 草案`);
				nameInput.dispatchEvent(new Event("input", { bubbles: true }));
			}
			await new Promise(resolve => setTimeout(resolve, 60));
			root.querySelector<HTMLElement>("[data-routine-id='r1'] [data-routine-action='toggle']")?.click();
			await new Promise(resolve => setTimeout(resolve, 80));
		},
		async measure(body: ParentNode) {
			// The Save button is the pane's own commit; `busy` is what disables it.
			const save = [...body.querySelectorAll<HTMLButtonElement>(".gui-btn")].find(
				button => (button.textContent ?? "").trim().length > 0 && button.hasAttribute("disabled"),
			);
			const saveButtons = [...body.querySelectorAll<HTMLButtonElement>(".gui-btn")].map(button => ({
				text: (button.textContent ?? "").trim(),
				disabled: button.disabled,
			}));
			const toggle = body.querySelector<HTMLElement>("[data-routine-id='r1'] [data-routine-action='toggle']");
			return {
				elements: {},
				// The routine's own button IS disabled while its write is in flight…
				routineBusyWired: toggle ? (toggle as HTMLButtonElement).disabled : null,
				// …and the pane's other controls are not.
				saveButtons,
				anySaveDisabled: saveButtons.some(entry => entry.text.length > 0 && entry.disabled),
				saveFound: Boolean(save),
			};
		},
		expect: {
			// The switch reports its own in-flight state…
			routineBusyWired: true,
			// …while the pane's Save stays usable. This is the assertion the single
			// flag broke: it disabled Save for the duration of an unrelated write.
			anySaveDisabled: false,
		},
	},
	// The admin stars: leo administers from the stored list; starring hagen
	// must reach the daemon as a whole-identity write carrying both, not as a
	// local highlight. A star that renders but writes nothing would leave the
	// room's setup answerable by the wrong bot.
	"bot-room-settings-admins": {
		async render(root: HTMLElement) {
			const calls: Array<{ method: string; params: unknown }> = [];
			const roomWithAdmins = { ...room, adminIds: ["leo"] };
			const monitor = (
				<div
					style={{ width: 760, height: 720, background: "var(--color-background)", padding: 12 } as CSSProperties}
				>
					<RoomSettingsPane
						rpc={
							{
								request: async (method: string, params?: unknown) => {
									calls.push({ method, params });
									if (method === "cron.list") return { tasks: [], runs: [] };
									if (method === "group.get") return roomWithAdmins;
									return { ok: true };
								},
							} as never
						}
						room={roomWithAdmins}
						bots={[
							{ id: "hagen", name: "Hagen·统筹" },
							{ id: "leo", name: "Leo·研发" },
							{ id: "dan", name: "蛋总·HR" },
						]}
						onClose={() => {}}
						onOpenBot={() => {}}
					/>
					<output data-call-log hidden />
				</div>
			);
			await mount(monitor, root);
			await new Promise(resolve => setTimeout(resolve, 120));
			root.querySelector<HTMLElement>("[data-admin='hagen']")?.click();
			await new Promise(resolve => setTimeout(resolve, 120));
			const log = root.querySelector<HTMLElement>("[data-call-log]");
			if (log) log.textContent = JSON.stringify(calls);
		},
		async measure(body: ParentNode) {
			const raw = body.querySelector<HTMLElement>("[data-call-log]")?.textContent ?? "[]";
			const calls = JSON.parse(raw || "[]") as Array<{ method: string; params: unknown }>;
			const upsert = calls.find(call => call.method === "group.upsert");
			const star = (id: string): string | null =>
				body.querySelector<HTMLElement>(`[data-admin='${id}']`)?.getAttribute("aria-pressed") ?? null;
			return {
				elements: {
					leoStar: readElement(body.querySelector("[data-admin='leo']")),
					hagenStar: readElement(body.querySelector("[data-admin='hagen']")),
				},
				leoPressed: star("leo"),
				hagenPressed: star("hagen"),
				upsertAdmins: (upsert?.params as { adminIds?: string[] } | undefined)?.adminIds ?? null,
				upsertMembersKept: (upsert?.params as { memberIds?: string[] } | undefined)?.memberIds ?? null,
			};
		},
		expect: {
			leoStar: { "box.w": { min: 18 }, "box.h": { min: 18 } },
			leoPressed: "true",
			hagenPressed: "true",
			upsertAdmins: ["leo", "hagen"],
			upsertMembersKept: ["hagen", "leo", "dan"],
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
