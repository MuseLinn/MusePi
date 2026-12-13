/**
 * 输入区席位的容量语义 — `single` 与 `list` 不是装饰。
 *
 * 这批用例守的是「同一个位置能不能出现两个占据者」这个用户可见契约：
 * `conversation.input.model` 上并排出现两条模型读数，用户不知道该信哪个；而
 * `conversation.input.left` 本来就该并排放多个工具按钮。
 */

import { describe, expect, it } from "bun:test";
import {
	COMPOSER_SLOTS,
	EXTENSION_SLOT_DECLARATION,
	EXTENSION_SLOT_NAMES,
	slotKindOf,
	slotScopeOf,
} from "@musepi/collab-proto/extension-slots";

describe("composer slot capacity", () => {
	it("declares twelve input seats, including the reference's above-card dock", () => {
		// The input area is the surface plugins extend most; a missing seat means
		// a plugin has nowhere correct to mount and lands somewhere wrong.
		expect(COMPOSER_SLOTS).toHaveLength(12);
		expect(COMPOSER_SLOTS).toContain("conversation.input.dock");
		for (const slot of COMPOSER_SLOTS) {
			expect(EXTENSION_SLOT_NAMES).toContain(slot as never);
		}
	});

	it("keeps the single-occupant seats single", () => {
		// These five hold ONE thing at a time in the reference contract: a model
		// selector, an attachment rail, a permission control, a plan control and
		// one post-model action. Two contributors would render competing controls.
		for (const slot of [
			"conversation.input.model",
			"conversation.input.attachments",
			"conversation.input.permission",
			"conversation.input.plan",
			"conversation.input.activity",
		]) {
			expect(slotKindOf(slot), slot).toBe("single");
		}
	});

	it("keeps the multi-contributor seats open", () => {
		// Toolbar edges and overlays exist precisely to hold several controls.
		for (const slot of [
			"conversation.input.left",
			"conversation.input.right",
			"conversation.input.dock",
			"conversation.composer.dock",
			"conversation.input.overlay",
		]) {
			expect(slotKindOf(slot), slot).toBe("list");
		}
	});

	it("every declared exact slot carries a capacity", () => {
		// A seat with no capacity is a seat whose collision behaviour is undefined.
		for (const name of EXTENSION_SLOT_NAMES) {
			expect(slotKindOf(name) === undefined, name).toBe(false);
		}
		expect(Object.keys(EXTENSION_SLOT_DECLARATION.exact).length).toBe(EXTENSION_SLOT_NAMES.length);
	});

	it("page-owned rows ride the settings.item namespace, not an exact seat", () => {
		// dsh declares page children inside the section registration; the page
		// entry itself is the one `settings.section` list slot, and its rows use
		// `settings.item.<page>.<row>`, so the namespace accepts them while no
		// exact declaration exists for a single page's rows.
		expect(EXTENSION_SLOT_DECLARATION.exact["settings.section"]).toEqual({ kind: "list", scope: "root" });
		expect(EXTENSION_SLOT_DECLARATION.prefixes).toContain("settings.item.");
		expect(slotKindOf("settings.item.appearance.rail")).toBeUndefined();
	});

	it("declares scopes: shell/settings root, conversation session, tab family maybe", () => {
		expect(slotScopeOf("main")).toBe("root");
		expect(slotScopeOf("settings.section")).toBe("root");
		expect(slotScopeOf("conversation.composer.bar")).toBe("session-maybe");
		expect(slotScopeOf("conversation.chat.node")).toBe("session");
		expect(slotScopeOf("chat.session-info.plugins")).toBe("session");
		expect(slotScopeOf("panel.tab.files")).toBe("session-maybe");
		expect(slotScopeOf("sidebar.panel.scheduled")).toBe("root");
		expect(slotScopeOf("composer.nope")).toBeUndefined();
		for (const name of EXTENSION_SLOT_NAMES) {
			expect(slotScopeOf(name) === undefined, name).toBe(false);
		}
	});

	it("chat.node is keyed (dispatch by node kind), not an additive list", () => {
		expect(slotKindOf("conversation.chat.node")).toBe("keyed");
	});

	it("root main is keyed and shell.overlay elects by select (chain)", () => {
		expect(slotKindOf("main")).toBe("keyed");
		expect(slotScopeOf("main")).toBe("root");
		// Breaking change: the legacy exact names no longer resolve.
		expect(slotKindOf("main.conversation")).toBeUndefined();
		expect(slotKindOf("shell.overlay")).toBe("chain");
	});

	it("reports no capacity for an undeclared slot", () => {
		// The daemon rejects undeclared slots; the renderer must not silently
		// treat an unknown name as an ordinary list seat.
		expect(slotKindOf("composer.nope")).toBeUndefined();
		expect(slotKindOf("panel.left")).toBeUndefined();
	});
});
