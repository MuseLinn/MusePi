/**
 * Creating a bot: the button opens the identity form, and saving it both writes
 * the identity and opens the conversation.
 *
 * The behaviour this pins down is ORDER, not pixels. Create used to be a
 * name-only prompt identical to rename, so "new bot" could never set a model,
 * a face or a folder without a second trip through settings. It now opens the
 * form on a draft, and the save path is the same one every later edit uses —
 * which only works if the draft is written as a create (`bot.upsert` with the
 * form's fields) before the chat is opened (`session.create`). A probe that
 * only screenshots the open form would pass even if saving wrote nothing.
 *
 * The RPC log is the assertion: `bot.upsert` must carry the drafted name and
 * the empty list of bots must make it the main one, then `session.create` must
 * follow. The pill under the form is checked as the visible consequence.
 */
import type { CSSProperties } from "react";
import BotLanePanel from "../../src/plugins/bot-lane/panel";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

/** Every RPC the panel issues, in order. */
const calls: Array<{ method: string; params: unknown }> = [];
const opened: string[] = [];

const rpc = {
	request: async (method: string, params?: Record<string, unknown>) => {
		calls.push({ method, params });
		switch (method) {
			case "bot.list":
				// Empty on purpose: this is the first bot, which also proves the
				// "the first bot becomes the main one" branch.
				return [];
			case "group.list":
				return [];
			case "bot.get":
				// A draft has no stored identity yet — exactly the case that used to
				// throw and made the form unable to create anything.
				return null;
			case "bot.upsert":
				return { id: params?.id, name: params?.name };
			case "session.create":
				return { sessionId: "session-from-create" };
			case "bot.setFlags":
			case "bot.flags":
				return null;
			default:
				return null;
		}
	},
	on() {},
	off() {},
} as never;

const scenarios = {
	"create opens the form, and saving starts the chat": {
		capture: ".gui-side-panel",
		async render(root) {
			calls.length = 0;
			opened.length = 0;
			await mount(
				<div style={{ width: 320, height: 720 } as CSSProperties}>
					<BotLanePanel rpc={rpc} onOpenSession={id => opened.push(id)} />
				</div>,
				root,
			);
			// The list has to settle before the head button is enabled.
			for (let attempt = 0; attempt < 40; attempt++) {
				await sleep(50);
				const ready = root.querySelector<HTMLButtonElement>('[data-bot-action="create"]');
				if (ready && !ready.disabled) break;
			}
			const add = root.querySelector<HTMLButtonElement>('[data-bot-action="create"]');
			add?.click();
			await sleep(150);
			// The menu is portalled to `document.body` by the floating-menu helper,
			// so it is NOT inside this container — searching the root found nothing
			// and the click never happened, which made the form look broken when it
			// had simply never been asked to open.
			document.querySelector<HTMLButtonElement>('[data-bot-action="menu-create"]')?.click();
			await sleep(350);

			// The dialog also portals (a modal over the whole window). Its commit is
			// the primary action, which is a class the shell already owns — matching
			// on button text would depend on the active locale.
			document.querySelector<HTMLButtonElement>(".gui-bot-settings .gui-btn-primary")?.click();
			// Saving is async (upsert, then session.create); the log is read after it
			// settles rather than at the moment the form was still loading itself.
			// The dialog also unmounts after Confirm (exit transition first, so
			// wait for it to actually leave the tree before measuring formOpen).
			for (let attempt = 0; attempt < 40; attempt++) {
				await sleep(50);
				if (
					calls.some(call => call.method === "session.create") &&
					!document.querySelector(".gui-bot-settings")
				)
					break;
			}
			return undefined;
		},
		async measure(body) {
			return {
				// The tail from the first write: the dialog also reads models,
				// presets and persona when it opens, and those are not this check's
				// subject. `expect` compares arrays exactly, so the slice is taken
				// here rather than asking the comparator for a subsequence rule.
				calls: calls
					.map(call => call.method)
					.slice(calls.findIndex(call => call.method === "bot.get")),
				// What the write actually carried: a name is required, and this is
				// the one field a person sees before saving. The draft face/colour
				// are randomised on open (#W276), so assert presence, not values.
				upserted: (() => {
					const params = (calls.find(call => call.method === "bot.upsert")?.params ?? {}) as Record<
						string,
						unknown
					>;
					return {
						name: params.name ?? null,
						id: params.id ?? null,
						hasAvatar: typeof params.avatar === "string" && params.avatar !== "",
						hasColor: typeof params.color === "string" && params.color !== "",
					};
				})(),
				opened: [...opened],
				formOpen: document.querySelector(".gui-bot-settings") !== null,
				element: readElement(body.querySelector(".gui-side-panel")),
			};
		},
		expect: {
			// The order is the contract: read (to merge, even for a draft), write,
			// then open the chat. The dialog also lists models/presets/persona on
			// open, so the assertion is the TAIL of the log rather than the whole
			// of it — what matters is that the write precedes the session.
			calls: [
				"bot.get",
				"bot.upsert",
				"bot.flags",
				"session.create",
				"group.list",
				"bot.sections",
				"bot.list",
			],
			opened: ["session-from-create"],
			formOpen: false,
			// The suggested name/id are the store's defaults for a first bot;
			// the draft face is randomised (#W276), so only presence is pinned.
			upserted: { name: "Bot", id: "bot", hasAvatar: true, hasColor: true },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
