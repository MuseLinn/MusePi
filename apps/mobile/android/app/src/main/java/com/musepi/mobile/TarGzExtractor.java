package com.musepi.mobile;

import android.os.SystemClock;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import android.system.StructStat;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.zip.GZIPInputStream;

/**
 * Pure-Java streaming tar.gz extractor safe for Android API 24+ rootfs archives.
 *
 * Supports POSIX/USTAR/PAX ({@code path}/{@code linkpath}) and GNU long-name
 * headers, regular files, directories, symlinks, hardlinks (with deferred copy
 * fallback for out-of-order entries), and POSIX mode bits via {@link Os#chmod}.
 * Enforces strict destination path containment inside {@code destDir}.
 */
public final class TarGzExtractor {
	private static final int BLOCK_SIZE = 512;
	private static final int IO_BUFFER_SIZE = 32 * 1024;
	private static final long PROGRESS_THROTTLE_MS = 120L;

	public interface ProgressListener {
		void onProgress(long bytesProcessed, long totalBytes, int entriesExtracted);
	}

	private static final class DeferredHardLink {
		final File targetFile;
		final String relativeSource;
		final int mode;

		DeferredHardLink(File targetFile, String relativeSource, int mode) {
			this.targetFile = targetFile;
			this.relativeSource = relativeSource;
			this.mode = mode;
		}
	}

	private static final class CountingInputStream extends InputStream {
		private final InputStream delegate;
		long bytesRead;

		CountingInputStream(InputStream delegate) {
			this.delegate = delegate;
		}

		@Override
		public int read() throws IOException {
			int b = delegate.read();
			if (b >= 0) bytesRead++;
			return b;
		}

		@Override
		public int read(byte[] b, int off, int len) throws IOException {
			int n = delegate.read(b, off, len);
			if (n > 0) bytesRead += n;
			return n;
		}

		@Override
		public long skip(long n) throws IOException {
			long s = delegate.skip(n);
			if (s > 0) bytesRead += s;
			return s;
		}

		@Override
		public void close() throws IOException {
			delegate.close();
		}
	}

	private TarGzExtractor() {}

	/**
	 * Extract {@code archiveFile} into {@code destDir}.
	 *
	 * @return number of entries extracted (files, directories, and links).
	 */
	public static int extract(
		File archiveFile,
		File destDir,
		AtomicBoolean cancelled,
		ProgressListener listener
	) throws IOException {
		if (archiveFile == null || !archiveFile.isFile()) {
			throw new IOException("Archive file does not exist: " + archiveFile);
		}
		if (!destDir.exists() && !destDir.mkdirs()) {
			throw new IOException("Unable to create rootfs directory: " + destDir);
		}
		// On Android `/data/user/0/` symlinks to `/data/data/`, so normalize destDir
		// itself to canonical form before constructing child paths or checking prefixes.
		final File canonicalRoot = destDir.getCanonicalFile();
		final String destCanonical = canonicalRoot.getPath();
		destDir = canonicalRoot;
		final long totalBytes = Math.max(0L, archiveFile.length());
		long lastProgressAt = 0L;
		int extractedCount = 0;

		List<DeferredHardLink> deferredLinks = new ArrayList<>();
		Map<String, String> globalPax = new HashMap<>();
		Map<String, String> nextPax = new HashMap<>();
		String gnuLongName = null;
		String gnuLongLink = null;

		try (
			FileInputStream fis = new FileInputStream(archiveFile);
			CountingInputStream cis = new CountingInputStream(new BufferedInputStream(fis, IO_BUFFER_SIZE));
			GZIPInputStream gis = new GZIPInputStream(cis, IO_BUFFER_SIZE)
		) {
			byte[] header = new byte[BLOCK_SIZE];
			byte[] ioBuffer = new byte[IO_BUFFER_SIZE];
			int consecutiveZeroBlocks = 0;

			while (true) {
				if (cancelled != null && cancelled.get()) {
					throw new IOException("cancelled");
				}
				int headerRead = readFullyOrEof(gis, header, BLOCK_SIZE);
				if (headerRead == 0) {
					break;
				}
				if (headerRead < BLOCK_SIZE) {
					throw new EOFException("Truncated tar header block");
				}
				if (isZeroBlock(header)) {
					consecutiveZeroBlocks++;
					if (consecutiveZeroBlocks >= 2) {
						break;
					}
					continue;
				}
				consecutiveZeroBlocks = 0;

				byte typeFlag = header[156];
				long size = parseOctal(header, 124, 12);
				if (size < 0L) {
					throw new IOException("Negative tar entry size");
				}
				int mode = (int) parseOctal(header, 100, 8);
				String ustarMagic = parseNullTerminatedAscii(header, 257, 6);
				String rawName = parseNullTerminatedUtf8(header, 0, 100);
				if (ustarMagic.startsWith("ustar")) {
					String prefix = parseNullTerminatedUtf8(header, 345, 155);
					if (!prefix.isEmpty()) {
						rawName = prefix + "/" + rawName;
					}
				}
				String rawLinkName = parseNullTerminatedUtf8(header, 157, 100);

				// Extended metadata entries apply to the following entry (or globally for 'g').
				if (typeFlag == 'x') {
					byte[] payload = readExactPayload(gis, size, ioBuffer, cancelled);
					skipPadding(gis, size);
					nextPax.putAll(parsePaxHeaders(payload));
					continue;
				}
				if (typeFlag == 'g') {
					byte[] payload = readExactPayload(gis, size, ioBuffer, cancelled);
					skipPadding(gis, size);
					globalPax.putAll(parsePaxHeaders(payload));
					continue;
				}
				if (typeFlag == 'L') {
					byte[] payload = readExactPayload(gis, size, ioBuffer, cancelled);
					skipPadding(gis, size);
					gnuLongName = decodeGnuLongString(payload);
					continue;
				}
				if (typeFlag == 'K') {
					byte[] payload = readExactPayload(gis, size, ioBuffer, cancelled);
					skipPadding(gis, size);
					gnuLongLink = decodeGnuLongString(payload);
					continue;
				}

				String entryName = firstNonNull(nextPax.get("path"), gnuLongName, globalPax.get("path"), rawName);
				String linkName = firstNonNull(nextPax.get("linkpath"), gnuLongLink, globalPax.get("linkpath"), rawLinkName);
				nextPax.clear();
				gnuLongName = null;
				gnuLongLink = null;

				String normalizedRel = normalizeRelativePath(entryName);
				if (normalizedRel == null) {
					throw new IOException("Unsafe tar entry path rejected: " + entryName);
				}
				if (normalizedRel.isEmpty()) {
					skipExactAndPadding(gis, size, ioBuffer, cancelled);
					continue;
				}

				File targetFile = resolveContainedFile(destDir, destCanonical, normalizedRel, typeFlag == '2');

				if (typeFlag == '5') {
					skipExactAndPadding(gis, size, ioBuffer, cancelled);
					if (isSymlink(targetFile)) {
						unlinkQuietly(targetFile);
					}
					if (!targetFile.exists() && !targetFile.mkdirs()) {
						throw new IOException("Unable to create directory: " + normalizedRel);
					}
					applyMode(targetFile, (mode & 0777) | 0700, false);
					extractedCount++;
				} else if (typeFlag == '2') {
					skipExactAndPadding(gis, size, ioBuffer, cancelled);
					ensureParentDir(destDir, destCanonical, targetFile);
					unlinkIfExistsOrSymlink(targetFile);
					try {
						Os.symlink(linkName, targetFile.getAbsolutePath());
					} catch (ErrnoException e) {
						throw new IOException("Failed to create symlink " + normalizedRel + " -> " + linkName, e);
					}
					extractedCount++;
				} else if (typeFlag == '1') {
					skipExactAndPadding(gis, size, ioBuffer, cancelled);
					String normalizedSource = normalizeRelativePath(linkName);
					if (normalizedSource == null || normalizedSource.isEmpty()) {
						throw new IOException("Unsafe tar hardlink target rejected: " + linkName);
					}
					ensureParentDir(destDir, destCanonical, targetFile);
					File sourceFile = resolveContainedFile(destDir, destCanonical, normalizedSource, false);
					if (sourceFile.isFile()) {
						createHardLinkOrCopy(sourceFile, targetFile, mode);
					} else {
						deferredLinks.add(new DeferredHardLink(targetFile, normalizedSource, mode));
					}
					extractedCount++;
				} else if (typeFlag == '0' || typeFlag == 0 || typeFlag == '7') {
					ensureParentDir(destDir, destCanonical, targetFile);
					unlinkIfExistsOrSymlink(targetFile);
					try (FileOutputStream fos = new FileOutputStream(targetFile)) {
						long remaining = size;
						while (remaining > 0L) {
							if (cancelled != null && cancelled.get()) {
								throw new IOException("cancelled");
							}
							int toRead = (int) Math.min(remaining, ioBuffer.length);
							int n = gis.read(ioBuffer, 0, toRead);
							if (n < 0) {
								throw new EOFException("Unexpected EOF extracting " + normalizedRel);
							}
							fos.write(ioBuffer, 0, n);
							remaining -= n;
						}
					}
					skipPadding(gis, size);
					applyMode(targetFile, mode & 0777, true);
					extractedCount++;
				} else {
					// Skip special entries (FIFOs, device nodes, PAX headers).
					skipExactAndPadding(gis, size, ioBuffer, cancelled);
				}

				if (listener != null) {
					long now = SystemClock.elapsedRealtime();
					if (now - lastProgressAt >= PROGRESS_THROTTLE_MS) {
						lastProgressAt = now;
						listener.onProgress(cis.bytesRead, Math.max(totalBytes, cis.bytesRead), extractedCount);
					}
				}
			}

			for (DeferredHardLink deferred : deferredLinks) {
				if (cancelled != null && cancelled.get()) {
					throw new IOException("cancelled");
				}
				File sourceFile = resolveContainedFile(destDir, destCanonical, deferred.relativeSource, false);
				if (sourceFile.isFile()) {
					createHardLinkOrCopy(sourceFile, deferred.targetFile, deferred.mode);
				}
			}

			if (listener != null) {
				listener.onProgress(totalBytes, totalBytes, extractedCount);
			}
		}

		return extractedCount;
	}

	private static void createHardLinkOrCopy(File source, File target, int mode) throws IOException {
		unlinkIfExistsOrSymlink(target);
		try {
			Os.link(source.getAbsolutePath(), target.getAbsolutePath());
		} catch (ErrnoException ignored) {
			copyFile(source, target);
			applyMode(target, mode & 0777, true);
		}
	}

	private static void copyFile(File source, File target) throws IOException {
		byte[] buf = new byte[IO_BUFFER_SIZE];
		try (
			FileInputStream in = new FileInputStream(source);
			FileOutputStream out = new FileOutputStream(target)
		) {
			int n;
			while ((n = in.read(buf)) >= 0) {
				out.write(buf, 0, n);
			}
		}
	}

	private static void applyMode(File file, int mode, boolean isRegularFile) {
		int effectiveMode = mode;
		if (effectiveMode <= 0) {
			effectiveMode = isRegularFile ? 0644 : 0755;
		}
		if (isRegularFile) {
			// Ensure app owner can read/write its own extracted rootfs files.
			effectiveMode |= 0600;
		} else {
			effectiveMode |= 0700;
		}
		try {
			Os.chmod(file.getAbsolutePath(), effectiveMode);
		} catch (ErrnoException ignored) {
			file.setReadable(true, false);
			file.setWritable(true, true);
			if ((effectiveMode & 0111) != 0) {
				file.setExecutable(true, false);
			}
		}
	}

	public static boolean isSymlink(File file) {
		if (file == null) return false;
		try {
			StructStat st = Os.lstat(file.getAbsolutePath());
			return OsConstants.S_ISLNK(st.st_mode);
		} catch (ErrnoException ignored) {
			return false;
		}
	}

	private static void unlinkQuietly(File file) {
		try {
			Os.remove(file.getAbsolutePath());
		} catch (ErrnoException ignored) {
		}
	}

	private static void unlinkIfExistsOrSymlink(File file) throws IOException {
		if (isSymlink(file)) {
			try {
				Os.remove(file.getAbsolutePath());
			} catch (ErrnoException e) {
				throw new IOException("Unable to unlink existing symlink: " + file, e);
			}
			return;
		}
		if (file.exists()) {
			if (file.isDirectory()) {
				deleteTreeNoFollow(file);
			} else if (!file.delete()) {
				throw new IOException("Unable to replace existing file: " + file);
			}
		}
	}

	public static long deleteTreeNoFollow(File target) {
		if (target == null) return 0L;
		if (isSymlink(target)) {
			unlinkQuietly(target);
			return 0L;
		}
		if (!target.exists()) return 0L;
		long freed = 0L;
		if (target.isDirectory()) {
			File[] children = target.listFiles();
			if (children != null) {
				for (File child : children) {
					freed += deleteTreeNoFollow(child);
				}
			}
		} else {
			freed += target.length();
		}
		if (!target.delete()) {
			unlinkQuietly(target);
		}
		return freed;
	}

	/**
	 * Normalize a tar entry path to a safe relative slash-separated path inside rootfs.
	 * Returns {@code ""} for the root directory entry ({@code "."} or {@code "./"}),
	 * or {@code null} if the path attempts traversal outside the rootfs.
	 */
	private static String normalizeRelativePath(String rawPath) {
		if (rawPath == null) return null;
		String path = rawPath.replace('\\', '/');
		// Reject explicit absolute paths other than harmless leading "./".
		if (path.startsWith("/")) {
			return null;
		}
		if (path.indexOf('\0') >= 0) {
			return null;
		}
		String[] parts = path.split("/");
		Deque<String> stack = new ArrayDeque<>();
		for (String part : parts) {
			if (part.isEmpty() || ".".equals(part)) continue;
			if ("..".equals(part)) {
				return null;
			}
			stack.addLast(part);
		}
		if (stack.isEmpty()) return "";
		StringBuilder sb = new StringBuilder();
		for (String part : stack) {
			if (sb.length() > 0) sb.append('/');
			sb.append(part);
		}
		return sb.toString();
	}

	private static File resolveContainedFile(
		File destDir,
		String destCanonical,
		String normalizedRel,
		boolean allowLeafSymlink
	) throws IOException {
		File candidate = new File(destDir, normalizedRel);
		String prefix = destCanonical.endsWith(File.separator) ? destCanonical : destCanonical + File.separator;

		// Lexical check for the path itself.
		String abs = candidate.getAbsolutePath();
		if (!abs.startsWith(prefix) && !abs.equals(destCanonical)) {
			throw new IOException("Path escapes rootfs: " + normalizedRel);
		}

		// Canonical check on the parent directory so extraction never writes through an escaping symlink.
		File parent = candidate.getParentFile();
		if (parent != null) {
			String parentCanonical = parent.getCanonicalPath();
			if (!parentCanonical.equals(destCanonical) && !parentCanonical.startsWith(prefix)) {
				throw new IOException("Parent directory escapes rootfs: " + normalizedRel);
			}
		}

		if (!allowLeafSymlink && !isSymlink(candidate)) {
			String canonical = candidate.getCanonicalPath();
			if (!canonical.equals(destCanonical) && !canonical.startsWith(prefix)) {
				throw new IOException("Canonical path escapes rootfs: " + normalizedRel);
			}
		}
		return candidate;
	}

	private static void ensureParentDir(File destDir, String destCanonical, File targetFile) throws IOException {
		File parent = targetFile.getParentFile();
		if (parent == null) return;
		if (!parent.exists() && !parent.mkdirs()) {
			throw new IOException("Unable to create parent directory: " + parent);
		}
		String prefix = destCanonical.endsWith(File.separator) ? destCanonical : destCanonical + File.separator;
		String parentCanonical = parent.getCanonicalPath();
		if (!parentCanonical.equals(destCanonical) && !parentCanonical.startsWith(prefix)) {
			throw new IOException("Parent directory escapes rootfs: " + parentCanonical);
		}
		// Ensure owner can write inside parent while populating siblings.
		try {
			StructStat st = Os.lstat(parent.getAbsolutePath());
			if (!OsConstants.S_ISLNK(st.st_mode) && (st.st_mode & 0700) != 0700) {
				Os.chmod(parent.getAbsolutePath(), (st.st_mode & 0777) | 0700);
			}
		} catch (ErrnoException ignored) {
		}
	}

	private static int readFullyOrEof(InputStream in, byte[] dst, int length) throws IOException {
		int total = 0;
		while (total < length) {
			int n = in.read(dst, total, length - total);
			if (n < 0) {
				return total;
			}
			total += n;
		}
		return total;
	}

	private static byte[] readExactPayload(
		InputStream in,
		long size,
		byte[] ioBuffer,
		AtomicBoolean cancelled
	) throws IOException {
		if (size > 1024 * 1024) {
			throw new IOException("Extended tar metadata entry too large: " + size);
		}
		ByteArrayOutputStream out = new ByteArrayOutputStream((int) size);
		long remaining = size;
		while (remaining > 0L) {
			if (cancelled != null && cancelled.get()) {
				throw new IOException("cancelled");
			}
			int toRead = (int) Math.min(remaining, ioBuffer.length);
			int n = in.read(ioBuffer, 0, toRead);
			if (n < 0) {
				throw new EOFException("Unexpected EOF in extended tar header");
			}
			out.write(ioBuffer, 0, n);
			remaining -= n;
		}
		return out.toByteArray();
	}

	private static void skipExactAndPadding(
		InputStream in,
		long size,
		byte[] ioBuffer,
		AtomicBoolean cancelled
	) throws IOException {
		long remaining = size;
		while (remaining > 0L) {
			if (cancelled != null && cancelled.get()) {
				throw new IOException("cancelled");
			}
			int toRead = (int) Math.min(remaining, ioBuffer.length);
			int n = in.read(ioBuffer, 0, toRead);
			if (n < 0) {
				throw new EOFException("Unexpected EOF skipping tar entry");
			}
			remaining -= n;
		}
		skipPadding(in, size);
	}

	private static void skipPadding(InputStream in, long size) throws IOException {
		long remainder = size % BLOCK_SIZE;
		if (remainder == 0L) return;
		long toSkip = BLOCK_SIZE - remainder;
		byte[] discard = new byte[BLOCK_SIZE];
		int remaining = (int) toSkip;
		while (remaining > 0) {
			int n = in.read(discard, 0, remaining);
			if (n < 0) break;
			remaining -= n;
		}
	}

	private static boolean isZeroBlock(byte[] block) {
		for (byte b : block) {
			if (b != 0) return false;
		}
		return true;
	}

	private static long parseOctal(byte[] header, int offset, int length) {
		int end = offset + length;
		int pos = offset;
		while (pos < end && (header[pos] == 0 || header[pos] == ' ')) {
			pos++;
		}
		long value = 0L;
		while (pos < end && header[pos] != 0 && header[pos] != ' ') {
			int digit = header[pos] - '0';
			if (digit < 0 || digit > 7) break;
			value = (value << 3) | digit;
			pos++;
		}
		return value;
	}

	private static String parseNullTerminatedAscii(byte[] buffer, int offset, int length) {
		int end = offset;
		int limit = offset + length;
		while (end < limit && buffer[end] != 0) {
			end++;
		}
		return new String(buffer, offset, end - offset, StandardCharsets.US_ASCII);
	}

	private static String parseNullTerminatedUtf8(byte[] buffer, int offset, int length) {
		int end = offset;
		int limit = offset + length;
		while (end < limit && buffer[end] != 0) {
			end++;
		}
		return new String(buffer, offset, end - offset, StandardCharsets.UTF_8);
	}

	private static String decodeGnuLongString(byte[] payload) {
		int end = payload.length;
		while (end > 0 && payload[end - 1] == 0) {
			end--;
		}
		return new String(payload, 0, end, StandardCharsets.UTF_8);
	}

	/**
	 * Parse PAX extended header records formatted as {@code "<len> <key>=<value>\n"}
	 * where {@code <len>} is the total byte length of the record.
	 */
	private static Map<String, String> parsePaxHeaders(byte[] payload) {
		Map<String, String> map = new HashMap<>();
		int pos = 0;
		while (pos < payload.length) {
			int space = pos;
			while (space < payload.length && payload[space] != ' ') {
				space++;
			}
			if (space >= payload.length) break;
			int recordLen;
			try {
				recordLen = Integer.parseInt(new String(payload, pos, space - pos, StandardCharsets.US_ASCII).trim());
			} catch (NumberFormatException ignored) {
				break;
			}
			if (recordLen <= 0 || pos + recordLen > payload.length) break;

			int recordEnd = pos + recordLen;
			// Exclude trailing newline if present.
			int contentEnd = (recordEnd > space + 1 && payload[recordEnd - 1] == '\n') ? recordEnd - 1 : recordEnd;
			String kv = new String(payload, space + 1, contentEnd - (space + 1), StandardCharsets.UTF_8);
			int eq = kv.indexOf('=');
			if (eq > 0) {
				String key = kv.substring(0, eq);
				String val = kv.substring(eq + 1);
				if (!val.isEmpty()) {
					map.put(key, val);
				} else {
					map.remove(key);
				}
			}
			pos = recordEnd;
		}
		return map;
	}

	private static String firstNonNull(String a, String b, String c, String d) {
		if (a != null) return a;
		if (b != null) return b;
		if (c != null) return c;
		return d;
	}
}
