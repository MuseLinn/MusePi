import { describe, expect, it } from "bun:test";
import { resolveTopicInstallSpec } from "../src/client/MarketplaceView";
import { isAcceptedPluginDropPath } from "../src/client/PluginInstallDialog";

describe("isAcceptedPluginDropPath", () => {
	it("accepts dropped folders without a trailing slash on Windows and POSIX", () => {
		expect(isAcceptedPluginDropPath("D:\\Projects\\Agents\\re-craft-studio\\dist\\musepi-re-craft-studio")).toBe(
			true,
		);
		expect(isAcceptedPluginDropPath("/tmp/my-plugin")).toBe(true);
		expect(isAcceptedPluginDropPath("D:\\tmp\\my-plugin\\")).toBe(true);
		expect(isAcceptedPluginDropPath("/tmp/.hidden-plugin")).toBe(true);
	});

	it("accepts explicit directories even when the folder name contains a dot", () => {
		expect(isAcceptedPluginDropPath("D:\\tmp\\plugin-v1.2.0", true)).toBe(true);
		expect(isAcceptedPluginDropPath("/tmp/release.2026", true)).toBe(true);
	});

	it("accepts supported plugin archive extensions", () => {
		expect(isAcceptedPluginDropPath("D:\\downloads\\musepi-re-craft-studio-1.2.0.tgz")).toBe(true);
		expect(isAcceptedPluginDropPath("/tmp/plugin.tar.gz")).toBe(true);
		expect(isAcceptedPluginDropPath("/tmp/plugin.tar")).toBe(true);
		expect(isAcceptedPluginDropPath("/tmp/plugin.zip")).toBe(true);
	});

	it("rejects empty paths and non-archive files when not a directory", () => {
		expect(isAcceptedPluginDropPath("")).toBe(false);
		expect(isAcceptedPluginDropPath("D:\\docs\\report.docx", false)).toBe(false);
		expect(isAcceptedPluginDropPath("/tmp/preview.png", false)).toBe(false);
		expect(isAcceptedPluginDropPath("/tmp/notes.txt", false)).toBe(false);
		expect(isAcceptedPluginDropPath("/tmp/package.json", false)).toBe(false);
	});
});

describe("resolveTopicInstallSpec", () => {
	it("maps github-topic entries to github:owner/repo specs", () => {
		expect(resolveTopicInstallSpec({ marketplace: "github-topic", repo: "acme/musepi-tool" })).toBe(
			"github:acme/musepi-tool",
		);
		expect(resolveTopicInstallSpec({ marketplace: "github-topic", repo: "  acme/tool  " })).toBe("github:acme/tool");
	});

	it("returns null for curated/custom marketplaces or missing repo", () => {
		expect(resolveTopicInstallSpec({ marketplace: "superpowers-dev", repo: "obra/superpowers" })).toBeNull();
		expect(resolveTopicInstallSpec({ marketplace: "googlechrome" })).toBeNull();
		expect(resolveTopicInstallSpec({ marketplace: "github-topic", repo: "" })).toBeNull();
		expect(resolveTopicInstallSpec({ marketplace: "github-topic" })).toBeNull();
	});
});
