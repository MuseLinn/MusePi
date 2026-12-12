/**
 * The uploaded-photo face, in the two places it is drawn.
 *
 * A photo bot's identity carries only the `photo` token; the picker must show
 * the picture as a selectable seventh face (thumbnail ringed when chosen,
 * upload/remove beside it), and the avatar must draw the picture itself — or,
 * while the bytes have not been fetched, an honest letter disc instead of a
 * procedural face pretending to be the photo.
 */
import type { CSSProperties } from "react";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { BotAppearancePicker } from "@musepi/client-ui-agents/src/client/appearance";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

// An opaque stand-in picture (a 1x1 transparent pixel would prove nothing in
// the capture: the ring would read as an empty cell).
const PHOTO_PNG =
	"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='64' height='64'%3E%3Crect width='64' height='64' fill='%23e11d48'/%3E%3Ccircle cx='32' cy='26' r='12' fill='%23fecdd3'/%3E%3Crect x='14' y='42' width='36' height='16' rx='8' fill='%23fecdd3'/%3E%3C/svg%3E";

const pickerHost = (
	<div style={{ width: 520, background: "var(--color-background)", padding: 16 } as CSSProperties}>
		<BotAppearancePicker
			preset="photo"
			seed="vault"
			color="#0ea5e9"
			photoSrc={PHOTO_PNG}
			onPickPreset={() => {}}
			onPickColor={() => {}}
			onPickPhoto={() => {}}
			onRemovePhoto={() => {}}
			onRandom={() => {}}
		/>
	</div>
);

const faceHost = (
	<div
		style={
			{
				display: "flex",
				gap: 24,
				alignItems: "center",
				width: 320,
				background: "var(--color-background)",
				padding: 16,
			} as CSSProperties
		}
	>
		<span data-face="photo">
			<AgentAvatar state="listening" size={64} seed="vault" preset="photo" photoSrc={PHOTO_PNG} tint="#0ea5e9" />
		</span>
		<span data-face="pending">
			<AgentAvatar state="listening" size={64} seed="vault" preset="photo" tint="#0ea5e9" />
		</span>
	</div>
);

const scenarios = {
	"bot-photo-picker": {
		async render(root: HTMLElement) {
			await mount(pickerHost, root);
			await new Promise(resolve => setTimeout(resolve, 120));
		},
		async measure(body: ParentNode) {
			const thumb = body.querySelector<HTMLElement>("[data-bot-photo-current]");
			const img = thumb?.querySelector("img");
			return {
				elements: {
					thumb: readElement(thumb),
					upload: readElement(body.querySelector("[data-bot-photo-upload]")),
					remove: readElement(body.querySelector("[data-bot-photo-remove]")),
				},
				// The photo is the selected face: the radio state must say so,
				// or the picker shows a picture that is not the bot's face.
				checked: thumb?.getAttribute("aria-checked") ?? null,
				hasImage: img !== null,
				thumbIsRoundFaceCell: thumb ? getComputedStyle(thumb).borderRadius : "",
			};
		},
		expect: {
			thumb: { "box.w": { min: 30 }, "box.h": { min: 30 } },
			checked: "true",
			hasImage: true,
		},
	},
	"bot-photo-face": {
		async render(root: HTMLElement) {
			await mount(faceHost, root);
			await new Promise(resolve => setTimeout(resolve, 120));
		},
		async measure(body: ParentNode) {
			const photoBox = body.querySelector<HTMLElement>('[data-face="photo"] .gui-agent-avatar-photo');
			const pendingBox = body.querySelector<HTMLElement>('[data-face="pending"] .gui-agent-avatar-photo-fallback');
			return {
				elements: {
					photo: readElement(photoBox),
					fallback: readElement(pendingBox),
				},
				// Unfetched is a letter, never a blank box and never the orb.
				fallbackLetter: (pendingBox?.textContent ?? "").trim(),
				pendingHasNoImg: body.querySelector('[data-face="pending"] img') === null,
			};
		},
		expect: {
			photo: { "box.w": { min: 60 }, "box.h": { min: 60 } },
			fallbackLetter: "V",
			pendingHasNoImg: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
