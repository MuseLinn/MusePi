/**
 * CUA preview, corrected landing (#W342): the Bot computer pane is back to
 * the plain real-frame stage (no identity bar, no cursor note, no accent
 * ring); the settings computer group's mock is its top banner — live holder
 * when the registry has one, roster demo bot badged 示意 on fallback, muted
 * idle with neither.
 */
import type { RpcClient } from "@musepi/client-core";
import { BotComputerPane } from "@musepi/client-ui-agents/src/client/BotComputerPane";
import BrowserSection from "../../src/plugins/settings-browser/page";
import { countAll, mount, sleep, type GuiScenario } from "../gui-probe-helpers";

const PNG_1PX =
	"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=";

const holder = {
	botId: "bot-1",
	name: "砥柱",
	appKey: "finder",
	appName: "Finder",
	task: "整理发布说明并核对数字",
	sinceTs: Date.now() - 65_000,
	level: "foreground",
};

function makeRpc(opts: { withHolder: boolean; withBots: boolean }): RpcClient {
	return {
		request: async (method: string) => {
			if (method === "cua.holders") return opts.withHolder ? { holders: [holder] } : { holders: [] };
			if (method === "bot.list")
				return opts.withBots ? [{ id: "bot-1", name: "鲸娘", main: true, color: "#4c8dff" }] : [];
			if (method === "session.modes") return { computerEnabled: true };
			if (method === "computer.capabilities") return { capture: true, ax: true, input: true };
			if (method === "settings.get") return { "computer.glow": true, "computer.viewer": true };
			return {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
}

const liveTools = new Map([
	[
		"call-1",
		{
			toolCallId: "call-1",
			toolName: "computer",
			partialResult: {
				details: {
					viewer: {
						data: PNG_1PX.split(",")[1],
						mimeType: "image/png",
						width: 320,
						height: 200,
						target: "Finder",
					},
				},
			},
		},
	],
]);

export default {
	"cua-preview-bot-pane-plain": {
		capture: "viewport",
		async render(root) {
			await mount(
				<div style={{ width: 420, padding: 16 }}>
					<BotComputerPane
						rpc={makeRpc({ withHolder: true, withBots: true })}
						botName="鲸娘"
						sessionId="s1"
						enabled
						activeTools={liveTools}
						onOpenWindow={() => {}}
					/>
				</div>,
				root,
			);
			await sleep(600);
			return undefined;
		},
		async measure(body) {
			return {
				idbar: countAll(body, ".bm-computer-idbar"),
				cursorNote: countAll(body, ".bm-computer-cursor-note"),
				stage: countAll(body, ".bm-computer-stage"),
				statusRow: countAll(body, ".bm-computer-status"),
			};
		},
		expect: {
			idbar: 0,
			cursorNote: 0,
			stage: 1,
			statusRow: 1,
		},
	},
	"cua-preview-bot-pane-empty": {
		capture: "viewport",
		async render(root) {
			await mount(
				<div style={{ width: 420, padding: 16 }}>
					<BotComputerPane
						rpc={makeRpc({ withHolder: false, withBots: false })}
						botName="鲸娘"
						sessionId="s1"
						enabled={false}
						onOpenWindow={() => {}}
					/>
				</div>,
				root,
			);
			await sleep(600);
			return undefined;
		},
		async measure(body) {
			return {
				idbar: countAll(body, ".bm-computer-idbar"),
				idle: countAll(body, ".bm-computer-idle"),
				statusRow: countAll(body, ".bm-computer-status"),
			};
		},
		expect: {
			idbar: 0,
			idle: 1,
			statusRow: 1,
		},
	},
	"cua-preview-settings-holder": {
		capture: ".gui-computer-glow-preview",
		async render(root) {
			await mount(
				<div style={{ width: 760, padding: 16 }}>
					<BrowserSection rpc={makeRpc({ withHolder: true, withBots: true })} />
				</div>,
				root,
			);
			await sleep(700);
			return undefined;
		},
		async measure(body) {
			const bar = body.querySelector<HTMLElement>(".gui-cgp-idbar");
			const banner = body.querySelector<HTMLElement>(".gui-computer-glow-preview");
			const card = banner?.parentElement;
			// Banner leads the group card: preview precedes the glow switch row.
			const bannerFirst = card?.firstElementChild === banner ? 1 : 0;
			return {
				idbar: bar ? 1 : 0,
				hasHolder: bar?.hasAttribute("data-holder") ? 1 : 0,
				demoChip: countAll(body, ".gui-cgp-idbar-demo"),
				botlabel: countAll(body, ".gui-cgp-botlabel"),
				hang: countAll(body, ".gui-cgp-hang"),
				bannerFirst,
				idbarText: bar?.textContent?.trim() ?? "",
			};
		},
		expect: {
			idbar: 1,
			hasHolder: 1,
			demoChip: 0,
			botlabel: 1,
			hang: 1,
			bannerFirst: 1,
		},
	},
	"cua-preview-settings-demo": {
		capture: ".gui-computer-glow-preview",
		async render(root) {
			await mount(
				<div style={{ width: 760, padding: 16 }}>
					<BrowserSection rpc={makeRpc({ withHolder: false, withBots: true })} />
				</div>,
				root,
			);
			await sleep(700);
			return undefined;
		},
		async measure(body) {
			const bar = body.querySelector<HTMLElement>(".gui-cgp-idbar");
			return {
				idbar: bar ? 1 : 0,
				demoChip: countAll(body, ".gui-cgp-idbar-demo"),
				botlabel: countAll(body, ".gui-cgp-botlabel"),
				hang: countAll(body, ".gui-cgp-hang"),
				idbarText: bar?.textContent?.trim() ?? "",
			};
		},
		expect: {
			idbar: 1,
			demoChip: 1,
			botlabel: 1,
			hang: 1,
		},
	},
	"cua-preview-settings-empty": {
		capture: ".gui-computer-glow-preview",
		async render(root) {
			await mount(
				<div style={{ width: 760, padding: 16 }}>
					<BrowserSection rpc={makeRpc({ withHolder: false, withBots: false })} />
				</div>,
				root,
			);
			await sleep(700);
			return undefined;
		},
		async measure(body) {
			const bar = body.querySelector<HTMLElement>(".gui-cgp-idbar");
			return {
				idbar: bar ? 1 : 0,
				hasHolder: bar?.hasAttribute("data-holder") ? 1 : 0,
				demoChip: countAll(body, ".gui-cgp-idbar-demo"),
			};
		},
		expect: {
			idbar: 1,
			hasHolder: 0,
			demoChip: 0,
		},
	},
} satisfies Record<string, GuiScenario>;
