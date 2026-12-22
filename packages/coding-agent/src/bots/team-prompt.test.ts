import { describe, expect, test } from "bun:test";
import { renderBotTeamSection } from "./team-prompt";

const chief = { id: "chief", name: "Chief", title: "Lead", main: true };
const writer = { id: "writer", name: "Writer", title: "画师" };

describe("renderBotTeamSection", () => {
	test("tells a lone main bot it can create teammates and groups", () => {
		const text = renderBotTeamSection({ bot: chief, bots: [chief], groups: [] });
		// The reported failure was a bot concluding nobody could be created;
		// the section is the prompt-side fix, so the create path and the
		// discovery tool are named before any roster line.
		expect(text).toContain("list_bots");
		expect(text).toContain("create_bot");
		expect(text).toContain("create_group");
		expect(text).toContain("post_to_group");
		expect(text).toContain("message_bot");
		expect(text).toContain("只有你自己，还没有其他 bot");
		expect(text).toContain("你是主 bot");
		// Sections: the model-side surface is the section field on
		// create_bot/update_bot plus list_bots' sections; rename/delete stays UI-only.
		expect(text).toContain("sections");
		expect(text).toContain("`section`");
		expect(text).toContain("新名字自动在末尾建一个分组");
		expect(text).toContain("没有模型工具");
	});

	test("tells a non-main bot to ask the main bot instead of implying it can create", () => {
		const text = renderBotTeamSection({ bot: writer, bots: [chief, writer], groups: [] });
		expect(text).toContain("主 bot 是「Chief」");
		expect(text).toContain("请主 bot 代建");
		// The snapshot names the teammates by id, because that is the address
		// format the messaging tools take.
		expect(text).toContain("Chief（id: chief）");
		expect(text).toContain("主 bot（可 create_bot / create_group）");
	});

	test("lists existing groups with their members, and marks direct rooms", () => {
		const text = renderBotTeamSection({
			bot: chief,
			bots: [chief, writer],
			groups: [{ id: "design", name: "Design", memberIds: ["chief", "writer"], dm: false }],
		});
		expect(text).toContain("Design（id: design）");
		expect(text).toContain("Chief、Writer");
	});

	test("states the snapshot may go stale and list_bots is the truth", () => {
		const text = renderBotTeamSection({ bot: chief, bots: [chief], groups: [] });
		expect(text).toContain("以 `list_bots` 为准");
		// The workbench peer verbs are named as unavailable, so a model reaching
		// for the familiar discovery name learns where the team actually is.
		expect(text).toContain("`list_agents`");
	});

	test("points to manage_bot_profile without injecting volatile avatar/color snapshots", () => {
		const text = renderBotTeamSection({
			bot: writer,
			bots: [chief, writer],
			groups: [],
		});
		expect(text).toContain("manage_bot_profile");
		expect(text).not.toContain("当前形象");
		expect(text).not.toContain("主题色：");
	});
});
