import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Contract: the crown and the pinned mood reach every IDENTITY surface
 * (tiles, rows, panes, settings heads) through AgentAvatar — hosts pass
 * props, none draws its own chief mark. Conversation chrome (the island
 * pill, its transcript tail echo, the maximized capsule avatar, the room
 * face stack, the DM capsule)
 * carries NO corner marks at all: those faces are wayfinding, not
 * identity badges, and the island is where the crown visibly crowded the
 * small face (user report, #W231).
 *
 * The provider model disc (modelBadge) is narrower still: compact lane
 * faces only (tiles, list rows, capsule rows). Wide rows already carry
 * the model as text, big pane/settings faces carry the crown only, and
 * conversation chrome carries nothing — the island zero-badge rule
 * above stays absolute.
 *
 * The tile used to hand-draw a star at the picture's bottom-right; the
 * crown is now the avatar's own badge (straddling the top-left), so a
 * second host-drawn mark would double the identity signal. Wide rows keep
 * their existing "main bot" text pill as the auxiliary label; the corner
 * crown is the primary mark and no row draws a second crown beside the name.
 */
const DESKTOP_SRC = join(import.meta.dir, "../src");
const PANEL = readFileSync(join(DESKTOP_SRC, "plugins/bot-lane/panel.tsx"), "utf8");
const UI_AGENTS = join(import.meta.dir, "../../../packages/client/ui-agents/src/client");
const MANAGE = readFileSync(join(UI_AGENTS, "BotManagePane.tsx"), "utf8");
const ENGINE_BADGE = readFileSync(join(UI_AGENTS, "bot-engine-badge.tsx"), "utf8");
const APPEARANCE = readFileSync(join(UI_AGENTS, "appearance.tsx"), "utf8");
const CHAT_VIEW = readFileSync(
	join(import.meta.dir, "../../../packages/client/ui-conversation/src/client/ChatView.tsx"),
	"utf8",
);

function occurrences(source: string, needle: string): number {
	return source.split(needle).length - 1;
}

describe("the crown badge is passed, not drawn per host", () => {
	test("the lane panel badges tiles, rows and capsule faces", () => {
		expect(occurrences(PANEL, 'badge={bot.main === true ? "crown" : undefined}')).toBeGreaterThanOrEqual(3);
		expect(occurrences(PANEL, "pinnedMood={bot.defaultMood}")).toBeGreaterThanOrEqual(3);
		expect(PANEL).not.toContain("gui-bot-tile-badge--main");
	});

	test("the manage pane paints no crown badge on its hero or settings identity", () => {
		// W478: the right pane shows the plain identity; the lane owns the marks.
		expect(occurrences(MANAGE, 'badge={bot.main === true ? "crown" : undefined}')).toBe(0);
		expect(occurrences(MANAGE, "crown")).toBe(0);
		expect(occurrences(MANAGE, "pinnedMood={bot.defaultMood}")).toBe(2);
	});

	test("the conversation island, tail and maximized-capsule faces carry the pin but no crown", () => {
		expect(occurrences(CHAT_VIEW, "pinnedMood={sessionBot?.defaultMood}")).toBe(3);
		expect(occurrences(CHAT_VIEW, 'badge={sessionBot?.main === true ? "crown" : undefined}')).toBe(0);
		expect(occurrences(CHAT_VIEW, "modelBadge")).toBe(0);
	});

	test("the engine badge mounts beside names in the lane and the chat head only", () => {
		// Lane: tile name line + list-row name line.
		expect(occurrences(PANEL, "<BotEngineBadge engine={bot.engine} />")).toBe(2);
		// Chat head pill: after the island name, single-bot chats only.
		expect(occurrences(CHAT_VIEW, "<BotEngineBadge engine={sessionBot?.engine} />")).toBe(1);
		// Never on faces: the manage pane and the DM/room chrome pass none,
		// and the badge component itself draws no face corner mark.
		expect(occurrences(MANAGE, "BotEngineBadge")).toBe(0);
		expect(occurrences(ENGINE_BADGE, "gui-agent-avatar-badge")).toBe(0);
		expect(occurrences(ENGINE_BADGE, "engineBadgeId(engine)")).toBeGreaterThanOrEqual(1);
	});

	test("the provider model disc mounts on compact lane faces only", () => {
		// Tiles, list rows and capsule rows: exactly the three lane faces.
		expect(occurrences(PANEL, "modelBadge={bot.model}")).toBe(3);
		// Panes, settings heads and conversation chrome: no model disc.
		expect(occurrences(MANAGE, "modelBadge")).toBe(0);
		expect(occurrences(CHAT_VIEW, "modelBadge")).toBe(0);
	});
});

describe("the look picker offers the pinned expression", () => {
	test("the mood row renders only behind a pick handler", () => {
		expect(APPEARANCE).toContain("onPickMood?(mood: OrbState | undefined): void");
		expect(APPEARANCE).toContain('data-bot-mood-auto=""');
		expect(APPEARANCE).toContain("data-bot-mood={option}");
	});

	test("the manage pane writes the pick through bot.upsert semantics", () => {
		expect(MANAGE).toContain("onPickMood={mood => void writeField({ defaultMood: mood })}");
	});
});
