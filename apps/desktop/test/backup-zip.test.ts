import "./happy-dom-shim";
import { describe, expect, it } from "bun:test";
import {
	BACKUP_ZIP_ENTRY,
	BACKUP_ZIP_MAX_ENTRIES,
	BACKUP_ZIP_MAX_UNCOMPRESSED_BYTES,
	backupZipFileName,
	backupZipFromExport,
	buildBackupZip,
	readBackupZip,
} from "@musepi/client-core/src/lib/backup-zip";
import { parseBotPackage } from "@musepi/client-core/src/lib/bot-identity";
import { strToU8, zipSync } from "fflate";

const pkg = {
	format: "musepi.package",
	version: 1,
	bot: { name: "Marvin" },
	memories: { identity: "be precise", soul: "calm", user: "the builder" },
	skills: [{ name: "reviewer", description: "Reviews", instructions: "Read carefully." }],
	routines: [{ name: "daily", prompt: "report", triggers: [{ kind: "manual" }] }],
};

describe("backup zip round-trip", () => {
	it("build -> read returns the same package document", () => {
		const bytes = buildBackupZip(pkg);
		expect(readBackupZip(bytes)).toEqual(pkg);
	});

	it("daemon export shape wraps into a package parseBotPackage accepts", () => {
		const bytes = backupZipFromExport({
			identity: { name: "Marvin" },
			persona: { identity: "be precise", soul: "calm", user: "" },
			skills: [{ name: "reviewer", instructions: "Read carefully." }],
			routines: [],
		});
		const parsed = parseBotPackage(readBackupZip(bytes), []);
		expect(parsed.identity.name).toBe("Marvin");
		expect(parsed.persona?.identity).toBe("be precise");
		expect(parsed.skills).toEqual([
			{ name: "reviewer", instructions: "Read carefully.", enabled: false, review: true },
		]);
	});

	it("tolerates a wrapping directory entry, still finds the package", () => {
		const bytes = zipSync({
			"musepi-backup/": new Uint8Array(0),
			[`musepi-backup/${BACKUP_ZIP_ENTRY}`]: strToU8(JSON.stringify(pkg)),
		});
		expect(readBackupZip(bytes)).toEqual(pkg);
	});

	it("file name slugifies the bot name", () => {
		expect(backupZipFileName("Marvin the Bot!")).toBe("musepi-backup-marvin-the-bot.zip");
		expect(backupZipFileName("  ")).toBe("musepi-backup-bot.zip");
	});
});

describe("backup zip safety rejects", () => {
	it("refuses traversal entry names", () => {
		const bytes = zipSync({ "../evil.json": strToU8("{}"), [BACKUP_ZIP_ENTRY]: strToU8("{}") });
		expect(() => readBackupZip(bytes)).toThrow(/unsafe path/);
	});

	it("refuses absolute and drive-letter entry names", () => {
		const abs = zipSync({ "/etc/passwd": strToU8("x"), [BACKUP_ZIP_ENTRY]: strToU8("{}") });
		expect(() => readBackupZip(abs)).toThrow(/unsafe path/);
		const drive = zipSync({ "C:\\evil.json": strToU8("x"), [BACKUP_ZIP_ENTRY]: strToU8("{}") });
		expect(() => readBackupZip(drive)).toThrow(/unsafe path/);
	});

	it("refuses a second data entry and a wrongly named one", () => {
		const two = zipSync({
			[BACKUP_ZIP_ENTRY]: strToU8("{}"),
			"extra.json": strToU8("{}"),
		});
		expect(() => readBackupZip(two)).toThrow(/more than one data file/);
		const wrong = zipSync({ "package.json": strToU8("{}") });
		expect(() => readBackupZip(wrong)).toThrow(/must be named/);
	});

	it("refuses a zip with no package entry", () => {
		expect(() => readBackupZip(zipSync({}))).toThrow(/no musepi-package\.json entry/);
	});

	it("refuses more entries than the cap", () => {
		const entries: Record<string, Uint8Array> = { [BACKUP_ZIP_ENTRY]: strToU8("{}") };
		for (let i = 0; i < BACKUP_ZIP_MAX_ENTRIES; i++) entries[`dir${i}/`] = new Uint8Array(0);
		expect(() => readBackupZip(zipSync(entries))).toThrow(/too many entries/);
	});

	it("refuses an entry declaring more than the uncompressed cap (before inflating)", () => {
		const bytes = zipSync(
			{ [BACKUP_ZIP_ENTRY]: strToU8("x".repeat(BACKUP_ZIP_MAX_UNCOMPRESSED_BYTES + 1)) },
			{ level: 9 },
		);
		expect(bytes.byteLength).toBeLessThan(BACKUP_ZIP_MAX_UNCOMPRESSED_BYTES);
		expect(() => readBackupZip(bytes)).toThrow(/declares/);
	});

	it("refuses non-JSON payloads", () => {
		const bytes = zipSync({ [BACKUP_ZIP_ENTRY]: strToU8("not json") });
		expect(() => readBackupZip(bytes)).toThrow(/not valid JSON/);
	});
});

describe("zip import still lands in the conservative pipeline", () => {
	it("credential-shaped keys refuse the whole package at parse", () => {
		const poisoned = { ...pkg, skills: [{ name: "s", instructions: "x", token: "t" }] };
		const round = readBackupZip(buildBackupZip(poisoned));
		expect(() => parseBotPackage(round, [])).toThrow(/credential-shaped/);
	});

	it("newer package versions refuse at parse", () => {
		const future = { ...pkg, version: 2 };
		const round = readBackupZip(buildBackupZip(future));
		expect(() => parseBotPackage(round, [])).toThrow(/version/);
	});
});
