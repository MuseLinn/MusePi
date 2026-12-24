import { describe, expect, test } from "bun:test";
import { fileTypeBadge } from "./file-badge.js";

describe("fileTypeBadge", () => {
	test("maps common languages, formats, and tooling to standardized vector icons", () => {
		expect(fileTypeBadge("src/index.ts")).toEqual({ kind: "ts", icon: "ts" });
		expect(fileTypeBadge("src/App.tsx")).toEqual({ kind: "tsx", icon: "react" });
		expect(fileTypeBadge("scripts/run.mjs")).toEqual({ kind: "js", icon: "js" });
		expect(fileTypeBadge("ui/Card.jsx")).toEqual({ kind: "jsx", icon: "react" });
		expect(fileTypeBadge("README.md")).toEqual({ kind: "md", icon: "md" });
		expect(fileTypeBadge("package.json")).toEqual({ kind: "json", icon: "json" });
		expect(fileTypeBadge(".github/workflows/ci.yml")).toEqual({ kind: "yaml", icon: "yaml" });
		expect(fileTypeBadge("Cargo.toml")).toEqual({ kind: "toml", icon: "toml" });
		expect(fileTypeBadge("styles/main.css")).toEqual({ kind: "css", icon: "css" });
		expect(fileTypeBadge("styles/theme.scss")).toEqual({ kind: "sass", icon: "sass" });
		expect(fileTypeBadge("web/index.html")).toEqual({ kind: "html", icon: "html" });
		expect(fileTypeBadge("scripts/build.py")).toEqual({ kind: "py", icon: "python" });
		expect(fileTypeBadge("crates/core/src/lib.rs")).toEqual({ kind: "rust", icon: "rust" });
		expect(fileTypeBadge("cmd/server/main.go")).toEqual({ kind: "go", icon: "go" });
		expect(fileTypeBadge("scripts/install.sh")).toEqual({ kind: "shell", icon: "shell" });
		expect(fileTypeBadge("assets/logo.svg")).toEqual({ kind: "svg", icon: "svg" });
		expect(fileTypeBadge("shots/demo.png")).toEqual({ kind: "image", icon: "image" });
		expect(fileTypeBadge("db/schema.sql")).toEqual({ kind: "db", icon: "db" });
		expect(fileTypeBadge("data/rows.csv")).toEqual({ kind: "table", icon: "table" });
		expect(fileTypeBadge("docs/report.pdf")).toEqual({ kind: "pdf", icon: "pdf" });
		expect(fileTypeBadge("bun.lock")).toEqual({ kind: "lock", icon: "lock" });
		expect(fileTypeBadge("notes.txt")).toEqual({ kind: "text", icon: "text" });
	});

	test("handles compound .d.ts, special basenames, dockerfile.*, and .env.*", () => {
		expect(fileTypeBadge("types/global.d.ts")).toEqual({ kind: "ts", icon: "ts" });
		expect(fileTypeBadge("Dockerfile")).toEqual({ kind: "docker", icon: "docker" });
		expect(fileTypeBadge("Dockerfile.prod")).toEqual({ kind: "docker", icon: "docker" });
		expect(fileTypeBadge("build/Makefile")).toEqual({ kind: "config", icon: "config" });
		expect(fileTypeBadge(".env")).toEqual({ kind: "config", icon: "config" });
		expect(fileTypeBadge(".env.local")).toEqual({ kind: "config", icon: "config" });
		expect(fileTypeBadge(".gitignore")).toEqual({ kind: "git", icon: "git" });
	});

	test("falls back to uppercase acronyms only when no standardized icon exists", () => {
		expect(fileTypeBadge("board/front.kicad_pcb")).toEqual({ kind: "fallback", glyph: "PCB" });
		expect(fileTypeBadge("flake.nix")).toEqual({ kind: "fallback", glyph: "NIX" });
		expect(fileTypeBadge("rpc/service.proto")).toEqual({ kind: "fallback", glyph: "PROT" });
		expect(fileTypeBadge("shaders/glow.glsl")).toEqual({ kind: "fallback", glyph: "GLSL" });
	});

	test("strips line and fragment suffixes before matching", () => {
		expect(fileTypeBadge("src/main.ts:42")).toEqual({ kind: "ts", icon: "ts" });
		expect(fileTypeBadge("D:/repo/src/index.ts#L10-L20")).toEqual({ kind: "ts", icon: "ts" });
		expect(fileTypeBadge("README.md:10:5")).toEqual({ kind: "md", icon: "md" });
	});

	test("returns null for directories and extensionless names", () => {
		expect(fileTypeBadge("packages/client-core/", true)).toBeNull();
		expect(fileTypeBadge("packages/client-core/")).toBeNull();
		expect(fileTypeBadge("D:\\repo\\src\\", false)).toBeNull();
		expect(fileTypeBadge("LICENSE")).toBeNull();
	});
});
