/**
 * Reading a bot identity from a file, and minting its id.
 *
 * This logic is the one path the lane, the first-run page and the settings
 * dialog share, so a wrong rule here is wrong in three places at once. The
 * cases pinned below are the ones that were previously duplicated and could
 * drift: the id grammar, refusing to overwrite, and dropping fields the store
 * would not read back.
 */
import { describe, expect, test } from "bun:test";
import {
	applyBotPackage,
	findSecretKey,
	freeBotId,
	identityFromImport,
	parseBotPackage,
	previewBotPackage,
	recoverImportDocuments,
} from "@musepi/client-core/src/lib/bot-identity";

describe("freeBotId", () => {
	test("slugs a name into the store's grammar", () => {
		// The store accepts letters, digits, dot, dash and underscore.
		expect(freeBotId("Marvin", [])).toBe("marvin");
		expect(freeBotId("Hagen·统筹", [])).toBe("hagen");
		expect(freeBotId("a b/c", [])).toBe("a-b-c");
	});

	test("a name that slugs to nothing falls back to the lane's own prefix", () => {
		expect(freeBotId("🎉🎉", [])).toBe("bot");
	});

	test("collisions take a numeric suffix", () => {
		expect(freeBotId("marvin", ["marvin"])).toBe("marvin-2");
		expect(freeBotId("marvin", ["marvin", "marvin-2"])).toBe("marvin-3");
	});

	test("never produces a leading dot or a trailing separator", () => {
		// A leading dot would be a hidden path in the store's directory layout.
		const id = freeBotId("...x...", []);
		expect(id.startsWith(".")).toBe(false);
		expect(id.endsWith("-")).toBe(false);
	});
});

describe("identityFromImport", () => {
	test("reads a bare identity", () => {
		const { id, identity } = identityFromImport({ name: "Marvin", model: "mock/m" }, []);
		expect(id).toBe("marvin");
		expect(identity).toEqual({ name: "Marvin", model: "mock/m" });
	});

	test("reads a wrapped export", () => {
		const { identity } = identityFromImport({ bot: { name: "Wrapped" } }, []);
		expect(identity).toEqual({ name: "Wrapped" });
	});

	test("never takes the id from the file", () => {
		// A file from another profile must not overwrite the bot it names.
		const { id } = identityFromImport({ id: "existing", name: "Other" }, ["existing"]);
		expect(id).not.toBe("existing");
	});

	test("drops fields the store would not read back", () => {
		// `model: 42` parses as JSON and would then vanish on read, which reads
		// as a successful import that silently lost a field.
		const { identity } = identityFromImport({ name: "M", model: 42, color: "  " }, []);
		expect(identity).toEqual({ name: "M" });
	});

	test("is not importable as the main bot", () => {
		// At most one main bot exists; a file claiming it would re-order a fleet.
		//
		// Asserting `"main" in identity` alone would pass for the wrong reason:
		// the boolean branch only honours `pinned`/`hidden`, so a `main` that
		// reached it would fall through the string branch and vanish anyway. Pin
		// both facts — the flag is absent, and the identity is otherwise intact —
		// so a future change that teaches the boolean branch about every flag
		// cannot start accepting this one unnoticed.
		const { identity } = identityFromImport({ name: "M", main: true, pinned: true }, []);
		expect("main" in identity).toBe(false);
		expect(identity.pinned).toBe(true);
	});

	test("keeps boolean flags only when they are booleans", () => {
		const { identity } = identityFromImport({ name: "M", pinned: true, hidden: "yes" }, []);
		expect(identity.pinned).toBe(true);
		expect("hidden" in identity).toBe(false);
	});

	test("refuses input that is not a bot", () => {
		expect(() => identityFromImport(null, [])).toThrow();
		expect(() => identityFromImport([1, 2], [])).toThrow();
		expect(() => identityFromImport({ model: "x" }, [])).toThrow();
	});

	test("title and description round-trip like the other text fields", () => {
		const { identity } = identityFromImport({ name: "M", title: "画师", description: "负责视觉设计" }, []);
		expect(identity).toEqual({ name: "M", title: "画师", description: "负责视觉设计" });
	});
});

describe("parseBotPackage (conservative import)", () => {
	const pkg = {
		format: "musepi.package",
		version: 1,
		bot: { name: "Marvin", title: "Reviewer", botId: "ignored" },
		memories: { identity: "I am Marvin", soul: "Be brief", user: "Serve the team" },
		skills: [{ name: "review", description: "Reviews", instructions: "Read the diff." }],
		routines: [
			{
				name: "nightly",
				enabled: true,
				prompt: "Run checks",
				triggers: [{ kind: "daily", time: "22:00" }],
				target: { kind: "session", sessionId: "bot:marvin" },
				state: { lastRunAt: 123, lastSessionId: "sess-old" },
			},
		],
	};

	test("three segments parse; skills park for review, routines land paused and remapped", () => {
		const parsed = parseBotPackage(pkg, []);
		expect(parsed.id).toBe("marvin");
		expect(parsed.identity).toEqual({ name: "Marvin", title: "Reviewer" });
		expect(parsed.persona).toEqual({ identity: "I am Marvin", soul: "Be brief", user: "Serve the team" });
		expect(parsed.skills).toEqual([
			{ name: "review", description: "Reviews", instructions: "Read the diff.", enabled: false, review: true },
		]);
		expect(parsed.routines).toHaveLength(1);
		const routine = parsed.routines[0]!;
		expect(routine.enabled).toBe(false);
		expect(routine).not.toHaveProperty("state");
		expect(routine.target).toEqual({ kind: "session", sessionId: "bot:marvin" });
		expect(routine.botId).toBe("marvin");
	});

	test("remaps bot targets onto the minted id when the slug collides", () => {
		const parsed = parseBotPackage(pkg, ["marvin"]);
		expect(parsed.id).toBe("marvin-2");
		expect((parsed.routines[0]!.target as { sessionId: string }).sessionId).toBe("bot:marvin-2");
		expect(parsed.routines[0]!.botId).toBe("marvin-2");
	});

	test("a credential-shaped key anywhere refuses the whole package", () => {
		expect(findSecretKey({ bot: { name: "M", apiKey: "sk-1" } })).toBe("bot.apiKey");
		expect(() =>
			parseBotPackage({ bot: { name: "M" }, skills: [{ name: "s", instructions: "x", token: "t" }] }, []),
		).toThrow(/credential-shaped/);
		// Values may discuss tokens; only keys trip the gate.
		expect(findSecretKey({ bot: { name: "M" }, routines: [{ prompt: "rotate the api token monthly" }] })).toBeNull();
	});

	test("a newer package version is refused, not half-read", () => {
		expect(() => parseBotPackage({ ...pkg, version: 2 }, [])).toThrow(/version/);
	});

	test("Grok-shaped single JSON maps instructions/user_facts/memories and records apps pending", () => {
		const parsed = parseBotPackage(
			{
				name: "Grok Bot",
				title: "Helper",
				instructions: "You are helpful",
				memories: "likes short answers",
				user_facts: "works in Berlin",
				skills: [{ name: "grok-skill", content: "Do the thing" }],
				routines: [{ name: "daily", prompt: "Ping", schedule: { kind: "daily", time: "09:00" } }],
				apps: [{ name: "notes", mcp_url: "https://example.com/mcp" }],
			},
			[],
		);
		expect(parsed.identity).toEqual({ name: "Grok Bot", title: "Helper" });
		expect(parsed.persona).toEqual({
			identity: "You are helpful",
			soul: "likes short answers",
			user: "works in Berlin",
		});
		expect(parsed.skills[0]).toMatchObject({ name: "grok-skill", enabled: false, review: true });
		expect(parsed.routines[0]).toMatchObject({ name: "daily", enabled: false });
		expect(parsed.pendingApps).toEqual([{ name: "notes", url: "https://example.com/mcp" }]);
	});

	test("recoverImportDocuments tolerates surrounding text, curly quotes, trailing commas, and split parts", () => {
		const doc = {
			format: "grok-bot-export",
			version: 1,
			bots: [
				{
					name: "Desk",
					instructions: "Helps with desks",
					handover: "Drafting the deck.",
					skills: [{ name: "s1", instructions: "step one" }],
					routines: [{ name: "r1", instruction: "check", schedule_cron: "0 9 * * *" }],
					apps: [{ name: "notes", mcp_url: "https://example.com/mcp" }],
				},
			],
		};
		const part2 = {
			format: "grok-bot-export",
			version: 1,
			bots: [
				{
					name: "Desk",
					skills: [{ name: "s2", instructions: "step two" }],
					memories: ["likes tea"],
				},
			],
		};
		// Surrounding chat text + curly quotes (whole-text parse fails, the
		// repaired pass recovers the braced object).
		const curly = `Here is the file you asked for:\n${JSON.stringify(doc).replace(/"/g, "“")}\nHope that helps,`;
		expect(recoverImportDocuments(curly)).toHaveLength(1);
		// Trailing comma after the document (outside any string).
		expect(recoverImportDocuments(`${JSON.stringify(doc)},\n`)).toHaveLength(1);
		// Multi-part: two documents in one paste merge through parseBotPackage.
		const docs = recoverImportDocuments(`${JSON.stringify(doc)}\n${JSON.stringify(part2)}`);
		expect(docs).toHaveLength(2);
		// Split parts merge by name: both skills land in one plan.
		const mergedDoc = { ...doc, bots: [...doc.bots, ...part2.bots] };
		const merged = parseBotPackage(mergedDoc, []);
		expect(merged.skills.map(s => s.name)).toEqual(["s1", "s2"]);
		expect(merged.handover).toBe("Drafting the deck.");
		// Cut-off text fails explicitly with a position, never silently empty.
		expect(() => recoverImportDocuments("Sure! {not closed")).toThrow(/first/);
		expect(() => recoverImportDocuments("no json here")).toThrow(/No bot document/);
	});

	test("preview counts sections, handover presence, name collision, and rejected fields", () => {
		const parsed = parseBotPackage(
			{
				format: "grok-bot-export",
				version: 1,
				bots: [
					{
						name: "Desk",
						instructions: "Helps",
						handover: "Deck drafted.",
						memories: ["likes tea"],
						skills: [{ name: "s1", instructions: "step" }],
						routines: [{ name: "r1", instruction: "check", schedule_cron: "0 9 * * *" }],
						apps: [{ name: "notes", mcp_url: "https://example.com/mcp" }, { name: "local-thing" }],
					},
				],
			},
			[],
		);
		const preview = previewBotPackage(parsed, ["Desk"]);
		expect(preview).toMatchObject({
			botName: "Desk",
			skills: 1,
			routines: 1,
			appsToConnect: 1,
			appsRecordedOnly: 1,
			hasHandover: true,
			nameTaken: true,
		});
		expect(preview.memories).toBeGreaterThanOrEqual(1);
		expect(preview.rejectedFields).toEqual([]);
		// Grok routine spelling maps onto a paused MusePi task.
		expect(parsed.routines[0]).toMatchObject({ name: "r1", prompt: "check", enabled: false });
		expect(parsed.handover).toBe("Deck drafted.");
	});

	test("applyBotPackage writes identity, persona, parked skills, paused routines in order", async () => {
		const calls: Array<[string, unknown]> = [];
		const rpc = {
			request: async (method: string, params?: unknown) => {
				calls.push([method, params]);
				if (method === "bot.importSkills") return { parked: ["review"], skipped: [] };
				return {};
			},
		};
		const summary = await applyBotPackage(rpc, parseBotPackage(pkg, []));
		expect(summary).toEqual({ skillsParked: 1, routinesCreated: 1, appDraftsCreated: 0, warnings: [] });
		expect(calls.map(c => c[0])).toEqual([
			"bot.upsert",
			"bot.personaWrite",
			"bot.personaWrite",
			"bot.personaWrite",
			"bot.importSkills",
			"cron.upsert",
		]);
		const upsert = calls[0]![1] as Record<string, unknown>;
		expect(upsert).toMatchObject({ id: "marvin", name: "Marvin" });
		const routineWrite = calls.at(-1)![1] as { task: Record<string, unknown> };
		expect(routineWrite.task.enabled).toBe(false);
	});
});
