// Prepare the Capacitor webDir from the peer-client build: copy the shared
// dist, rewrite mobile.html → index.html so the native shell always launches
// the mobile entry (openchamber pattern — no runtime redirect), and prune
// desktop-only root assets referenced exclusively by dist/index.html as well
// as orphaned root stylesheets not referenced by mobile.html or any JS chunk.
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const WEB_ONLY_ROOT_FILES = ["mobile.html", "og-image.png", "robots.txt", "sitemap.xml", "sw.js"];

function extractRootRefs(html) {
	const refs = new Set();
	for (const match of html.matchAll(/\b(?:src|href)="\.?\/?([^/"?#]+\.[^"?#]+)"/g)) {
		refs.add(match[1]);
	}
	return refs;
}

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const collabDist = path.resolve(mobileRoot, "../../packages/client-core/dist");
const mobileDist = path.resolve(mobileRoot, "dist");

await rm(mobileDist, { recursive: true, force: true });
await mkdir(mobileDist, { recursive: true });
await cp(collabDist, mobileDist, { recursive: true });

const desktopHtml = await readFile(path.join(collabDist, "index.html"), "utf8").catch(() => "");
const mobileHtml = await readFile(path.join(collabDist, "mobile.html"), "utf8");
await writeFile(indexPath(), mobileHtml);

function indexPath() {
	return path.join(mobileDist, "index.html");
}

const desktopRefs = extractRootRefs(desktopHtml);
const mobileRefs = extractRootRefs(mobileHtml);
const toPrune = new Set(WEB_ONLY_ROOT_FILES);
for (const ref of desktopRefs) {
	if (!mobileRefs.has(ref)) toPrune.add(ref);
}

// Bun --splitting can emit duplicate unreferenced CSS chunks alongside lazy panels.
const rootEntries = await readdir(mobileDist);
const cssCandidates = rootEntries.filter(name => name.endsWith(".css") && !mobileRefs.has(name));
if (cssCandidates.length > 0) {
	const jsContents = await Promise.all(
		rootEntries.filter(name => name.endsWith(".js")).map(name => readFile(path.join(mobileDist, name), "utf8")),
	);
	for (const css of cssCandidates) {
		if (!jsContents.some(code => code.includes(css))) toPrune.add(css);
	}
}

for (const file of toPrune) {
	await rm(path.join(mobileDist, file), { force: true });
}

console.log(
	`[prepare-web-assets] ${path.relative(mobileRoot, mobileDist)} ready (mobile.html → index.html, pruned ${toPrune.size} desktop-only/orphan entries)`,
);
