import "./happy-dom-shim"; // MUST be first: component module graphs define DOM-backed modules at evaluation time.
import { afterEach, describe, expect, test } from "bun:test";
import { botFace } from "@musepi/client-core/src/lib/bot-face";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import BotSettingsPage from "../src/plugins/bot-lane/bot-settings-page";

const mounted = new Set<Root>();

async function flush(frames = 4): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await Bun.sleep(5);
	});
}

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
	localStorage.clear();
});

async function mount(node: React.ReactNode): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.add(root);
	await act(async () => root.render(node));
	await flush();
	return host;
}

function gradientRefs(host: ParentNode): Array<{ svg: SVGSVGElement; id: string; owns: boolean }> {
	return [...host.querySelectorAll<SVGSVGElement>(".gui-pet-svg")].map(svg => {
		const ref = svg.style.getPropertyValue("--gui-pet-paint-shell");
		const id = /url\(#([^)]+)\)/.exec(ref)?.[1] ?? "";
		return { svg, id, owns: id !== "" && svg.querySelector(`[id="${id}"]`) !== null };
	});
}

describe("W526 bot/showcase avatars — per-instance companion gradients", () => {
	test("two pet faces with different tints get distinct gradient ids and each paints from its own defs", async () => {
		const host = await mount(
			<div>
				<AgentAvatar preset="pet" size={32} state="listening" seed="lead-red" tint="#ef4444" />
				<AgentAvatar preset="pet" size={32} state="listening" seed="target-blue" style="clover" tint="#0ea5e9" />
			</div>,
		);
		const ids = [...host.querySelectorAll<HTMLElement>("[id]")].map(node => node.id);
		expect(ids.length).toBeGreaterThan(4);
		expect(new Set(ids).size).toBe(ids.length);
		expect(host.querySelectorAll('[id="gui-pet-grad-shell"]').length).toBe(0);
		const refs = gradientRefs(host);
		expect(refs).toHaveLength(2);
		expect(refs[0]!.owns).toBe(true);
		expect(refs[1]!.owns).toBe(true);
		expect(refs[0]!.id === refs[1]!.id).toBe(false);
	});

	test("bot management keeps every face on its own gradient even after another pet face mounts first", async () => {
		const bots = [
			{
				id: "copy",
				name: "小研 copy",
				title: "调研员",
				description: "查资料",
				avatar: "pet/clover",
				color: "#0ea5e9",
				model: "agnes/agnes-3.0-flash:auto",
				pinned: true,
				main: true,
				activity: null,
			},
			{ id: "bot", name: "Bot", avatar: "aora/pig", color: "#22c55e", activity: null },
		];
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.list") return bots;
				if (method === "bot.sections") return [];
				if (method === "bot.persona") return { identity: "", soul: "", user: "" };
				return {};
			},
			addEventListener: () => () => undefined,
		} as never;
		const host = await mount(
			<div>
				<AgentAvatar preset="pet" size={32} state="listening" seed="lead" tint="#ef4444" />
				<BotSettingsPage rpc={rpc} onOpenSession={() => undefined} />
			</div>,
		);
		const ids = [...host.querySelectorAll<HTMLElement>("[id]")].map(node => node.id);
		expect(new Set(ids).size).toBe(ids.length);
		// Leading pet + copy's chip and row = three pet-family SVG instances.
		const refs = gradientRefs(host);
		expect(refs.length).toBe(3);
		for (const ref of refs) expect(ref.owns).toBe(true);
		expect(new Set(refs.map(ref => ref.id)).size).toBe(3);
		expect(host.querySelector("[data-bot-team-row='copy'] .gui-agent-avatar") !== null).toBe(true);
		expect(botFace({ id: "copy", avatar: "pet/clover" }, ["pet", "aora"])).toMatchObject({
			preset: "pet",
			style: "clover",
			seed: "copy",
		});
	});

	test("photo faces keep the letter fallback when no image arrives and when the image errors", async () => {
		const host = await mount(<AgentAvatar preset="photo" size={32} seed="nophoto" tint="#a16207" />);
		expect(host.querySelector(".gui-agent-avatar-photo") === null).toBe(true);
		const fallback = host.querySelector(".gui-agent-avatar-photo-fallback");
		expect(fallback?.textContent).toBe("N");
		expect((fallback as HTMLElement).style.width).toBe("32px");

		const withPhoto = await mount(
			<AgentAvatar preset="photo" size={32} seed="broken" photoSrc="data:image/png;base64,broken" tint="#f43f5e" />,
		);
		const img = withPhoto.querySelector<HTMLImageElement>("img.gui-agent-avatar-photo");
		expect(img !== null).toBe(true);
		await act(async () => {
			img!.dispatchEvent(new Event("error", { bubbles: false }));
		});
		await flush();
		expect(withPhoto.querySelector("img.gui-agent-avatar-photo") === null).toBe(true);
		expect(withPhoto.querySelector(".gui-agent-avatar-photo-fallback")?.textContent).toBe("B");
	});
});
