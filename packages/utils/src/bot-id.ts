/**
 * Minting the id an identity is stored under.
 *
 * Every newly created, imported, or duplicated bot/group receives a globally
 * unique, time-ordered `bot-<uuidv7>` identifier (RFC 9562). Decoupling the
 * storage id from the display name prevents cross-device collisions during
 * decentralized multi-device sync and offline merges, avoids non-ASCII/space
 * path issues across platforms, and keeps directory listings sorted by
 * creation time. Existing legacy ids (`bot`, `bot-2`, `marvin`, …) remain
 * valid because the store grammar (`/^[A-Za-z0-9._-]+$/`, no leading dot)
 * accepts both.
 *
 * One author for the rule: the desktop lane, its first-run page, its import
 * path, the mobile session sheet, and the daemon's team/duplicate flows all
 * mint ids through `freeBotId`.
 */

const HEX: readonly string[] = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));

/** Generate an RFC 9562 UUIDv7 string (millisecond timestamp + 74 bits of randomness). */
export function randomUuidV7(): string {
	const bunRuntime = (globalThis as { Bun?: { randomUUIDv7?: () => string } }).Bun;
	if (typeof bunRuntime?.randomUUIDv7 === "function") {
		return bunRuntime.randomUUIDv7();
	}
	const bytes = new Uint8Array(16);
	if (typeof globalThis.crypto?.getRandomValues === "function") {
		globalThis.crypto.getRandomValues(bytes);
	} else {
		for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
	}
	const ms = Date.now();
	bytes[0] = Math.floor(ms / 0x10000000000) & 0xff;
	bytes[1] = Math.floor(ms / 0x100000000) & 0xff;
	bytes[2] = (ms >>> 24) & 0xff;
	bytes[3] = (ms >>> 16) & 0xff;
	bytes[4] = (ms >>> 8) & 0xff;
	bytes[5] = ms & 0xff;
	// Version 7 (0111) in high nibble of byte 6; RFC 4122/9562 variant (10xx) in byte 8.
	bytes[6] = (bytes[6]! & 0x0f) | 0x70;
	bytes[8] = (bytes[8]! & 0x3f) | 0x80;
	return (
		`${HEX[bytes[0]!]!}${HEX[bytes[1]!]!}${HEX[bytes[2]!]!}${HEX[bytes[3]!]!}-` +
		`${HEX[bytes[4]!]!}${HEX[bytes[5]!]!}-` +
		`${HEX[bytes[6]!]!}${HEX[bytes[7]!]!}-` +
		`${HEX[bytes[8]!]!}${HEX[bytes[9]!]!}-` +
		`${HEX[bytes[10]!]!}${HEX[bytes[11]!]!}${HEX[bytes[12]!]!}${HEX[bytes[13]!]!}${HEX[bytes[14]!]!}${HEX[bytes[15]!]!}`
	);
}

/**
 * Mint a free, globally unique `bot-<uuidv7>` id (40 chars, store-grammar safe).
 *
 * The `_name` parameter is retained for call-site compatibility across desktop,
 * mobile, and daemon surfaces, while `taken` guards against any collision in
 * the active roster (including deterministic test fixtures).
 */
export function freeBotId(_name: string, taken: readonly string[] = []): string {
	const used = taken.length > 0 ? new Set(taken) : null;
	for (;;) {
		const id = `bot-${randomUuidV7()}`;
		if (!used || !used.has(id)) return id;
	}
}
