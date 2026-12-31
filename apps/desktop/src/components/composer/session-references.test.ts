import { describe, expect, test } from "bun:test";
import {
	extractReferencedPlugins,
	extractReferencedRules,
	extractReferencedSessions,
	renderReferencedSessions,
	withComposerReferences,
	withSessionReferences,
} from "@musepi/client-ui-composer/src/composer/session-references";

const SID = "01a2401e-f643-7669-9f39-622b5776392c";

describe("extractReferencedSessions", () => {
	test("collects unique @history:// ids in first-seen order", () => {
		const draft = `compare @history://${SID} and @history://other_1 then @history://${SID}`;
		expect(extractReferencedSessions(draft)).toEqual([SID, "other_1"]);
	});

	test("ignores plain prose and bare history without the @ sigil", () => {
		expect(extractReferencedSessions("见 @src/app.ts 和 history://x")).toEqual([]);
	});
});

describe("renderReferencedSessions", () => {
	test("emits id, title and a readable history:// ref per session", () => {
		expect(renderReferencedSessions([{ id: SID, title: 'Fix "login" <r>' }])).toBe(
			[
				"<referenced_sessions>",
				`<session id="${SID}" title="Fix &quot;login&quot; &lt;r&gt;" ref="history://${SID}" />`,
				"</referenced_sessions>",
			].join("\n"),
		);
	});

	test("empty list renders nothing", () => {
		expect(renderReferencedSessions([])).toBe("");
	});
});

describe("withSessionReferences", () => {
	test("appends one block naming each cited conversation", () => {
		const out = withSessionReferences(`see @history://${SID}`, () => "Three.js");
		expect(out.startsWith(`see @history://${SID}`)).toBe(true);
		expect(out).toContain("<referenced_sessions>");
		expect(out).toContain(`title="Three.js"`);
		expect(out).toContain(`ref="history://${SID}"`);
	});

	test("falls back to the id when no title is known", () => {
		const out = withSessionReferences(`@history://${SID}`, () => undefined);
		expect(out).toContain(`title="${SID}"`);
	});

	test("leaves text with no session reference untouched", () => {
		expect(withSessionReferences("just prose", () => "x")).toBe("just prose");
	});
});

describe("withComposerReferences", () => {
	test("extracts encoded @plugin:// and @rule:// tokens and appends metadata blocks", () => {
		const draft = "请结合 @plugin://%40scope%2Fdrive 和 @rule://AGENTS.md 与 @history://s1";
		expect(extractReferencedPlugins(draft)).toEqual(["@scope/drive"]);
		expect(extractReferencedRules(draft)).toEqual(["AGENTS.md"]);
		const out = withComposerReferences(draft, {
			sessionTitle: id => (id === "s1" ? "Kickoff" : undefined),
			pluginMeta: id => ({ id, name: "Google Drive", description: "Drive files" }),
			ruleMeta: id => ({ id, name: "AGENTS.md", filePath: "/repo/AGENTS.md", pluginName: "Project" }),
		});
		expect(out).toContain("<referenced_sessions>");
		expect(out).toContain('<plugin id="@scope/drive" name="Google Drive" description="Drive files" />');
		expect(out).toContain('<rule id="AGENTS.md" name="AGENTS.md" path="/repo/AGENTS.md" plugin="Project" />');
	});
});
