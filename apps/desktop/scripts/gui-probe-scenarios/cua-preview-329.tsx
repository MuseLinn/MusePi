/**
 * CUA preview refresh (#W329): the Bot computer tab's stage identity bar
 * (real holder row over a live frame) and the settings glow preview's
 * identity strip (holder present + empty states), against stub RPCs.
 */
import type { RpcClient } from "@musepi/client-core";
import { BotComputerPane } from "@musepi/client-ui-agents/src/client/BotComputerPane";
import BrowserSection from "../../src/plugins/settings-browser/page";
import { countAll, mount, sleep, type GuiScenario } from "../gui-probe-helpers";

const PNG_1PX =
	"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=";

const holder = {
	botId: "bot-1",
	name: "鲸娘",
	appKey: "finder",
	appName: "Finder",
	sinceTs: Date.now() - 65_000,
	level: "background",
};

function makeRpc(withHolder: boolean): RpcClient {
	return {
		request: async (method: string) => {
			if (method === "cua.holders") return withHolder ? { holders: [holder] } : { holders: [] };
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
	"cua-preview-bot-pane-holder": {
		capture: "viewport",
		async render(root) {
			await mount(
				<div style={{ width: 420, padding: 16 }}>
					<BotComputerPane
						rpc={makeRpc(true)}
						botId="bot-1"
						accent="#4c8dff"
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
			const bar = body.querySelector<HTMLElement>(".bm-computer-idbar");
			return {
				idbar: bar ? 1 : 0,
				idbarText: bar?.textContent?.trim() ?? "",
				cursorNote: countAll(body, ".bm-computer-cursor-note"),
			};
		},
		expect: {
			idbar: 1,
			cursorNote: 1,
		},
	},
	"cua-preview-bot-pane-empty": {
		capture: "viewport",
		async render(root) {
			await mount(
				<div style={{ width: 420, padding: 16 }}>
					<BotComputerPane
						rpc={makeRpc(false)}
						botId="bot-1"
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
			};
		},
		expect: {
			idbar: 0,
			idle: 1,
		},
	},
	"cua-preview-settings-holder": {
		capture: "viewport",
		async render(root) {
			await mount(
				<div style={{ width: 760, padding: 16 }}>
					<BrowserSection rpc={makeRpc(true)} />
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
				idbarText: bar?.textContent?.trim() ?? "",
				hasHolder: bar?.hasAttribute("data-holder") ? 1 : 0,
			};
		},
		expect: {
			idbar: 1,
			hasHolder: 1,
		},
	},
	"cua-preview-settings-empty": {
		capture: "viewport",
		async render(root) {
			await mount(
				<div style={{ width: 760, padding: 16 }}>
					<BrowserSection rpc={makeRpc(false)} />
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
			};
		},
		expect: {
			idbar: 1,
			hasHolder: 0,
		},
	},
} satisfies Record<string, GuiScenario>;
