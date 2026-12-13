import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const repoRoot = process.cwd();
const yml = fs.readFileSync(path.join(repoRoot, ".github/workflows/ci.yml"), "utf8");
// crude extraction: find the diff step run block
const lines = yml.split("\n");
let script = "";
let inBlock = false;
for (let i = 0; i < lines.length; i++) {
	if (/id:\s*diff\b/.test(lines[i])) {
		for (let j = i; j < lines.length && j < i + 15; j++) {
			if (/^\s*run:\s*\|/.test(lines[j])) {
				inBlock = true;
				const indent = lines[j].match(/^\s*/)[0].length;
				for (let k = j + 1; k < lines.length; k++) {
					const l = lines[k];
					if (l.trim() === "") { script += "\n"; continue; }
					if (l.match(/^\s*/)[0].length <= indent) break;
					script += l.slice(indent + 1) + "\n";
				}
				break;
			}
		}
		break;
	}
}
console.log("===SCRIPT===\n" + script);

const bash = Bun.which("bash");
const git = Bun.which("git");
console.log("bash:", bash, "git:", git);

function gitIn(cwd, ...args) {
	const r = Bun.spawnSync([git, ...args], { cwd, stdout: "pipe", stderr: "pipe" });
	if (r.exitCode !== 0) console.log("git fail", args, r.stderr.toString());
	return r.stdout.toString().trim();
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-classify-probe-"));
const origin = path.join(root, "origin.git");
const work = path.join(root, "work");
gitIn(root, "init", "--quiet", "--bare", origin);
gitIn(root, "init", "--quiet", "--initial-branch=main", work);
gitIn(work, "config", "user.email", "ci-contract@example.invalid");
gitIn(work, "config", "user.name", "CI contract");
fs.mkdirSync(path.join(work, ".github/workflows"), { recursive: true });
fs.copyFileSync(path.join(repoRoot, ".github/workflows/ci.yml"), path.join(work, ".github/workflows/ci.yml"));
fs.mkdirSync(path.join(work, "scripts"), { recursive: true });
fs.copyFileSync(path.join(repoRoot, "scripts", "ci-change-surfaces.ts"), path.join(work, "scripts", "ci-change-surfaces.ts"));
fs.mkdirSync(path.join(work, "docs"), { recursive: true });
fs.writeFileSync(path.join(work, "docs/guide.md"), "# guide\n");
fs.mkdirSync(path.join(work, "packages/x"), { recursive: true });
fs.writeFileSync(path.join(work, "packages/x/entry.ts"), "export {};\n");
gitIn(work, "add", "-A");
gitIn(work, "commit", "--quiet", "-m", "base");
gitIn(work, "remote", "add", "origin", origin);
gitIn(work, "push", "--quiet", "--set-upstream", "origin", "main");
fs.writeFileSync(path.join(work, "docs/guide.md"), "# guide\n\nmore\n");
gitIn(work, "add", "-A");
gitIn(work, "commit", "--quiet", "-m", "change");
gitIn(work, "push", "--quiet", "origin", "main");
const baseSha = gitIn(work, "rev-parse", "HEAD~1");
const output = path.join(root, "github-output");
fs.writeFileSync(output, "");
const result = Bun.spawnSync([bash, "-c", script], {
	cwd: work,
	env: { ...process.env, GITHUB_OUTPUT: output, BASE_SHA: baseSha },
	stdout: "pipe",
	stderr: "pipe",
});
console.log("exit:", result.exitCode);
console.log("stdout:\n" + result.stdout.toString());
console.log("stderr:\n" + result.stderr.toString());
console.log("output:\n" + fs.readFileSync(output, "utf8"));
