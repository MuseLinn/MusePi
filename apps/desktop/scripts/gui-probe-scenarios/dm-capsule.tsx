/**
 * DM room form (#W229):
 * 1. `dm-capsule-segments` — both capsule segments are buttons into that
 *    bot's own chat; the ⇄ glyph stays inert; the capsule carries NO ×.
 * 2. `dm-bottom-close` — the bottom-center close capsule sticks to the
 *    scroller's bottom edge (a DM room has no composer to clear).
 * 3. `dm-actions` — production-shaped DM lines (room-message customs):
 *    speaker face + tinted name, quote/more present, reaction bar absent.
 * 4. `botlane-actions-control` — the 1v1 bot lane keeps its reaction bar.
 * 5. `dm-room-chrome` — a real ChatView DM room: no composer, island hover
 *    close button at rest (opacity 0, transition armed; hover via steps),
 *    capsule segments, bottom capsule, tinted speaker name.
 * 6. `botlane-composer-control` — a real bot-lane ChatView keeps its
 *    composer and grows no DM close furniture.
 */
import { Transcript } from "@musepi/client-core/src/components/transcript/Transcript";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import type { RpcClient } from "@musepi/client-core";
import { BotDmCapsule, DmCloseCapsule } from "@musepi/client-ui-agents/src/client/BotDirectMessageButton";
import { ChatView } from "@musepi/client-ui-conversation/src/client/ChatView";
import type { SessionEntry } from "@musepi/pi-wire";
import { type CSSProperties, useRef, useState } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

const bots = [
	{ id: "leo", name: "Leo", avatar: "hex", color: "#22c55e" },
	{ id: "hagen", name: "Hagen", avatar: "punk:notes", color: "#4f7cff" },
];

const segOpened: string[] = [];
let segClosed = 0;

/** Production DM timeline lines: the daemon writes person/bot utterances as
 *  `room-message` customs carrying speakerKind/botId/name in details. */
const dmEntries = [
	{
		type: "custom_message",
		id: "dm-p1",
		parentId: null,
		timestamp: "2026-01-15T10:00:00.000Z",
		customType: "room-message",
		content: "帮我看一下这份设计稿的结论是否落地。",
		details: { speakerKind: "person", name: "" },
		display: true,
	},
	{
		type: "custom_message",
		id: "dm-b1",
		parentId: "dm-p1",
		timestamp: "2026-01-15T10:01:00.000Z",
		customType: "room-message",
		content: "已经按裁决改完，结论见附件。",
		details: { speakerKind: "bot", botId: "hagen", name: "Hagen·统筹" },
		display: true,
	},
] as unknown as SessionEntry[];

/** A 1v1 bot lane's ordinary user/assistant entries (the control shape). */
const laneEntries = [
	{
		type: "message",
		id: "lane-u1",
		parentId: null,
		timestamp: "2026-01-15T10:00:00.000Z",
		message: { role: "user", content: "帮我看一下这份设计稿的结论是否落地。" },
	},
	{
		type: "message",
		id: "lane-a1",
		parentId: "lane-u1",
		timestamp: "2026-01-15T10:01:00.000Z",
		message: {
			role: "assistant",
			content: [{ type: "text", text: "已经按裁决改完，结论见附件。" }],
			provider: "agnes",
			model: "agnes-3.0-flash",
			api: "openai-completions",
			usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "stop",
		},
	},
] as unknown as SessionEntry[];

function actionsFrame(entries: SessionEntry[], directRoom: boolean) {
	return (
		<div className="gui-transcript" style={{ width: 720, padding: "12px 20px" }}>
			<div className="tr-root" data-message-layout="bubble">
				<Transcript
					entries={entries}
					branchEntries={entries}
					stream={null}
					streamDone={true}
					activeTools={new Map()}
					working={false}
					sessionKey="dm-actions-probe"
					botChat
					directRoom={directRoom}
					onQuote={() => {}}
					roomAvatar={botId => <span data-probe-face={botId} style={{ display: "block", width: 18, height: 18 }} />}
					roomSpeakerTint={() => "#0ea371"}
				/>
			</div>
		</div>
	);
}

/** A ChatView over a fake daemon, shaped like the unit-test harness. */
function probeChat(role: Record<string, unknown>, room: Record<string, unknown> | null, entries: SessionEntry[]) {
	const rpc = {
		request: async (method: string) => {
			if (method.startsWith("models.list")) return [];
			if (method === "session.list") return [{ id: "session-1", agentRole: role }];
			if (method === "group.list") return room ? [room] : [];
			if (method === "bot.list") {
				return [
					{ id: "hagen", name: "Hagen·统筹", avatar: "hex", color: "#0ea371" },
					{ id: "leo", name: "Leo", avatar: "punk:notes", color: "#4f7cff" },
				];
			}
			if (method === "bot.works") return [];
			if (method === "settings.get") return {};
			if (method === "git.status") return { error: "not a repository" };
			return {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
	const store = new GuiSessionStore("session-1", { entries, cursor: 0 }, "C:/workspace");
	return (
		<div
			className="gui-dm-probe-chat"
			style={{ width: 900, height: 640, display: "flex", background: "var(--color-background)" } as CSSProperties}
		>
			<ChatView
				store={store}
				rpc={rpc}
				onSend={() => {}}
				onStop={() => {}}
				onDecideApproval={() => {}}
				busy={false}
				project="C:/workspace"
				onProject={() => {}}
				onSubmitNewSession={() => {}}
				rightPanelOpen={false}
				terminalOpen={false}
				focusMode={false}
				onToggleFocus={() => {}}
				sessionInfoOpen={false}
				onToggleSessionInfo={() => {}}
			/>
		</div>
	);
}

const dmRoomView = () =>
	probeChat(
		{ id: "group", name: "我 ↔ Hagen·统筹", ownerId: "dm-hagen-leo" },
		{
			id: "dm-hagen-leo",
			name: "我 ↔ Hagen·统筹",
			dm: true,
			members: [
				{ id: "hagen", name: "Hagen·统筹" },
				{ id: "leo", name: "Leo" },
			],
		},
		dmEntries,
	);

const botLaneView = () => probeChat({ id: "bot", name: "Hagen·统筹", ownerId: "hagen" }, null, laneEntries);

/** RPC calls recorded by the quote-exit switch probe (#W235). */
const quoteProbeCalls: Array<{ method: string; params: unknown }> = [];
const quoteDiag = { enteredDm: false, quoteBtnFound: false };

/**
 * Two-phase ChatView at ONE tree position (#W235): Leo's bot lane first
 * (so the viewing bot is known), a probe button flips it into the DM room,
 * and quoting a DM line must exit back to Leo's lane with the quote chip
 * in its composer. The button stays mounted in both phases so ChatView
 * keeps its instance (and its quotes state) across the flips.
 */
function DmQuoteSwitch() {
	const [phase, setPhase] = useState<"bot" | "dm">("bot");
	const boxRef = useRef<{
		rpc: RpcClient;
		botStore: GuiSessionStore;
		dmStore: GuiSessionStore;
		phase: "bot" | "dm";
	} | null>(null);
	if (!boxRef.current) {
		const box = boxRef as { current: { phase: "bot" | "dm" } | null };
		const rpc = {
			request: async (method: string, params?: unknown) => {
				quoteProbeCalls.push({ method, params });
				if (method.startsWith("models.list")) return [];
				if (method === "session.list") {
					// One row for the CURRENT phase: ChatView reads its role from
					// the list, and a two-row answer pins it to the first row.
					return box.current?.phase === "dm"
						? [{ id: "session-1", agentRole: { id: "group", name: "我 ↔ Hagen·统筹", ownerId: "dm-hagen-leo" } }]
						: [{ id: "session-bot", agentRole: { id: "bot", name: "Leo", ownerId: "leo" } }];
				}
				if (method === "group.list") {
					return [
						{
							id: "dm-hagen-leo",
							name: "我 ↔ Hagen·统筹",
							dm: true,
							members: [
								{ id: "hagen", name: "Hagen·统筹" },
								{ id: "leo", name: "Leo" },
							],
						},
					];
				}
				if (method === "bot.list") {
					return [
						{ id: "hagen", name: "Hagen·统筹", avatar: "hex", color: "#0ea371" },
						{ id: "leo", name: "Leo", avatar: "punk:notes", color: "#4f7cff" },
					];
				}
				if (method === "bot.get") return { id: "leo", name: "Leo", avatar: "punk:notes", color: "#4f7cff" };
				if (method === "session.create") return { sessionId: "session-bot" };
				if (method === "settings.get") return {};
				if (method === "git.status") return { error: "not a repository" };
				return {};
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;
		boxRef.current = {
			rpc,
			botStore: new GuiSessionStore("session-bot", { entries: laneEntries, cursor: 0 }, "C:/workspace"),
			dmStore: new GuiSessionStore("session-1", { entries: dmEntries, cursor: 0 }, "C:/workspace"),
			phase: "bot",
		};
	}
	boxRef.current.phase = phase;
	const { rpc, botStore, dmStore } = boxRef.current;
	const commonProps = {
		onSend: () => {},
		onStop: () => {},
		onDecideApproval: () => {},
		busy: false,
		project: "C:/workspace",
		onProject: () => {},
		onSubmitNewSession: () => {},
		rightPanelOpen: false,
		terminalOpen: false,
		focusMode: false,
		onToggleFocus: () => {},
		sessionInfoOpen: false,
		onToggleSessionInfo: () => {},
	};
	return (
		<div
			className="gui-dm-probe-chat"
			style={{ width: 900, height: 640, display: "flex", flexDirection: "column", background: "var(--color-background)" } as CSSProperties}
		>
			<button
				type="button"
				data-probe-enter-dm=""
				style={{ display: phase === "bot" ? undefined : "none" }}
				onClick={() => setPhase("dm")}
			>
				进 DM（探针）
			</button>
			{phase === "bot" ? (
				<ChatView store={botStore} rpc={rpc} onOpenSession={() => setPhase("bot")} {...commonProps} />
			) : (
				<ChatView store={dmStore} rpc={rpc} onOpenSession={() => setPhase("bot")} {...commonProps} />
			)}
		</div>
	);
}

export default {
	"dm-capsule-segments": {
		capture: ".gui-dm-probe-head",
		async render(root: HTMLElement) {
			segOpened.length = 0;
			await mount(
				<div className="gui-dm-probe-head" style={{ width: 720, padding: "16px 20px", display: "flex" }}>
					<BotDmCapsule bots={bots} onOpenBot={botId => segOpened.push(botId)} />
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 200));
			const second = root.querySelector<HTMLElement>("[data-bot-dm-seg='hagen']");
			second?.click();
			await new Promise(resolve => setTimeout(resolve, 200));
		},
		async measure(body: ParentNode) {
			const segs = [...body.querySelectorAll<HTMLElement>("[data-bot-dm-seg]")];
			const swap = body.querySelector<HTMLElement>(".gui-bot-dm-capsule-swap");
			return {
				segOrder: segs.map(seg => seg.dataset.botDmSeg ?? ""),
				swapInert: swap !== null && swap.closest("button") === null,
				opened: segOpened.join(">"),
				// The capsule itself carries no close button any more (#W229):
				// leaving the room is the island hover button + bottom capsule.
				capsuleCloseCount: body.querySelectorAll("[data-bot-dm-close]").length,
			};
		},
		expect: {
			segOrder: ["leo", "hagen"],
			swapInert: true,
			opened: "hagen",
			capsuleCloseCount: 0,
		},
	},
	"dm-bottom-close": {
		capture: ".gui-dm-probe-scroll",
		async render(root: HTMLElement) {
			segClosed = 0;
			await mount(
				<div
					style={
						{
							width: 720,
							height: 420,
							// A stale composer inset from another surface must NOT lift the
							// pill any more: a DM room has no composer to clear.
							"--chat-composer-inset": "96px",
							"--chat-floating-panel-clearance": "0px",
						} as CSSProperties
					}
				>
					<div className="gui-dm-probe-scroll" style={{ height: "100%", overflowY: "auto", position: "relative" }}>
						<div style={{ height: 900, padding: 16 }}>tall transcript filler</div>
						<div style={{ height: 56 }} aria-hidden="true" />
						<DmCloseCapsule
							onClose={() => {
								segClosed++;
							}}
						/>
					</div>
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 250));
			root.querySelector<HTMLElement>("[data-bot-dm-close-bottom]")?.click();
			await new Promise(resolve => setTimeout(resolve, 150));
		},
		async measure(body: ParentNode) {
			const scroller = body.querySelector<HTMLElement>(".gui-dm-probe-scroll");
			const capsule = body.querySelector<HTMLElement>("[data-bot-dm-close-bottom]");
			const sBox = scroller?.getBoundingClientRect();
			const cBox = capsule?.getBoundingClientRect();
			return {
				capsuleShown: capsule !== null,
				// Sticky bottom = clearance (0) + 12, whatever the composer inset says.
				bottomOffset:
					sBox && cBox ? Math.round(sBox.bottom - cBox.bottom) : -1,
				centerOffset:
					sBox && cBox
						? Math.round(Math.abs(cBox.left + cBox.width / 2 - (sBox.left + sBox.width / 2)))
						: -1,
				closeClicked: segClosed > 0,
			};
		},
		expect: {
			capsuleShown: true,
			bottomOffset: { min: 8, max: 24 },
			centerOffset: { max: 2 },
			closeClicked: true,
		},
	},
	"dm-actions": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(actionsFrame(dmEntries, true), root);
			await new Promise(resolve => setTimeout(resolve, 250));
		},
		async measure(body: ParentNode) {
			const speaker = body.querySelector<HTMLElement>(".tr-row--custom .tr-room-speaker");
			return {
				speakerFaceCount: body.querySelectorAll(".tr-room-face").length,
				speakerName: speaker?.textContent ?? null,
				speakerColor: speaker ? getComputedStyle(speaker).color : null,
				reactionButtons: body.querySelectorAll("[data-bot-reaction-button]").length,
				morePresent: body.querySelector(".tr-row--custom .tr-bot-more") !== null,
				// Quote (primary) + more toggle ride the custom row's action bar.
				customRowActionButtons: body.querySelectorAll(".tr-row--custom .tr-actions button").length,
			};
		},
		expect: {
			speakerFaceCount: 1,
			speakerName: "Hagen·统筹",
			speakerColor: "rgb(14, 163, 113)",
			reactionButtons: 0,
			morePresent: true,
			customRowActionButtons: { min: 2 },
		},
	},
	"botlane-actions-control": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(actionsFrame(laneEntries, false), root);
			await new Promise(resolve => setTimeout(resolve, 250));
		},
		async measure(body: ParentNode) {
			return {
				reactionButtons: body.querySelectorAll("[data-bot-reaction-button]").length,
			};
		},
		expect: {
			reactionButtons: { min: 1 },
		},
	},
	"dm-room-chrome": {
		capture: ".gui-dm-probe-chat",
		steps: [{ hover: ".gui-agent-island-body" }, { waitMs: 600 }],
		async render(root: HTMLElement) {
			await mount(dmRoomView(), root);
			// Role, room and roster reads are effects; let them land.
			await new Promise(resolve => setTimeout(resolve, 700));
		},
		async measure(body: ParentNode) {
			const islandClose = body.querySelector<HTMLElement>("[data-bot-dm-close-island]");
			const speaker = body.querySelector<HTMLElement>(".tr-room-speaker");
			const transition = islandClose ? getComputedStyle(islandClose).transitionDuration : "";
			return {
				// A DM room is a read-only timeline: no composer at all.
				composerCount: body.querySelectorAll(".gui-composer").length,
				capsuleCloseCount: body.querySelectorAll("[data-bot-dm-close]").length,
				segCount: body.querySelectorAll("[data-bot-dm-seg]").length,
				bottomCapsulePresent: body.querySelector("[data-bot-dm-close-bottom]") !== null,
				islandClosePresent: islandClose !== null,
				// At rest the hover button is invisible but armed with its pop.
				islandCloseOpacity: islandClose ? getComputedStyle(islandClose).opacity : null,
				islandCloseTransits: transition !== "" && transition !== "0s",
				speakerFaceCount: body.querySelectorAll(".tr-room-face").length,
				speakerColor: speaker ? getComputedStyle(speaker).color : null,
			};
		},
		expect: {
			composerCount: 0,
			capsuleCloseCount: 0,
			segCount: 2,
			bottomCapsulePresent: true,
			islandClosePresent: true,
			islandCloseOpacity: "0",
			islandCloseTransits: true,
			speakerFaceCount: { min: 1 },
			speakerColor: "rgb(14, 163, 113)",
		},
	},
	"botlane-composer-control": {
		capture: ".gui-dm-probe-chat",
		async render(root: HTMLElement) {
			await mount(botLaneView(), root);
			await new Promise(resolve => setTimeout(resolve, 700));
		},
		async measure(body: ParentNode) {
			return {
				composerCount: body.querySelectorAll(".gui-composer").length,
				islandCloseCount: body.querySelectorAll("[data-bot-dm-close-island]").length,
				capsuleCount: body.querySelectorAll("[data-bot-dm-capsule]").length,
				bottomCapsuleCount: body.querySelectorAll("[data-bot-dm-close-bottom]").length,
			};
		},
		expect: {
			composerCount: { min: 1 },
			islandCloseCount: 0,
			capsuleCount: 0,
			bottomCapsuleCount: 0,
		},
	},
	// #W235 acceptance, end to end in the real cascade: Leo lane → DM →
	// quote a DM line → back in Leo's lane with the quote chip (speaker
	// name + quoted body) sitting in the composer, nothing sent.
	"dm-quote-exit": {
		capture: ".gui-dm-probe-chat",
		async render(root: HTMLElement) {
			quoteProbeCalls.length = 0;
			await mount(<DmQuoteSwitch />, root);
			await new Promise(resolve => setTimeout(resolve, 800));
			root.querySelector<HTMLElement>("[data-probe-enter-dm]")?.click();
			await new Promise(resolve => setTimeout(resolve, 1200));
			quoteDiag.enteredDm = root.querySelector("[data-bot-dm-capsule]") !== null;
			const quoteBtn = [...root.querySelectorAll<HTMLButtonElement>(".tr-row--custom .tr-actions button")].find(
				button => button.title.includes("引用"),
			);
			quoteDiag.quoteBtnFound = quoteBtn !== undefined;
			quoteBtn?.click();
			// Landing re-resolves the lane role and remounts the composer slot;
			// poll for the composer instead of guessing one fixed wait.
			for (let tick = 0; tick < 25; tick++) {
				if (root.querySelector(".gui-composer")) break;
				await new Promise(resolve => setTimeout(resolve, 200));
			}
			// The quote rides as a grouped chip; open it to show its entry.
			root
				.querySelector<HTMLElement>('.gui-quote-chip[data-quote-kind="chat-quote"]')
				?.click();
			await new Promise(resolve => setTimeout(resolve, 500));
		},
		async measure(body: ParentNode) {
			const creates = quoteProbeCalls.filter(call => call.method === "session.create");
			return {
				enteredDm: quoteDiag.enteredDm,
				quoteBtnFound: quoteDiag.quoteBtnFound,
				islandName: body.querySelector(".gui-agent-island-name")?.textContent ?? null,
				composerCount: body.querySelectorAll(".gui-composer").length,
				chipHasQuote: (body.textContent ?? "").includes("Hagen·统筹：已经按裁决改完，结论见附件。"),
				createForLeo: creates.some(
					call =>
						call.params !== null &&
						typeof call.params === "object" &&
						(call.params as { botId?: unknown }).botId === "leo",
				),
			};
		},
		expect: {
			islandName: "Leo",
			composerCount: { min: 1 },
			chipHasQuote: true,
			createForLeo: true,
		},
	},
} satisfies Record<string, GuiScenario>;
