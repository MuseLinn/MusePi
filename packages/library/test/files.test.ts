import { describe, expect, it } from "bun:test";
import {
	LIBRARY_FILE_IMAGE_MAX_BYTES,
	LIBRARY_FILE_MEDIA_MAX_BYTES,
	LIBRARY_FILE_TEXT_MAX_BYTES,
	libraryFileCategory,
	libraryFileExt,
	libraryFileIsText,
	libraryFileMime,
	libraryLimitUtf8Bytes,
} from "../src/files";
import { type LibraryFileRef, libraryCategoryOf } from "../src/types";

describe("library file helpers", () => {
	it("derives extensions and mimes without confusing dotted names", () => {
		expect(libraryFileExt("hello.tar.gz")).toBe("gz");
		expect(libraryFileExt("photo.PNG")).toBe("png");
		expect(libraryFileExt("LICENSE")).toBe("");
		expect(libraryFileExt(".env")).toBe("");
		expect(libraryFileExt("config.env")).toBe("env");
		expect(libraryFileMime("photo.PNG")).toBe("image/png");
		expect(libraryFileMime("clip.mp4")).toBe("video/mp4");
		expect(libraryFileMime("song.flac")).toBe("audio/flac");
		expect(libraryFileMime("report.pdf")).toBe("application/pdf");
		expect(libraryFileMime("archive.unknown")).toBeUndefined();
	});

	it("reuses libraryCategoryOf for every file category", () => {
		for (const name of ["a.png", "b.md", "c.mp4", "d.mp3", "e.zip", "f.pdf", "g.json"]) {
			const ref = { name, ext: libraryFileExt(name) } as LibraryFileRef;
			expect(libraryFileCategory(name)).toBe(libraryCategoryOf("file", ref));
		}
		expect(libraryFileCategory("a.png")).toBe("image");
		expect(libraryFileCategory("b.md")).toBe("doc");
		expect(libraryFileCategory("c.mp4")).toBe("video");
		expect(libraryFileCategory("d.mp3")).toBe("audio");
		expect(libraryFileCategory("e.zip")).toBe("file");
	});

	it("classifies text preview extensions and keeps preview caps at the contract values", () => {
		expect(libraryFileIsText("notes.md")).toBe(true);
		expect(libraryFileIsText("script.ts")).toBe(true);
		expect(libraryFileIsText("figure.png")).toBe(false);
		expect(LIBRARY_FILE_TEXT_MAX_BYTES).toBe(512 * 1024);
		expect(LIBRARY_FILE_IMAGE_MAX_BYTES).toBe(2 * 1024 * 1024);
		expect(LIBRARY_FILE_MEDIA_MAX_BYTES).toBe(4 * 1024 * 1024);
	});

	it("limits UTF-8 bytes without splitting a code point", () => {
		const plain = libraryLimitUtf8Bytes("hello", 5);
		expect(plain).toEqual({ content: "hello", bytes: 5, truncated: false });

		const cjk = "你好世界"; // 3 bytes each = 12 bytes
		const limited = libraryLimitUtf8Bytes(cjk, 7);
		expect(limited.truncated).toBe(true);
		expect(limited.bytes).toBeLessThanOrEqual(7);
		expect(limited.content).toBe("你好");
		expect(limited.content.endsWith("\uFFFD")).toBe(false);

		const emoji = "😀😀"; // 4 bytes each
		const cut = libraryLimitUtf8Bytes(emoji, 6);
		expect(cut.content).toBe("😀");
		expect(cut.bytes).toBe(4);
	});
});
