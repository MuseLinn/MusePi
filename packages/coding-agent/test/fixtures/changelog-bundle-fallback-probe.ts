import { VERSION } from "@musepi/pi-utils";
import { formatChangelogVersion, parseChangelog } from "../../src/utils/changelog";

const missingPackageChangelogPath = process.argv[2];
if (!missingPackageChangelogPath) {
	throw new Error("Expected a missing package changelog path argument");
}

const entries = await parseChangelog(missingPackageChangelogPath);
const latest = entries[0];
// Compare the canonical version string: prerelease labels are part of the
// version, so `0.8.3-beta.1` must not collapse to `0.8.3` here.
const version = latest ? formatChangelogVersion(latest) : undefined;
if (version !== VERSION || !latest?.content.startsWith(`## [${VERSION}]`)) {
	throw new Error(`Unexpected latest changelog release: ${JSON.stringify({ version, expected: VERSION })}`);
}

process.stdout.write(JSON.stringify({ version, entries: entries.length }));
