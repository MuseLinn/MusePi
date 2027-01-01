/**
 * Shared identifier validation and sequential ID minting for persisted bot
 * records (`bots/work.ts` delegations and `bots/helpers/store.ts` helpers).
 */
import { randomBytes } from "node:crypto";
import { readdirSync } from "node:fs";
import { isEnoent } from "@musepi/pi-utils";

const BOT_RECORD_ID_PATTERN = /^[A-Za-z0-9._-]+$/;

/** Validate a safe single-segment filename identifier (no path traversal or leading dot). */
export function isValidBotRecordId(id: string): boolean {
	return BOT_RECORD_ID_PATTERN.test(id) && !id.startsWith(".");
}

/**
 * Mint a short, monotonic record id (`<prefix><max+1>-<4hex>`) by scanning
 * existing files in `dir`. The random suffix prevents collisions when two
 * records are created in the same millisecond.
 */
export function mintSequentialBotRecordId(dir: string, prefix: string): string {
	let max = 0;
	const pattern = new RegExp(`^${prefix}(\\d+)`, "i");
	try {
		for (const entry of readdirSync(dir)) {
			const match = pattern.exec(entry);
			if (match) max = Math.max(max, Number(match[1]));
		}
	} catch (error) {
		if (!isEnoent(error)) throw error;
	}
	return `${prefix}${max + 1}-${randomBytes(2).toString("hex")}`;
}
