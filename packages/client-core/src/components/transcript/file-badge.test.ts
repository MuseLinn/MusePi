import { describe, expect, test } from "bun:test";
import { fileTypeBadge } from "./file-badge.js";

describe("fileTypeBadge", () => {
	test("maps common source, doc, config, data, shell, and media extensions", () => {
		expect(fileTypeBadge("src/index.ts")).toEqual({ kind: "ts", glyph: "TS" });
		expect(fileTypeBadge("src/App.tsx")).toEqual({ kind: "tsx", glyph: "TSX" });
		expect(fileTypeBadge("scripts/run.mjs")).toEqual({ kind: "js", glyph: "JS" });
		expect(fileTypeBadge("ui/Card.jsx")).toEqual({ kind: "jsx", glyph: "JSX" });
		expect(fileTypeBadge("README.md")).toEqual({ kind: "md", glyph: "M↓" });
		expect(fileTypeBadge("package.json")).toEqual({ kind: "json", glyph: "{}" });
		expect(fileTypeBadge(".github/workflows/ci.yml")).toEqual({ kind: "config", glyph: "YML" });
		expect(fileTypeBadge("Cargo.toml")).toEqual({ kind: "config", glyph: "TML" });
		expect(fileTypeBadge("styles/main.css")).toEqual({ kind: "style", glyph: "CSS" });
		expect(fileTypeBadge("web/index.html")).toEqual({ kind: "markup", glyph: "<>" });
		expect(fileTypeBadge("scripts/build.py")).toEqual({ kind: "py", glyph: "PY" });
		expect(fileTypeBadge("crates/core/src/lib.rs")).toEqual({ kind: "rust", glyph: "RS" });
		expect(fileTypeBadge("cmd/server/main.go")).toEqual({ kind: "go", glyph: "GO" });
		expect(fileTypeBadge("scripts/install.sh")).toEqual({ kind: "shell", glyph: "$_" });
		expect(fileTypeBadge("assets/logo.svg")).toEqual({ kind: "image", glyph: "SVG" });
		expect(fileTypeBadge("shots/demo.png")).toEqual({ kind: "image", glyph: "IMG" });
		expect(fileTypeBadge("docs/report.pdf")).toEqual({ kind: "doc", glyph: "PDF" });
	});

	test("handles compound .d.ts, special basenames, and .env.* files", () => {
		expect(fileTypeBadge("types/global.d.ts")).toEqual({ kind: "ts", glyph: "TS" });
		expect(fileTypeBadge("Dockerfile")).toEqual({ kind: "shell", glyph: "DKR" });
		expect(fileTypeBadge("build/Makefile")).toEqual({ kind: "shell", glyph: "MK" });
		expect(fileTypeBadge(".env")).toEqual({ kind: "config", glyph: "CFG" });
		expect(fileTypeBadge(".env.local")).toEqual({ kind: "config", glyph: "CFG" });
		expect(fileTypeBadge(".gitignore")).toEqual({ kind: "config", glyph: "CFG" });
	});

	test("strips line and fragment suffixes before matching", () => {
		expect(fileTypeBadge("src/main.ts:42")).toEqual({ kind: "ts", glyph: "TS" });
		expect(fileTypeBadge("D:/repo/src/index.ts#L10-L20")).toEqual({ kind: "ts", glyph: "TS" });
		expect(fileTypeBadge("README.md:10:5")).toEqual({ kind: "md", glyph: "M↓" });
	});

	test("returns null for directories and unknown or extensionless names", () => {
		expect(fileTypeBadge("packages/client-core/", true)).toBeNull();
		expect(fileTypeBadge("packages/client-core/")).toBeNull();
		expect(fileTypeBadge("D:\\repo\\src\\", false)).toBeNull();
		expect(fileTypeBadge("LICENSE")).toBeNull();
		expect(fileTypeBadge("archive.unknownext")).toBeNull();
	});
});
