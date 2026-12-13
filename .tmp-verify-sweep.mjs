// Sweep: biome-check every modified file; report remaining errors grouped.
import { spawnSync } from "node:child_process";

const out = spawnSync("git", ["status", "--porcelain"], { encoding: "utf8" }).stdout;
const files = out
	.split("\n")
	.filter(Boolean)
	.map((l) => l.slice(3).trim())
	.filter((f) => !f.startsWith(".tmp-verify") && f !== "packages/coding-agent/src/export/html/tool-views.generated.js");

const r = spawnSync("bunx", ["biome", "check", ...files], { encoding: "utf8", timeout: 600_000 });
const text = (r.stdout ?? "") + (r.stderr ?? "");
const lines = text.split("\n").filter((l) => /^\S+?:\d+:\d+/.test(l));
console.log("files:", files.length, "exit:", r.status);
for (const l of lines.slice(0, 30)) console.log(l.slice(0, 200));
const tail = text.trim().split("\n").slice(-3);
console.log(tail.join("\n"));
