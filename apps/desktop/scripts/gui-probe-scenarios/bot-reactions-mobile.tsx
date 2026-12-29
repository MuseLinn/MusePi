/**
 * W440 mobile check (run with `--width 390 --height 760`): the bottom-right
 * reaction dock and the hover-action clearance must also hold in the
 * narrow layout (the shared sheet collapses `.tr-row` to a flex column at
 * ≤640px). Captures the viewport, not an element crop, so the real media
 * query is in force.
 */
import { Transcript } from "@musepi/client-core/src/components/transcript/Transcript";
import type { SessionEntry } from "@musepi/pi-wire";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

const entries = [
	{
		type: "message",
		id: "mp-u1",
		parentId: null,
		timestamp: "2026-01-15T10:00:00.000Z",
		message: { role: "user", content: "手机上的消息反应也应该挂在右下角，对吗？" },
	},
	{
		type: "message",
		id: "mp-a1",
		parentId: "mp-u1",
		timestamp: "2026-01-15T10:01:00.000Z",
		message: {
			role: "assistant",
			content: [{ type: "text", text: "对，用户和 bot 的反应都挂在消息右下角，动作行不重复。" }],
			provider: "agnes",
			model: "agnes-3.0-flash",
			api: "openai-completions",
			usage: {
				input: 10,
				output: 5,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 15,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "stop",
		},
	},
] as unknown as SessionEntry[];

const reactions = new Map([
	["mp-u1", [{ emoji: "🔥", by: "user" }]],
	[
		"mp-a1",
		[
			{ emoji: "👍", by: "user" },
			{ emoji: "❤️", by: "hagen", name: "Hagen" },
			{ emoji: "❤️", by: "leo", name: "Leo" },
		],
	],
]);

const stage = (
	<div className="w440-mobile-frame" style={{ width: "100%", padding: "12px 16px", boxSizing: "border-box" }}>
		{/* Touch devices have no hover, so the action row is already painted
		 * there; the explicit rule keeps the frame stable if pointer media
		 * queries differ across probe hosts. */}
		<style>{".tr-root .tr-row--botchat .tr-actions { opacity: 1 !important; }"}</style>
		<div className="tr-root" data-message-layout="bubble">
			<Transcript
				entries={entries}
				branchEntries={entries}
				stream={null}
				streamDone={true}
				activeTools={new Map()}
				working={false}
				sessionKey="probe-mobile"
				botChat
				onQuote={() => {}}
				serverReactions={reactions}
				onToggleReaction={() => {}}
			/>
		</div>
	</div>
);

export default {
	"bot-reactions-mobile": {
		// Element crop of #root (the probe viewport adds a 60px gutter; media
		// queries still see the narrow width and `.tr-row` stays the shared
		// flex column because no `.gui-transcript` desktop wrapper is present).
		capture: "#root",
		async render(root: HTMLElement) {
			await mount(stage, root);
			await new Promise(resolve => setTimeout(resolve, 250));
		},
		measure(body: ParentNode) {
			const rows = [...body.querySelectorAll<HTMLElement>(".tr-row")];
			const facts = rows.map(row => {
				const box = row.getBoundingClientRect();
				const messageBody = row.querySelector<HTMLElement>(".tr-body");
				const actions = row.querySelector<HTMLElement>(".tr-actions");
				const dock = row.querySelector<HTMLElement>("[data-bot-reaction-dock]");
				const bubble = messageBody?.querySelector<HTMLElement>(
					":scope > :is(.tr-md, .tr-prose, .tr-markdown, .tr-text)",
				);
				const bodyBox = bubble?.getBoundingClientRect() ?? messageBody?.getBoundingClientRect();
				const dockBox = dock?.getBoundingClientRect();
				const actionsBox = actions?.getBoundingClientRect();
				const chips = [...row.querySelectorAll<HTMLElement>("[data-bot-reaction-chip]")];
				const chipFacts = chips.map(chip => {
					const chipBox = chip.getBoundingClientRect();
					const style = getComputedStyle(chip);
					const hit = (dx: number, dy: number): boolean => {
						const target = document.elementFromPoint(
							chipBox.left + chipBox.width / 2 + dx,
							chipBox.top + chipBox.height / 2 + dy,
						);
						return target?.closest("[data-bot-reaction-chip]") === chip;
					};
					return {
						topInset: bodyBox ? Math.round(bodyBox.bottom - chipBox.top) : null,
						straddles: Boolean(
							bodyBox &&
								chipBox.top < bodyBox.bottom - 4 &&
								chipBox.bottom > bodyBox.bottom + 4 &&
								Math.abs(chipBox.bottom - bodyBox.bottom) <= 16,
						),
						ring2px: /0px 0px 0px 2px/.test(style.boxShadow),
						volume: style.backgroundImage.includes("linear-gradient"),
						height: Math.round(chipBox.height),
						hitUp: hit(0, -20),
						hitDown: hit(0, 20),
						// 44px tall hit target: the visual pill stays 24px, the
						// invisible ::before pad above/below takes it to 44px.
						hitClearance: actionsBox ? Math.round(actionsBox.top - (chipBox.bottom + 10)) : null,
					};
				});
				const isUser = row.classList.contains("tr-row--user");
				return {
					isUser,
					display: getComputedStyle(row).display,
					dockInBody: Boolean(messageBody && dock && messageBody.contains(dock)),
					dockInActions: Boolean(actions && dock && actions.contains(dock)),
					dockLeftOverhang: dockBox && bodyBox ? Math.round(dockBox.left - bodyBox.left) : null,
					dockRightOverhang: dockBox && bodyBox ? Math.round(dockBox.right - bodyBox.right) : null,
					dockBottomOverhang: dockBox && bodyBox ? Math.round(dockBox.bottom - bodyBox.bottom) : null,
					dockGap: dock ? getComputedStyle(dock).gap : "",
					actionsClear: Boolean(dockBox && actionsBox && actionsBox.top >= dockBox.bottom),
					rowWithinViewport: box.right <= window.innerWidth + 1 && box.left >= -1,
					chipFacts,
				};
			});
			const userFacts = facts.filter(fact => fact.isUser);
			const assistantFacts = facts.filter(fact => !fact.isUser);
			const chips = facts.flatMap(fact => fact.chipFacts);
			return {
				innerWidth: window.innerWidth,
				rowCount: rows.length,
				rowDisplays: facts.map(fact => fact.display),
				dockInBody: facts.every(fact => fact.dockInBody),
				dockInActions: facts.some(fact => fact.dockInActions),
				userDockLeftOverhangMax:
					userFacts.length > 0 ? Math.max(...userFacts.map(fact => Math.abs(fact.dockLeftOverhang ?? 99))) : 99,
				assistantDockRightOverhangMax:
					assistantFacts.length > 0
						? Math.max(...assistantFacts.map(fact => Math.abs(fact.dockRightOverhang ?? 99)))
						: 99,
				dockBottomOverhangMax: Math.max(...facts.map(fact => Math.abs(fact.dockBottomOverhang ?? 99))),
				dockGap: facts.every(fact => fact.dockGap === "20px"),
				actionsClear: facts.every(fact => fact.actionsClear),
				rowsWithinViewport: facts.every(fact => fact.rowWithinViewport),
				chipCount: chips.length,
				chipsStraddle: chips.length > 0 && chips.every(chip => chip.straddles),
				chipsRinged: chips.length > 0 && chips.every(chip => chip.ring2px),
				chipsVolume: chips.length > 0 && chips.every(chip => chip.volume),
				chipVisualHeight: chips.length > 0 && chips.every(chip => chip.height <= 28),
				chipHitTargets44: chips.length > 0 && chips.every(chip => chip.hitUp && chip.hitDown),
				chipHitClearanceMin: Math.min(...chips.map(chip => chip.hitClearance ?? -1)),
				pointerCoarse: window.matchMedia("(pointer: coarse)").matches,
				noHorizontalOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
			};
		},
		expect: {
			innerWidth: { max: 640 },
			rowCount: 2,
			rowDisplays: ["flex", "flex"],
			dockInBody: true,
			dockInActions: false,
			userDockLeftOverhangMax: { max: 8 },
			assistantDockRightOverhangMax: { max: 8 },
			dockBottomOverhangMax: { min: 10, max: 14 },
			dockGap: true,
			actionsClear: true,
			rowsWithinViewport: true,
			chipCount: 3,
			chipsStraddle: true,
			chipsRinged: true,
			chipsVolume: true,
			chipVisualHeight: true,
			chipHitTargets44: true,
			chipHitClearanceMin: { min: 0 },
			pointerCoarse: true,
			noHorizontalOverflow: true,
		},
	},
} satisfies Record<string, GuiScenario>;
