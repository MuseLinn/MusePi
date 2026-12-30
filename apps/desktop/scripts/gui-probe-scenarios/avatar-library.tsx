/**
 * Avatar library tab (#W245): saved faces grid + generation candidates,
 * mounted under a stub RPC (1x1 PNG fixtures). The generate click runs
 * the full local flow (prompt → candidates) with no external call.
 */
import type { RpcClient } from "@musepi/client-core";
import { BotAvatarLibrary } from "@musepi/client-ui-agents/src/client/BotAvatarLibrary";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, typeInto } from "../gui-probe-helpers";

const PNG =
	"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const ENTRIES = [
	{ name: "photo-m2abc123-a1b2c3d4.png", mime: "image/png", bytes: 68, modifiedAt: 3 },
	{ name: "photo-m2abc122-b2c3d4e5.jpg", mime: "image/jpeg", bytes: 90, modifiedAt: 2 },
	{ name: "photo-m2abc121-c3d4e5f6.png", mime: "image/png", bytes: 70, modifiedAt: 1 },
];

const errors: string[] = [];

function stubRpc(withEntries: boolean): RpcClient {
	return {
		request: async (method: string) => {
			if (method === "bot.avatarLibraryList")
				return { entries: withEntries ? ENTRIES : [], total: withEntries ? ENTRIES.length : 0 };
			if (method === "bot.avatarLibraryRead") return { dataUrl: PNG };
			if (method === "bot.avatarLibraryAdd") return { entries: [ENTRIES[0]], errors: [] };
			if (method === "bot.avatarLibrarySetCurrent") return { token: "photo", dataUrl: PNG };
			if (method === "bot.avatarGenerate") return { candidates: [PNG, PNG], failures: [] };
			return {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
}

function frame(withEntries: boolean) {
	return (
		<div
			className="gui-avatar-library-probe"
			style={{ width: 380, padding: 16, background: "var(--color-background)", borderRadius: 12 }}
		>
			<BotAvatarLibrary
				rpc={stubRpc(withEntries)}
				botId="hagen"
				busy={false}
				onApplyPhoto={() => {}}
				onError={message => errors.push(message)}
			/>
		</div>
	);
}

export default {
	"avatar-library-grid": {
		capture: ".gui-avatar-library-probe",
		async render(root: HTMLElement) {
			errors.length = 0;
			await mount(frame(true), root);
			await new Promise(resolve => setTimeout(resolve, 600));
			const prompt = root.querySelector<HTMLInputElement>("[data-bot-avatar-generate-prompt]");
			if (prompt) await typeInto(prompt, "a fox");
			root.querySelector<HTMLElement>("[data-bot-avatar-generate]")?.click();
			await new Promise(resolve => setTimeout(resolve, 600));
		},
		async measure(body: ParentNode) {
			return {
				entryTiles: body.querySelectorAll("[data-bot-avatar-library-entry]").length,
				candidateSaves: body.querySelectorAll("[data-bot-avatar-candidate-save]").length,
				candidateUses: body.querySelectorAll("[data-bot-avatar-candidate-use]").length,
				errors: errors.join("|"),
			};
		},
		expect: {
			entryTiles: 3,
			candidateSaves: 2,
			candidateUses: 2,
			errors: "",
		},
	},
	"avatar-library-empty": {
		capture: ".gui-avatar-library-probe",
		async render(root: HTMLElement) {
			errors.length = 0;
			await mount(frame(false), root);
			await new Promise(resolve => setTimeout(resolve, 600));
		},
		async measure(body: ParentNode) {
			return {
				entryTiles: body.querySelectorAll("[data-bot-avatar-library-entry]").length,
				emptyShown: (body.querySelector(".gui-avatar-library-probe")?.textContent ?? "").includes("暂无头像照片"),
				uploadPresent: body.querySelector("[data-bot-avatar-library-upload]") !== null,
			};
		},
		expect: {
			entryTiles: 0,
			emptyShown: true,
			uploadPresent: true,
		},
	},
} satisfies Record<string, GuiScenario>;
