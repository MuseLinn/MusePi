/**
 * Read-only SQLite sanity check for cache migration and diagnostics.
 *
 * `PRAGMA quick_check(1)` parses the database pages without modifying the
 * file. Callers pass a STAGED copy (or a temp snapshot) because SQLite creates
 * `-shm`/`-wal` sidecars next to a WAL-mode database even when it is opened
 * read-only.
 */
import { Database } from "bun:sqlite";

/** True when `filePath` opens as a SQLite database whose quick check returns ok. */
export function verifySqliteDatabase(filePath: string): boolean {
	try {
		const db = new Database(filePath, { readonly: true });
		try {
			const row = db.query("PRAGMA quick_check(1)").get() as Record<string, unknown> | null;
			if (!row) return false;
			const verdict = Object.values(row)[0];
			return typeof verdict === "string" && verdict.toLowerCase() === "ok";
		} finally {
			db.close();
		}
	} catch {
		return false;
	}
}
