/**
 * Replace a file in one step, so a crash cannot leave it half-written.
 *
 * `Bun.write(path, text)` truncates the target and then writes it. Between those
 * two moments the file is empty or partial on disk, and a process killed there —
 * a laptop lid, a container eviction, `kill -9` — leaves the truncated version as
 * the real one. For a memory file that is data loss with no way back: the lessons
 * list is not backed up anywhere else, and the next read sees a short file and
 * believes it.
 *
 * The fix is the standard one. Write the new bytes to a sibling temporary file,
 * `fsync` it so they are actually on the device rather than in a page cache, then
 * `rename` over the target. On every platform this project ships on, a rename
 * within one directory is atomic: a reader sees either the whole old file or the
 * whole new one, never a mixture, and a crash either happened before the rename
 * (old file intact) or after it (new file complete).
 *
 * Two details that are easy to leave out and matter:
 *
 * - **The temp file is a sibling**, not in the system temp directory. A rename
 *   across filesystems is not atomic — on some systems it degrades to copy then
 *   unlink, which is the exact non-atomic write this exists to avoid.
 * - **The file is fsynced before the rename**, so a crash cannot leave the new
 *   name pointing at data that never reached the disk.
 *
 * The directory is deliberately NOT fsynced. Its only job would be to make the
 * rename itself durable, and when that fails the outcome is benign: the rename was
 * never committed, so the reader sees the previous complete file. That is a clean
 * rollback, and the next write replaces it. The dangerous case — a name whose
 * contents did not land — is what the file fsync above prevents. Paying for the
 * directory flush would buy neither safety nor meaningfully faster recovery.
 *
 * The mode is preserved when the target already existed: a rename replaces the
 * inode, so a file that was 0600 would silently become the umask default.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";

/** A unique sibling name; the pid and a counter keep concurrent writers apart. */
let sequence = 0;

function siblingTempPath(target: string): string {
	sequence += 1;
	const dir = path.dirname(target);
	const base = path.basename(target);
	// Dot-prefixed and suffixed so a stray temp file is recognisable and reads
	// as noise rather than as content in a directory listing.
	return path.join(dir, `.${base}.${process.pid}.${sequence}.tmp`);
}

export interface AtomicWriteOptions {
	/**
	 * Leave the file unreadable/writable by anyone but the owner.
	 *
	 * Used for memory roots and secrets, which are per-user data. A new file is
	 * created with this mode; an existing one keeps whatever it already had.
	 */
	private?: boolean;
}

/** Rename attempts before giving up. Windows refuses transiently, not permanently. */
const RENAME_ATTEMPTS = 6;

/**
 * Rename, retrying the transient refusal Windows produces.
 *
 * Unlike POSIX, Windows opens files with sharing semantics that are decided by
 * the opener. A reader that did not pass `FILE_SHARE_DELETE` — a plain
 * `fs.readFile` is one — makes the target un-renameable while it is open, and the
 * call fails with EPERM/EBUSY. Nothing is wrong: the window is microseconds, and
 * a second attempt succeeds. Retrying is therefore correct rather than a
 * workaround, and the alternative (failing the write) would lose a lesson to a
 * concurrent read.
 */
async function renameWithRetry(from: string, to: string): Promise<void> {
	let lastError: unknown;
	for (let attempt = 0; attempt < RENAME_ATTEMPTS; attempt++) {
		try {
			await fs.rename(from, to);
			return;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES") throw error;
			lastError = error;
			// Back off briefly; the holder is a reader, not a long operation.
			await new Promise(resolve => setTimeout(resolve, 5 * (attempt + 1)));
		}
	}
	throw lastError;
}

/**
 * Write `data` to `target` atomically.
 *
 * Rejects only when the write could not be completed — in which case the target
 * is untouched.
 */
export async function writeFileAtomic(
	target: string,
	data: string | Uint8Array,
	options: AtomicWriteOptions = {},
): Promise<void> {
	const temporary = siblingTempPath(target);
	// Read the existing mode BEFORE writing, so a replace keeps it. A file that
	// does not exist yet gets the requested mode (or the default).
	let mode: number | undefined;
	try {
		mode = (await fs.stat(target)).mode;
	} catch {
		mode = undefined;
	}

	let handle: fs.FileHandle | undefined;
	try {
		handle = await fs.open(temporary, "w", options.private === true ? 0o600 : undefined);
		await handle.writeFile(data);
		// Flush the bytes before the rename: without this the rename can land and
		// the contents still be in the page cache when the machine dies.
		await handle.sync();
		if (mode !== undefined) await handle.chmod(mode & 0o777);
		await handle.close();
		handle = undefined;

		await renameWithRetry(temporary, target);
	} catch (error) {
		if (handle) {
			try {
				await handle.close();
			} catch {
				// Already failing; the cleanup below is what matters.
			}
		}
		try {
			await fs.unlink(temporary);
		} catch {
			// The temp file is either gone or unreachable; either way the target
			// was never touched.
		}
		throw error;
	}
}
