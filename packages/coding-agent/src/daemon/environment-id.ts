import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

const ENV_ID_FILENAME = "environment-id";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Stable identity for this MusePi daemon home (`<configRootDir>/environment-id`).
 *
 * Created once with exclusive write (`wx`, mode `0600`) so clients can detect
 * when a reused URL or SSH forward starts pointing at a different machine.
 */
export function readOrCreateEnvironmentId(configRootDir: string): string {
	const filePath = path.join(configRootDir, ENV_ID_FILENAME);
	try {
		const existing = fs.readFileSync(filePath, "utf8").trim();
		if (UUID_PATTERN.test(existing)) return existing;
	} catch {
		// Missing or unreadable — create below.
	}

	fs.mkdirSync(configRootDir, { recursive: true, mode: 0o700 });
	const generated = randomUUID();
	try {
		fs.writeFileSync(filePath, `${generated}\n`, { flag: "wx", mode: 0o600 });
		return generated;
	} catch (err) {
		// Another process created it first — read and return that canonical value.
		if ((err as NodeJS.ErrnoException)?.code === "EEXIST") {
			const existing = fs.readFileSync(filePath, "utf8").trim();
			if (UUID_PATTERN.test(existing)) return existing;
		}
		// Existing file was blank/corrupt; replace it atomically.
		const tmpPath = `${filePath}.${process.pid}.tmp`;
		fs.writeFileSync(tmpPath, `${generated}\n`, { mode: 0o600 });
		fs.renameSync(tmpPath, filePath);
		return generated;
	}
}
