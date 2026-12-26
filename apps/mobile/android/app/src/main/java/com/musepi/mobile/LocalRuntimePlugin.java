package com.musepi.mobile;

import android.os.Build;
import android.os.SystemClock;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Native Android bridge for the on-demand Local Linux Runtime manager.
 *
 * Keeps the base APK slim by downloading the Alpine aarch64 rootfs + MusePi
 * daemon bundle on demand into {@code getFilesDir()/linux-runtime/}. Running
 * HEAD mirror races and streaming downloads in native Java avoids Android
 * WebView CORS restrictions, keeps memory bounded with streaming I/O, verifies
 * SHA-256 digests with {@link MessageDigest}, and writes manifest metadata
 * atomically.
 */
@CapacitorPlugin(name = "LocalRuntime")
public class LocalRuntimePlugin extends Plugin {
	private static final String RUNTIME_DIR_NAME = "linux-runtime";
	private static final String MANIFEST_FILE_NAME = "manifest.json";
	private static final String PROGRESS_EVENT = "runtimeDownloadProgress";
	private static final String USER_AGENT = "MusePi-Android/1.0";
	private static final int DEFAULT_PROBE_TIMEOUT_MS = 1500;
	private static final int MIN_PROBE_TIMEOUT_MS = 100;
	private static final int MAX_PROBE_TIMEOUT_MS = 15000;
	private static final int DOWNLOAD_CONNECT_TIMEOUT_MS = 15000;
	private static final int DOWNLOAD_READ_TIMEOUT_MS = 30000;
	private static final int STREAM_BUFFER_BYTES = 32 * 1024;
	private static final long PROGRESS_THROTTLE_MS = 120L;

	private final AtomicBoolean downloadRunning = new AtomicBoolean(false);
	private final AtomicBoolean downloadCancelled = new AtomicBoolean(false);
	private final AtomicReference<HttpURLConnection> activeConnection = new AtomicReference<>(null);
	private final ExecutorService probeExecutor = Executors.newCachedThreadPool();

	private static final class MirrorCandidate {
		final String id;
		final String url;
		final int index;

		MirrorCandidate(String id, String url, int index) {
			this.id = id;
			this.url = url;
			this.index = index;
		}
	}

	private static final class ProbeOutcome {
		final MirrorCandidate candidate;
		final boolean ok;
		final int statusCode;
		final long latencyMs;
		final String error;

		ProbeOutcome(MirrorCandidate candidate, boolean ok, int statusCode, long latencyMs, String error) {
			this.candidate = candidate;
			this.ok = ok;
			this.statusCode = statusCode;
			this.latencyMs = latencyMs;
			this.error = error;
		}
	}

	@PluginMethod
	public void getEnvironment(PluginCall call) {
		File runtimeDir = getRuntimeDir();
		JSObject result = buildEnvironmentPayload(runtimeDir);
		call.resolve(result);
	}

	@PluginMethod
	public void probeMirrors(PluginCall call) {
		List<MirrorCandidate> candidates = parseMirrorCandidates(call.getArray("urls"));
		if (candidates.isEmpty()) {
			JSObject empty = new JSObject();
			empty.put("results", new JSArray());
			call.resolve(empty);
			return;
		}
		int rawTimeout = call.getInt("timeoutMs", DEFAULT_PROBE_TIMEOUT_MS);
		final int timeoutMs = Math.max(MIN_PROBE_TIMEOUT_MS, Math.min(MAX_PROBE_TIMEOUT_MS, rawTimeout));

		probeExecutor.execute(() -> {
			List<Future<ProbeOutcome>> futures = new ArrayList<>(candidates.size());
			for (final MirrorCandidate candidate : candidates) {
				futures.add(probeExecutor.submit(new Callable<ProbeOutcome>() {
					@Override
					public ProbeOutcome call() {
						return probeSingleMirror(candidate, timeoutMs);
					}
				}));
			}

			List<ProbeOutcome> outcomes = new ArrayList<>(candidates.size());
			for (int i = 0; i < futures.size(); i++) {
				MirrorCandidate candidate = candidates.get(i);
				try {
					outcomes.add(futures.get(i).get());
				} catch (Exception e) {
					outcomes.add(new ProbeOutcome(candidate, false, 0, -1, e.getMessage()));
				}
			}

			Collections.sort(outcomes, new Comparator<ProbeOutcome>() {
				@Override
				public int compare(ProbeOutcome a, ProbeOutcome b) {
					if (a.ok != b.ok) return a.ok ? -1 : 1;
					if (a.ok && b.ok && a.latencyMs != b.latencyMs) {
						return Long.compare(a.latencyMs, b.latencyMs);
					}
					return Integer.compare(a.candidate.index, b.candidate.index);
				}
			});

			JSArray arr = new JSArray();
			for (ProbeOutcome outcome : outcomes) {
				JSObject item = new JSObject();
				item.put("id", outcome.candidate.id);
				item.put("url", outcome.candidate.url);
				item.put("ok", outcome.ok);
				if (outcome.statusCode > 0) item.put("statusCode", outcome.statusCode);
				if (outcome.ok && outcome.latencyMs >= 0) item.put("latencyMs", outcome.latencyMs);
				if (outcome.error != null && !outcome.error.isEmpty()) item.put("error", outcome.error);
				arr.put(item);
			}
			JSObject payload = new JSObject();
			payload.put("results", arr);
			call.resolve(payload);
		});
	}

	@PluginMethod
	public void downloadAndInstall(PluginCall call) {
		final List<MirrorCandidate> candidates = parseMirrorCandidates(call.getArray("urls"));
		if (candidates.isEmpty()) {
			call.reject("No mirror URLs provided");
			return;
		}
		if (!downloadRunning.compareAndSet(false, true)) {
			call.reject("download_in_progress");
			return;
		}
		downloadCancelled.set(false);

		final String expectedSha256 = trimToEmpty(call.getString("sha256", "")).toLowerCase(Locale.ROOT);
		final String version = trimToDefault(call.getString("version", "0.9.0"), "0.9.0");
		final String fileName = sanitizeFileName(call.getString("fileName", "musepi-alpine-aarch64.tar.gz"));
		final long expectedBytes = Math.max(0L, call.getInt("expectedBytes", 0));

		Thread worker = new Thread(() -> runDownloadPipeline(
			call,
			candidates,
			expectedSha256,
			version,
			fileName,
			expectedBytes
		), "musepi-runtime-download");
		worker.setDaemon(true);
		worker.start();
	}

	@PluginMethod
	public void cancelDownload(PluginCall call) {
		cancelActiveDownloadInternal();
		JSObject result = new JSObject();
		result.put("cancelled", true);
		call.resolve(result);
	}

	@PluginMethod
	public void removeRuntime(PluginCall call) {
		cancelActiveDownloadInternal();
		File runtimeDir = getRuntimeDir();
		long freedBytes = deleteRecursively(runtimeDir);
		JSObject result = new JSObject();
		result.put("removed", true);
		result.put("freedBytes", freedBytes);
		call.resolve(result);
	}

	private void runDownloadPipeline(
		PluginCall call,
		List<MirrorCandidate> candidates,
		String expectedSha256,
		String version,
		String fileName,
		long expectedBytes
	) {
		File runtimeDir = getRuntimeDir();
		File finalFile = new File(runtimeDir, fileName);
		File partFile = new File(runtimeDir, fileName + ".part");
		String lastError = "download_failed";

		try {
			if (!runtimeDir.exists() && !runtimeDir.mkdirs()) {
				call.reject("Unable to create runtime directory");
				return;
			}

			for (MirrorCandidate candidate : candidates) {
				if (downloadCancelled.get()) {
					deleteQuietly(partFile);
					call.reject("cancelled");
					return;
				}

				HttpURLConnection conn = null;
				try {
					URL url = new URL(candidate.url);
					String protocol = url.getProtocol();
					if (!"https".equalsIgnoreCase(protocol) && !"http".equalsIgnoreCase(protocol)) {
						lastError = "unsupported_scheme";
						continue;
					}

					conn = (HttpURLConnection) url.openConnection();
					activeConnection.set(conn);
					conn.setRequestMethod("GET");
					conn.setConnectTimeout(DOWNLOAD_CONNECT_TIMEOUT_MS);
					conn.setReadTimeout(DOWNLOAD_READ_TIMEOUT_MS);
					conn.setInstanceFollowRedirects(true);
					conn.setRequestProperty("User-Agent", USER_AGENT);

					int code = conn.getResponseCode();
					if (code < 200 || code >= 300) {
						lastError = "HTTP " + code;
						continue;
					}

					long contentLen = conn.getContentLengthLong();
					long totalBytes = contentLen > 0 ? contentLen : expectedBytes;
					long received = 0L;
					long lastEmitAt = 0L;

					MessageDigest digest = MessageDigest.getInstance("SHA-256");
					emitProgress("downloading", 0L, totalBytes, candidate.id, candidate.url);

					try (
						InputStream input = new BufferedInputStream(conn.getInputStream(), STREAM_BUFFER_BYTES);
						FileOutputStream output = new FileOutputStream(partFile)
					) {
						byte[] buffer = new byte[STREAM_BUFFER_BYTES];
						int read;
						while ((read = input.read(buffer)) != -1) {
							if (downloadCancelled.get()) {
								deleteQuietly(partFile);
								call.reject("cancelled");
								return;
							}
							output.write(buffer, 0, read);
							digest.update(buffer, 0, read);
							received += read;
							long now = SystemClock.elapsedRealtime();
							if (now - lastEmitAt >= PROGRESS_THROTTLE_MS) {
								lastEmitAt = now;
								emitProgress(
									"downloading",
									received,
									Math.max(totalBytes, received),
									candidate.id,
									candidate.url
								);
							}
						}
						output.getFD().sync();
					}

					long effectiveTotal = Math.max(totalBytes, received);
					emitProgress("verifying", received, effectiveTotal, candidate.id, candidate.url);
					String actualSha256 = toHexString(digest.digest());

					if (!expectedSha256.isEmpty() && !expectedSha256.equals(actualSha256)) {
						deleteQuietly(partFile);
						lastError = "sha256_mismatch";
						continue;
					}

					emitProgress("extracting", received, effectiveTotal, candidate.id, candidate.url);
					if (finalFile.exists() && !finalFile.delete()) {
						deleteQuietly(partFile);
						lastError = "replace_failed";
						continue;
					}
					if (!partFile.renameTo(finalFile)) {
						deleteQuietly(partFile);
						lastError = "rename_failed";
						continue;
					}

					long installedAt = System.currentTimeMillis();
					writeManifestAtomically(
						runtimeDir,
						version,
						candidate.id,
						candidate.url,
						fileName,
						actualSha256,
						received,
						installedAt
					);

					emitProgress("ready", received, effectiveTotal, candidate.id, candidate.url);

					JSObject resolved = buildEnvironmentPayload(runtimeDir);
					resolved.put("installed", true);
					resolved.put("version", version);
					resolved.put("mirrorId", candidate.id);
					resolved.put("mirrorUrl", candidate.url);
					resolved.put("fileName", fileName);
					resolved.put("sha256", actualSha256);
					resolved.put("installedBytes", directorySize(runtimeDir));
					resolved.put("installedAt", installedAt);
					call.resolve(resolved);
					return;
				} catch (Exception e) {
					deleteQuietly(partFile);
					if (downloadCancelled.get()) {
						call.reject("cancelled");
						return;
					}
					lastError = e.getMessage() != null ? e.getMessage() : "network_error";
				} finally {
					activeConnection.compareAndSet(conn, null);
					if (conn != null) {
						try {
							conn.disconnect();
						} catch (Exception ignored) {
						}
					}
				}
			}

			call.reject(lastError);
		} finally {
			downloadRunning.set(false);
		}
	}

	private ProbeOutcome probeSingleMirror(MirrorCandidate candidate, int timeoutMs) {
		HttpURLConnection conn = null;
		long startedAt = SystemClock.elapsedRealtime();
		try {
			URL url = new URL(candidate.url);
			String protocol = url.getProtocol();
			if (!"https".equalsIgnoreCase(protocol) && !"http".equalsIgnoreCase(protocol)) {
				return new ProbeOutcome(candidate, false, 0, -1, "unsupported_scheme");
			}
			conn = (HttpURLConnection) url.openConnection();
			conn.setRequestMethod("HEAD");
			conn.setConnectTimeout(timeoutMs);
			conn.setReadTimeout(timeoutMs);
			conn.setInstanceFollowRedirects(true);
			conn.setRequestProperty("User-Agent", USER_AGENT);

			int code = conn.getResponseCode();
			long elapsed = Math.max(0L, SystemClock.elapsedRealtime() - startedAt);
			boolean reachable = code >= 200 && code < 400;
			return new ProbeOutcome(
				candidate,
				reachable,
				code,
				reachable ? elapsed : -1,
				reachable ? null : "HTTP " + code
			);
		} catch (Exception e) {
			return new ProbeOutcome(
				candidate,
				false,
				0,
				-1,
				e.getMessage() != null ? e.getMessage() : "unreachable"
			);
		} finally {
			if (conn != null) {
				try {
					conn.disconnect();
				} catch (Exception ignored) {
				}
			}
		}
	}

	private void emitProgress(String stage, long bytesReceived, long totalBytes, String mirrorId, String mirrorUrl) {
		JSObject data = new JSObject();
		data.put("stage", stage);
		data.put("bytesReceived", bytesReceived);
		data.put("totalBytes", totalBytes);
		data.put("mirrorId", mirrorId);
		data.put("mirrorUrl", mirrorUrl);
		notifyListeners(PROGRESS_EVENT, data);
	}

	private void cancelActiveDownloadInternal() {
		downloadCancelled.set(true);
		HttpURLConnection conn = activeConnection.getAndSet(null);
		if (conn != null) {
			try {
				conn.disconnect();
			} catch (Exception ignored) {
			}
		}
	}

	private File getRuntimeDir() {
		return new File(getContext().getFilesDir(), RUNTIME_DIR_NAME);
	}

	private JSObject buildEnvironmentPayload(File runtimeDir) {
		JSObject env = new JSObject();
		env.put("apiLevel", Build.VERSION.SDK_INT);
		env.put("avfSupported", Build.VERSION.SDK_INT >= 35);
		env.put("runtimeDir", runtimeDir.getAbsolutePath());
		env.put("downloading", downloadRunning.get());

		JSONObject manifest = readManifest(runtimeDir);
		boolean installed = false;
		String version = null;
		String mirrorId = null;
		String mirrorUrl = null;
		String fileName = null;
		String sha256 = null;
		long installedAt = 0L;

		if (manifest != null) {
			version = manifest.optString("version", null);
			mirrorId = manifest.optString("mirrorId", null);
			mirrorUrl = manifest.optString("mirrorUrl", null);
			fileName = manifest.optString("fileName", null);
			sha256 = manifest.optString("sha256", null);
			installedAt = manifest.optLong("installedAt", 0L);
			if (fileName != null && !fileName.isEmpty()) {
				File artifact = new File(runtimeDir, sanitizeFileName(fileName));
				installed = artifact.isFile() && artifact.length() > 0L;
			}
		}

		env.put("installed", installed);
		env.put("installedBytes", runtimeDir.exists() ? directorySize(runtimeDir) : 0L);
		env.put("version", version);
		env.put("mirrorId", mirrorId);
		env.put("mirrorUrl", mirrorUrl);
		env.put("fileName", fileName);
		env.put("sha256", sha256);
		env.put("installedAt", installedAt);
		return env;
	}

	private static void writeManifestAtomically(
		File runtimeDir,
		String version,
		String mirrorId,
		String mirrorUrl,
		String fileName,
		String sha256,
		long bytes,
		long installedAt
	) throws Exception {
		JSONObject json = new JSONObject();
		json.put("version", version);
		json.put("mirrorId", mirrorId);
		json.put("mirrorUrl", mirrorUrl);
		json.put("fileName", fileName);
		json.put("sha256", sha256);
		json.put("bytes", bytes);
		json.put("installedAt", installedAt);

		File target = new File(runtimeDir, MANIFEST_FILE_NAME);
		File tmp = new File(runtimeDir, MANIFEST_FILE_NAME + ".tmp");
		byte[] encoded = json.toString(2).getBytes(StandardCharsets.UTF_8);
		try (FileOutputStream out = new FileOutputStream(tmp)) {
			out.write(encoded);
			out.getFD().sync();
		}
		if (target.exists() && !target.delete()) {
			deleteQuietly(tmp);
			throw new IllegalStateException("Unable to replace existing runtime manifest");
		}
		if (!tmp.renameTo(target)) {
			deleteQuietly(tmp);
			throw new IllegalStateException("Unable to finalize runtime manifest");
		}
	}

	private static JSONObject readManifest(File runtimeDir) {
		File manifestFile = new File(runtimeDir, MANIFEST_FILE_NAME);
		if (!manifestFile.isFile()) return null;
		try (FileInputStream in = new FileInputStream(manifestFile)) {
			byte[] data = new byte[(int) Math.min(manifestFile.length(), 64 * 1024)];
			int read = in.read(data);
			if (read <= 0) return null;
			return new JSONObject(new String(data, 0, read, StandardCharsets.UTF_8));
		} catch (Exception ignored) {
			return null;
		}
	}

	private static List<MirrorCandidate> parseMirrorCandidates(JSArray rawArray) {
		List<MirrorCandidate> list = new ArrayList<>();
		if (rawArray == null) return list;
		JSONArray array = rawArray;
		for (int i = 0; i < array.length(); i++) {
			Object entry = array.opt(i);
			if (entry instanceof JSONObject) {
				JSONObject obj = (JSONObject) entry;
				String url = trimToEmpty(obj.optString("url", ""));
				if (url.isEmpty()) continue;
				String id = trimToDefault(obj.optString("id", ""), "mirror-" + i);
				list.add(new MirrorCandidate(id, url, i));
			} else if (entry instanceof String) {
				String url = trimToEmpty((String) entry);
				if (url.isEmpty()) continue;
				list.add(new MirrorCandidate("mirror-" + i, url, i));
			}
		}
		return list;
	}

	private static String sanitizeFileName(String raw) {
		String trimmed = trimToDefault(raw, "musepi-alpine-aarch64.tar.gz");
		String clean = trimmed.replaceAll("[^a-zA-Z0-9._-]", "_");
		while (clean.startsWith(".")) clean = clean.substring(1);
		return clean.isEmpty() ? "musepi-alpine-aarch64.tar.gz" : clean;
	}

	private static String trimToEmpty(String value) {
		return value == null ? "" : value.trim();
	}

	private static String trimToDefault(String value, String fallback) {
		String trimmed = trimToEmpty(value);
		return trimmed.isEmpty() ? fallback : trimmed;
	}

	private static String toHexString(byte[] bytes) {
		StringBuilder sb = new StringBuilder(bytes.length * 2);
		for (byte b : bytes) {
			sb.append(Character.forDigit((b >> 4) & 0xF, 16));
			sb.append(Character.forDigit(b & 0xF, 16));
		}
		return sb.toString();
	}

	private static long directorySize(File root) {
		if (root == null || !root.exists()) return 0L;
		if (root.isFile()) return root.length();
		File[] children = root.listFiles();
		if (children == null) return 0L;
		long total = 0L;
		for (File child : children) {
			total += directorySize(child);
		}
		return total;
	}

	private static long deleteRecursively(File target) {
		if (target == null || !target.exists()) return 0L;
		long freed = 0L;
		if (target.isDirectory()) {
			File[] children = target.listFiles();
			if (children != null) {
				for (File child : children) {
					freed += deleteRecursively(child);
				}
			}
		} else {
			freed += target.length();
		}
		deleteQuietly(target);
		return freed;
	}

	private static void deleteQuietly(File file) {
		if (file != null && file.exists()) {
			try {
				//noinspection ResultOfMethodCallIgnored
				file.delete();
			} catch (Exception ignored) {
			}
		}
	}

	@Override
	protected void handleOnDestroy() {
		cancelActiveDownloadInternal();
		probeExecutor.shutdownNow();
		super.handleOnDestroy();
	}
}
