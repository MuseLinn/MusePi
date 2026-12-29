package com.musepi.mobile;

import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.SystemClock;
import android.system.ErrnoException;
import android.system.Os;
import android.util.Log;
import androidx.core.content.ContextCompat;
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
import java.io.IOException;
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
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Native Android bridge for the built-in PRoot Linux Local Runtime.
 *
 * Downloads and SHA-256 verifies the arch-matched Ubuntu 24.04.5 LTS base
 * rootfs (glibc) into {@code getFilesDir()/linux-runtime/}, extracts it safely
 * via {@link TarGzExtractor}, provisions DNS/hosts/apt (or apk for legacy
 * Alpine rootfs tarballs) repositories and the startup supervisor script, and
 * supervises execution through {@link LocalRuntimeService}.
 */
@CapacitorPlugin(name = "LocalRuntime")
public class LocalRuntimePlugin extends Plugin {
	private static final String TAG = "MusePiLocalRuntime";
	private static final String RUNTIME_DIR_NAME = "linux-runtime";
	private static final String ROOTFS_DIR_NAME = "rootfs";
	private static final String WORKSPACE_DIR_NAME = "workspace";
	private static final String MANIFEST_FILE_NAME = "manifest.json";
	private static final String START_SCRIPT_REL_PATH = "usr/local/bin/musepi-local-start.sh";

	private static final String PROGRESS_EVENT = "runtimeDownloadProgress";
	private static final String STATE_CHANGED_EVENT = "runtimeStateChanged";
	private static final String LOG_EVENT = "runtimeLog";

	private static final String USER_AGENT = "MusePi-Android/1.0";
	private static final int DEFAULT_PROBE_TIMEOUT_MS = 1500;
	private static final int MIN_PROBE_TIMEOUT_MS = 100;
	private static final int MAX_PROBE_TIMEOUT_MS = 15000;
	private static final int DOWNLOAD_CONNECT_TIMEOUT_MS = 15000;
	private static final int DOWNLOAD_READ_TIMEOUT_MS = 30000;
	private static final int DEFAULT_EXEC_TIMEOUT_MS = 15000;
	private static final int MIN_EXEC_TIMEOUT_MS = 500;
	private static final int MAX_EXEC_TIMEOUT_MS = 120000;
	private static final int STREAM_BUFFER_BYTES = 32 * 1024;
	private static final long PROGRESS_THROTTLE_MS = 120L;

	private static final String RESOLV_CONF_CONTENT =
		"nameserver 223.5.5.5\nnameserver 1.1.1.1\nnameserver 8.8.8.8\n";
	private static final String HOSTS_CONTENT = "127.0.0.1 localhost\n";
	private static final String DEFAULT_UBUNTU_VERSION = "24.04.5";
	private static final String UBUNTU_CODENAME = "noble";
	/** Used only when provisioning a legacy or custom Alpine (/etc/apk) rootfs. */
	private static final String LEGACY_ALPINE_BRANCH = "v3.21";

	private final AtomicBoolean downloadRunning = new AtomicBoolean(false);
	private final AtomicBoolean downloadCancelled = new AtomicBoolean(false);
	private final AtomicLong cachedInstalledBytes = new AtomicLong(-1L);
	private final AtomicBoolean sizeScanRunning = new AtomicBoolean(false);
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

	@Override
	public void load() {
		super.load();
		LocalRuntimeService.setEventListener(new LocalRuntimeService.RuntimeEventListener() {
			@Override
			public void onLog(String line, long timestampMs) {
				JSObject data = new JSObject();
				data.put("line", line);
				data.put("timestamp", timestampMs);
				notifyListeners(LOG_EVENT, data);
			}

			@Override
			public void onStateChanged(boolean running, long pid, int port, String message) {
				JSObject data = new JSObject();
				data.put("running", running);
				if (pid > 0L) {
					data.put("pid", pid);
				} else {
					data.put("pid", JSONObject.NULL);
				}
				if (port > 0) {
					data.put("port", port);
				} else {
					data.put("port", JSONObject.NULL);
				}
				if (message != null && !message.isEmpty()) {
					data.put("message", message);
				}
				notifyListeners(STATE_CHANGED_EVENT, data);
			}
		});
	}

	@PluginMethod
	public void getEnvironment(PluginCall call) {
		final File runtimeDir = getRuntimeDir();
		probeExecutor.execute(() -> call.resolve(buildEnvironmentPayload(runtimeDir)));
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
		final String version = trimToDefault(call.getString("version", DEFAULT_UBUNTU_VERSION), DEFAULT_UBUNTU_VERSION);
		final String ubuntuArch = "x86_64".equals(detectDeviceArch()) ? "amd64" : "arm64";
		final String defaultFileName = "ubuntu-base-" + DEFAULT_UBUNTU_VERSION + "-base-" + ubuntuArch + ".tar.gz";
		final String fileName = sanitizeFileName(call.getString("fileName", defaultFileName), defaultFileName);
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
	public void startRuntime(PluginCall call) {
		Context context = getContext();
		if (!LocalRuntimeService.areProotBinariesPresent(context)) {
			call.reject("proot_not_bundled");
			return;
		}
		File runtimeDir = getRuntimeDir();
		File rootfsDir = getRootfsDir(runtimeDir);
		if (!isRootfsExtracted(rootfsDir)) {
			call.reject("rootfs_not_extracted");
			return;
		}
		File workspaceDir = getWorkspaceDir(runtimeDir);
		if (!workspaceDir.exists() && !workspaceDir.mkdirs()) {
			call.reject("workspace_create_failed");
			return;
		}

		int rawPort = call.getInt("port", LocalRuntimeService.DEFAULT_PORT);
		int port = (rawPort >= 1 && rawPort <= 65535) ? rawPort : LocalRuntimeService.DEFAULT_PORT;
		String requestedMirrorId = trimToEmpty(call.getString("mirrorId", ""));
		if (requestedMirrorId.isEmpty()) {
			JSONObject manifest = readManifest(runtimeDir);
			if (manifest != null) {
				requestedMirrorId = trimToEmpty(manifest.optString("mirrorId", ""));
			}
		}

		try {
			provisionRootfsFiles(rootfsDir, requestedMirrorId);
		} catch (IOException e) {
			call.reject("rootfs_provision_failed: " + e.getMessage());
			return;
		}

		Intent intent = new Intent(context, LocalRuntimeService.class);
		intent.setAction(LocalRuntimeService.ACTION_START);
		intent.putExtra(LocalRuntimeService.EXTRA_ROOTFS_DIR, rootfsDir.getAbsolutePath());
		intent.putExtra(LocalRuntimeService.EXTRA_WORKSPACE_DIR, workspaceDir.getAbsolutePath());
		intent.putExtra(LocalRuntimeService.EXTRA_PORT, port);
		intent.putExtra(LocalRuntimeService.EXTRA_MIRROR_REGION, requestedMirrorId);

		try {
			ContextCompat.startForegroundService(context, intent);
		} catch (Exception e) {
			call.reject("service_start_failed: " + e.getMessage());
			return;
		}

		JSObject payload = buildEnvironmentPayload(runtimeDir);
		payload.put("started", true);
		payload.put("port", port);
		payload.put("workspaceDir", workspaceDir.getAbsolutePath());
		call.resolve(payload);
	}

	@PluginMethod
	public void stopRuntime(PluginCall call) {
		LocalRuntimeService.stopActiveInstance(getContext());
		JSObject payload = buildEnvironmentPayload(getRuntimeDir());
		payload.put("stopped", true);
		payload.put("running", false);
		call.resolve(payload);
	}

	@PluginMethod
	public void getRuntimeLogs(PluginCall call) {
		int limit = call.getInt("limit", LocalRuntimeService.MAX_LOG_LINES);
		List<String> lines = LocalRuntimeService.getLogs(limit);
		JSArray arr = new JSArray();
		for (String line : lines) {
			arr.put(line);
		}
		JSObject payload = new JSObject();
		payload.put("lines", arr);
		payload.put("running", LocalRuntimeService.isRunning());
		long pid = LocalRuntimeService.getActivePid();
		payload.put("pid", pid > 0L ? pid : JSONObject.NULL);
		int port = LocalRuntimeService.getActivePort();
		payload.put("port", port > 0 ? port : JSONObject.NULL);
		call.resolve(payload);
	}

	@PluginMethod
	public void execCommand(PluginCall call) {
		final String command = trimToEmpty(call.getString("command", ""));
		if (command.isEmpty()) {
			call.reject("command_required");
			return;
		}
		int rawTimeout = call.getInt("timeoutMs", DEFAULT_EXEC_TIMEOUT_MS);
		final long timeoutMs = Math.max(MIN_EXEC_TIMEOUT_MS, Math.min(MAX_EXEC_TIMEOUT_MS, rawTimeout));
		final Context context = getContext();
		final File runtimeDir = getRuntimeDir();
		final File rootfsDir = getRootfsDir(runtimeDir);
		final File workspaceDir = getWorkspaceDir(runtimeDir);

		probeExecutor.execute(() -> {
			LocalRuntimeService.ExecResult res = LocalRuntimeService.execCommand(
				context,
				rootfsDir,
				workspaceDir,
				command,
				timeoutMs
			);
			JSObject payload = new JSObject();
			payload.put("exitCode", res.exitCode);
			payload.put("stdout", res.stdout);
			payload.put("stderr", res.stderr);
			payload.put("output", res.output);
			payload.put("timedOut", res.timedOut);
			call.resolve(payload);
		});
	}

	@PluginMethod
	public void removeRuntime(PluginCall call) {
		cancelActiveDownloadInternal();
		LocalRuntimeService.stopActiveInstance(getContext());
		LocalRuntimeService.clearLogs();
		File runtimeDir = getRuntimeDir();
		long freedBytes = TarGzExtractor.deleteTreeNoFollow(runtimeDir);
		cachedInstalledBytes.set(0L);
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
		File rootfsDir = getRootfsDir(runtimeDir);
		File rootfsTmpDir = new File(runtimeDir, ROOTFS_DIR_NAME + ".tmp");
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

					if (!expectedSha256.isEmpty()) {
						if (!expectedSha256.equals(actualSha256)) {
							deleteQuietly(partFile);
							lastError = "sha256_mismatch";
							continue;
						}
					} else {
						Log.i(TAG, "No expected SHA-256 pinned for " + fileName + "; computed SHA-256=" + actualSha256);
					}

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

					// Stop any active container before replacing the extracted rootfs tree.
					if (LocalRuntimeService.isRunning()) {
						LocalRuntimeService.stopActiveInstance(getContext());
					}

					emitProgress("extracting", 0L, effectiveTotal, candidate.id, candidate.url);
					TarGzExtractor.deleteTreeNoFollow(rootfsTmpDir);
					try {
						final MirrorCandidate currentCandidate = candidate;
						TarGzExtractor.extract(finalFile, rootfsTmpDir, downloadCancelled, new TarGzExtractor.ProgressListener() {
							@Override
							public void onProgress(long bytesProcessed, long totalArchiveBytes, int entriesExtracted) {
								emitProgress(
									"extracting",
									bytesProcessed,
									Math.max(totalArchiveBytes, bytesProcessed),
									currentCandidate.id,
									currentCandidate.url
								);
							}
						});
						provisionRootfsFiles(rootfsTmpDir, candidate.id);
					} catch (IOException extractError) {
						TarGzExtractor.deleteTreeNoFollow(rootfsTmpDir);
						if (downloadCancelled.get()) {
							call.reject("cancelled");
							return;
						}
						lastError = "extract_failed: " + extractError.getMessage();
						continue;
					}

					TarGzExtractor.deleteTreeNoFollow(rootfsDir);
					if (!rootfsTmpDir.renameTo(rootfsDir)) {
						TarGzExtractor.deleteTreeNoFollow(rootfsTmpDir);
						lastError = "rootfs_finalize_failed";
						continue;
					}

					File workspaceDir = getWorkspaceDir(runtimeDir);
					if (!workspaceDir.exists()) {
						//noinspection ResultOfMethodCallIgnored
						workspaceDir.mkdirs();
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

					downloadRunning.set(false);
					long totalDiskBytes = directorySizeNoFollow(runtimeDir);
					cachedInstalledBytes.set(totalDiskBytes);
					JSObject resolved = buildEnvironmentPayload(runtimeDir);
					resolved.put("installed", true);
					resolved.put("rootfsExtracted", isRootfsExtracted(rootfsDir));
					resolved.put("version", version);
					resolved.put("mirrorId", candidate.id);
					resolved.put("mirrorUrl", candidate.url);
					resolved.put("fileName", fileName);
					resolved.put("sha256", actualSha256);
					resolved.put("installedBytes", totalDiskBytes);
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

	private static void provisionRootfsFiles(File rootfsDir, String mirrorId) throws IOException {
		writeTextFile(new File(rootfsDir, "etc/resolv.conf"), RESOLV_CONF_CONTENT, 0644);
		writeTextFile(new File(rootfsDir, "etc/hosts"), HOSTS_CONTENT, 0644);
		File l2sDir = new File(rootfsDir, "root/.l2s");
		if (!l2sDir.exists()) {
			//noinspection ResultOfMethodCallIgnored
			l2sDir.mkdirs();
		}
		File tmpDir = new File(rootfsDir, "tmp");
		if (!tmpDir.exists()) {
			//noinspection ResultOfMethodCallIgnored
			tmpDir.mkdirs();
		}
		try {
			Os.chmod(tmpDir.getAbsolutePath(), 01777);
		} catch (ErrnoException ignored) {
		}
		File aptDir = new File(rootfsDir, "etc/apt");
		if (aptDir.isDirectory()) {
			File ubuntuSources = new File(aptDir, "sources.list.d/ubuntu.sources");
			if (ubuntuSources.exists() || TarGzExtractor.isSymlink(ubuntuSources)) {
				deleteQuietly(ubuntuSources);
			}
			writeTextFile(new File(aptDir, "sources.list"), buildUbuntuSourcesList(mirrorId), 0644);
			writeTextFile(
				new File(aptDir, "apt.conf.d/99musepi-proot"),
				"APT::Sandbox::User \"root\";\nAcquire::Check-Valid-Until \"false\";\nAcquire::Languages \"none\";\n",
				0644
			);
		}
		if (new File(rootfsDir, "etc/apk").isDirectory()) {
			writeTextFile(new File(rootfsDir, "etc/apk/repositories"), buildApkRepositories(mirrorId), 0644);
		}
		writeTextFile(new File(rootfsDir, START_SCRIPT_REL_PATH), buildStartScript(), 0755);
	}

	private static String buildUbuntuSourcesList(String mirrorId) {
		String id = trimToEmpty(mirrorId).toLowerCase(Locale.ROOT);
		boolean isArm64 = !"x86_64".equals(detectDeviceArch());
		String pathSuffix = isArm64 ? "/ubuntu-ports" : "/ubuntu";
		String base;
		if (id.contains("tuna")) {
			base = "http://mirrors.tuna.tsinghua.edu.cn" + pathSuffix;
		} else if (id.contains("aliyun")) {
			base = "http://mirrors.aliyun.com" + pathSuffix;
		} else if (id.contains("huawei")) {
			base = "http://repo.huaweicloud.com" + pathSuffix;
		} else {
			base = isArm64 ? "http://ports.ubuntu.com/ubuntu-ports" : "http://archive.ubuntu.com/ubuntu";
		}
		return "deb " + base + " " + UBUNTU_CODENAME + " main universe\n"
			+ "deb " + base + " " + UBUNTU_CODENAME + "-updates main universe\n"
			+ "deb " + base + " " + UBUNTU_CODENAME + "-security main universe\n";
	}

	private static String buildApkRepositories(String mirrorId) {
		String id = trimToEmpty(mirrorId).toLowerCase(Locale.ROOT);
		String base;
		if (id.contains("tuna")) {
			base = "https://mirrors.tuna.tsinghua.edu.cn/alpine/" + LEGACY_ALPINE_BRANCH;
		} else if (id.contains("aliyun")) {
			base = "https://mirrors.aliyun.com/alpine/" + LEGACY_ALPINE_BRANCH;
		} else if (id.contains("huawei")) {
			base = "https://mirrors.huaweicloud.com/alpine/" + LEGACY_ALPINE_BRANCH;
		} else {
			base = "https://dl-cdn.alpinelinux.org/alpine/" + LEGACY_ALPINE_BRANCH;
		}
		return base + "/main\n" + base + "/community\n";
	}

	private static String buildStartScript() {
		return "#!/bin/sh\n"
			+ "set -eu\n"
			+ "PORT=\"${1:-3113}\"\n"
			+ "MIRROR_REGION=\"${2:-}\"\n"
			+ "DISTRO=\"Linux\"\n"
			+ "RELEASE=\"unknown\"\n"
			+ "if [ -r /etc/os-release ]; then\n"
			+ "  DISTRO=\"$(. /etc/os-release && printf '%s' \"${PRETTY_NAME:-${NAME:-Linux}}\")\"\n"
			+ "  RELEASE=\"$(. /etc/os-release && printf '%s' \"${VERSION_ID:-unknown}\")\"\n"
			+ "elif [ -r /etc/alpine-release ]; then\n"
			+ "  DISTRO=\"Alpine Linux\"\n"
			+ "  RELEASE=\"$(cat /etc/alpine-release 2>/dev/null || echo unknown)\"\n"
			+ "fi\n"
			+ "ARCH=\"$(uname -m 2>/dev/null || echo unknown)\"\n"
			+ "echo \"${DISTRO} (${ARCH}) PRoot container started\"\n"
			+ "if [ -n \"$MIRROR_REGION\" ]; then\n"
			+ "  echo \"[runtime] mirror=${MIRROR_REGION} port=${PORT}\"\n"
			+ "fi\n"
			+ "if ! command -v node >/dev/null 2>&1; then\n"
			+ "  if command -v apt-get >/dev/null 2>&1; then\n"
			+ "    export DEBIAN_FRONTEND=noninteractive\n"
			+ "    echo \"[runtime] Installing base packages (ca-certificates, curl, git, nodejs)...\"\n"
			+ "    if ! (apt-get update -o Acquire::Check-Valid-Until=false && apt-get install -y --no-install-recommends ca-certificates curl git nodejs); then\n"
			+ "      echo \"[runtime] Transient apt failure, retrying once...\"\n"
			+ "      sleep 2\n"
			+ "      if ! (apt-get update -o Acquire::Check-Valid-Until=false && apt-get install -y --no-install-recommends ca-certificates curl git nodejs); then\n"
			+ "        echo \"[error] Offline or unreachable Ubuntu apt mirror; unable to install nodejs runtime.\" >&2\n"
			+ "        exit 1\n"
			+ "      fi\n"
			+ "    fi\n"
			+ "  elif command -v apk >/dev/null 2>&1; then\n"
			+ "    echo \"[runtime] Installing base packages (ca-certificates, curl, bash, git, nodejs)...\"\n"
			+ "    if ! (apk update && apk add --no-cache ca-certificates curl bash git nodejs); then\n"
			+ "      echo \"[runtime] Transient apk failure, retrying once...\"\n"
			+ "      sleep 2\n"
			+ "      if ! (apk update && apk add --no-cache ca-certificates curl bash git nodejs); then\n"
			+ "        echo \"[error] Offline or unreachable Alpine apk mirror; unable to install nodejs runtime.\" >&2\n"
			+ "        exit 1\n"
			+ "      fi\n"
			+ "    fi\n"
			+ "  fi\n"
			+ "fi\n"
			+ "mkdir -p /root/.musepi/agent /workspace\n"
			+ "TOKEN_FILE=/root/.musepi/local-daemon.token\n"
			+ "if [ ! -s \"$TOKEN_FILE\" ]; then\n"
			+ "  if command -v openssl >/dev/null 2>&1; then\n"
			+ "    openssl rand -hex 24 > \"$TOKEN_FILE\"\n"
			+ "  else\n"
			+ "    head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \\n' > \"$TOKEN_FILE\"\n"
			+ "  fi\n"
			+ "  chmod 600 \"$TOKEN_FILE\"\n"
			+ "fi\n"
			+ "MUSEPI_BIN=\"\"\n"
			+ "if [ -x /usr/local/bin/musepi ]; then\n"
			+ "  MUSEPI_BIN=/usr/local/bin/musepi\n"
			+ "elif command -v musepi >/dev/null 2>&1; then\n"
			+ "  MUSEPI_BIN=\"$(command -v musepi)\"\n"
			+ "fi\n"
			+ "if [ -n \"$MUSEPI_BIN\" ]; then\n"
			+ "  TOKEN=\"$(tr -d '\\r\\n' < \"$TOKEN_FILE\")\"\n"
			+ "  export HOME=/root PI_CODING_AGENT_DIR=/root/.musepi/agent\n"
			+ "  cd /workspace 2>/dev/null || cd /root\n"
			+ "  echo \"[runtime] Launching real musepi serve on 127.0.0.1:${PORT} (data=/root/.musepi/agent)\"\n"
			+ "  echo $$ > /tmp/musepi-local-runtime.pid\n"
			+ "  exec \"$MUSEPI_BIN\" serve --port \"$PORT\" --host 127.0.0.1 --remote-token \"$TOKEN\"\n"
			+ "fi\n"
			+ "echo \"[runtime] Starting built-in Node.js supervisor on 127.0.0.1:${PORT}\"\n"
			+ "echo $$ > /tmp/musepi-local-runtime.pid\n"
			+ "exec node -e '\n"
			+ "const http = require(\"http\");\n"
			+ "const fs = require(\"fs\");\n"
			+ "const os = require(\"os\");\n"
			+ "const port = Number(process.argv[1] || 3113);\n"
			+ "let distro = \"Linux\";\n"
			+ "let release = \"unknown\";\n"
			+ "try {\n"
			+ "  const raw = fs.readFileSync(\"/etc/os-release\", \"utf8\");\n"
			+ "  for (const line of raw.split(String.fromCharCode(10))) {\n"
			+ "    if (line.startsWith(\"PRETTY_NAME=\")) distro = line.slice(12).replace(/^\"|\"$/g, \"\").trim();\n"
			+ "    if (line.startsWith(\"VERSION_ID=\")) release = line.slice(11).replace(/^\"|\"$/g, \"\").trim();\n"
			+ "  }\n"
			+ "} catch {\n"
			+ "  try { release = fs.readFileSync(\"/etc/alpine-release\", \"utf8\").trim(); distro = \"Alpine Linux\"; } catch {}\n"
			+ "}\n"
			+ "const arch = os.arch();\n"
			+ "const body = JSON.stringify({\n"
			+ "  ok: true,\n"
			+ "  service: \"musepi-proot-runtime\",\n"
			+ "  mode: \"container-ready\",\n"
			+ "  distro,\n"
			+ "  release,\n"
			+ "  arch,\n"
			+ "  nodeVersion: process.version,\n"
			+ "  proot: true\n"
			+ "});\n"
			+ "const server = http.createServer((req, res) => {\n"
			+ "  res.setHeader(\"Access-Control-Allow-Origin\", \"*\");\n"
			+ "  res.setHeader(\"Access-Control-Allow-Methods\", \"GET, OPTIONS\");\n"
			+ "  res.setHeader(\"Access-Control-Allow-Headers\", \"Content-Type\");\n"
			+ "  if (req.method === \"OPTIONS\") { res.writeHead(204); res.end(); return; }\n"
			+ "  const p = (req.url || \"/\").split(\"?\")[0];\n"
			+ "  if (p === \"/health\" || p === \"/api/v1/health\" || p === \"/\") {\n"
			+ "    res.writeHead(200, { \"Content-Type\": \"application/json; charset=utf-8\", \"Cache-Control\": \"no-store\" });\n"
			+ "    res.end(body);\n"
			+ "    return;\n"
			+ "  }\n"
			+ "  res.writeHead(404, { \"Content-Type\": \"application/json; charset=utf-8\" });\n"
			+ "  res.end(JSON.stringify({ ok: false, error: \"not_found\" }));\n"
			+ "});\n"
			+ "const shutdown = () => server.close(() => process.exit(0));\n"
			+ "process.on(\"SIGTERM\", shutdown);\n"
			+ "process.on(\"SIGINT\", shutdown);\n"
			+ "server.listen(port, \"127.0.0.1\", () => {\n"
			+ "  console.log(\"[runtime] Health endpoint listening on http://127.0.0.1:\" + port + \"/health\");\n"
			+ "});\n"
			+ "' \"$PORT\"\n";
	}

	private static void writeTextFile(File file, String content, int mode) throws IOException {
		File parent = file.getParentFile();
		if (parent != null && !parent.exists() && !parent.mkdirs()) {
			throw new IOException("Unable to create directory: " + parent);
		}
		if (TarGzExtractor.isSymlink(file)) {
			try {
				Os.remove(file.getAbsolutePath());
			} catch (ErrnoException e) {
				throw new IOException("Unable to replace symlink: " + file, e);
			}
		}
		byte[] bytes = content.getBytes(StandardCharsets.UTF_8);
		try (FileOutputStream out = new FileOutputStream(file)) {
			out.write(bytes);
			out.getFD().sync();
		}
		try {
			Os.chmod(file.getAbsolutePath(), mode);
		} catch (ErrnoException ignored) {
			if ((mode & 0111) != 0) {
				file.setExecutable(true, false);
			}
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

	private static File getRootfsDir(File runtimeDir) {
		return new File(runtimeDir, ROOTFS_DIR_NAME);
	}

	private static File getWorkspaceDir(File runtimeDir) {
		return new File(runtimeDir, WORKSPACE_DIR_NAME);
	}

	private static String detectDeviceArch() {
		String[] abis = Build.SUPPORTED_ABIS;
		if (abis != null && abis.length > 0 && "x86_64".equals(abis[0])) {
			return "x86_64";
		}
		return "aarch64";
	}

	private static boolean isRootfsExtracted(File rootfsDir) {
		if (rootfsDir == null || !rootfsDir.isDirectory()) return false;
		File binSh = new File(rootfsDir, "bin/sh");
		if (binSh.exists() || TarGzExtractor.isSymlink(binSh)) return true;
		File usrBinSh = new File(rootfsDir, "usr/bin/sh");
		return usrBinSh.exists() || TarGzExtractor.isSymlink(usrBinSh);
	}

	private static boolean isDaemonBinaryInstalled(File rootfsDir) {
		if (rootfsDir == null || !rootfsDir.isDirectory()) return false;
		File bin = new File(rootfsDir, "usr/local/bin/musepi");
		return bin.isFile() && bin.length() > 0L;
	}

	private static String readDaemonToken(File rootfsDir) {
		if (rootfsDir == null) return null;
		File tokenFile = new File(rootfsDir, "root/.musepi/local-daemon.token");
		if (!tokenFile.isFile()) return null;
		try (FileInputStream in = new FileInputStream(tokenFile)) {
			byte[] data = new byte[(int) Math.min(tokenFile.length(), 256)];
			int read = in.read(data);
			if (read <= 0) return null;
			String token = new String(data, 0, read, StandardCharsets.UTF_8).trim().toLowerCase(Locale.ROOT);
			return token.matches("[0-9a-f]{32,128}") ? token : null;
		} catch (Exception ignored) {
			return null;
		}
	}

	private static String[] readDistroInfo(File rootfsDir) {
		File osRelease = new File(rootfsDir, "etc/os-release");
		if (osRelease.isFile()) {
			try (FileInputStream in = new FileInputStream(osRelease)) {
				byte[] data = new byte[(int) Math.min(osRelease.length(), 4096)];
				int read = in.read(data);
				if (read > 0) {
					String text = new String(data, 0, read, StandardCharsets.UTF_8);
					String pretty = parseOsReleaseField(text, "PRETTY_NAME");
					String versionId = parseOsReleaseField(text, "VERSION_ID");
					if (pretty != null || versionId != null) {
						return new String[] { pretty, versionId };
					}
				}
			} catch (Exception ignored) {
			}
		}
		File alpineRelease = new File(rootfsDir, "etc/alpine-release");
		if (alpineRelease.isFile()) {
			try (FileInputStream in = new FileInputStream(alpineRelease)) {
				byte[] data = new byte[(int) Math.min(alpineRelease.length(), 128)];
				int read = in.read(data);
				if (read > 0) {
					String text = new String(data, 0, read, StandardCharsets.UTF_8).trim();
					if (!text.isEmpty()) {
						return new String[] { "Alpine Linux " + text, text };
					}
				}
			} catch (Exception ignored) {
			}
		}
		return new String[] { null, null };
	}

	private static String parseOsReleaseField(String content, String key) {
		String prefix = key + "=";
		for (String rawLine : content.split("\\r?\\n")) {
			String line = rawLine.trim();
			if (line.startsWith(prefix)) {
				String val = line.substring(prefix.length()).trim();
				if (val.length() >= 2 && val.startsWith("\"") && val.endsWith("\"")) {
					val = val.substring(1, val.length() - 1);
				}
				return val.isEmpty() ? null : val;
			}
		}
		return null;
	}

	private JSObject buildEnvironmentPayload(File runtimeDir) {
		File rootfsDir = getRootfsDir(runtimeDir);
		File workspaceDir = getWorkspaceDir(runtimeDir);
		boolean prootBundled = LocalRuntimeService.areProotBinariesPresent(getContext());
		boolean rootfsExtracted = isRootfsExtracted(rootfsDir);
		String[] distro = rootfsExtracted ? readDistroInfo(rootfsDir) : new String[] { null, null };
		String distroName = distro[0];
		String distroRelease = distro[1];
		boolean running = LocalRuntimeService.isRunning();
		long pid = LocalRuntimeService.getActivePid();
		int port = LocalRuntimeService.getActivePort();
		boolean daemonInstalled = isDaemonBinaryInstalled(rootfsDir);
		String daemonToken = daemonInstalled ? readDaemonToken(rootfsDir) : null;

		JSObject env = new JSObject();
		env.put("apiLevel", Build.VERSION.SDK_INT);
		env.put("avfSupported", Build.VERSION.SDK_INT >= 35);
		env.put("arch", detectDeviceArch());
		env.put("prootBundled", prootBundled);
		env.put("rootfsExtracted", rootfsExtracted);
		env.put("daemonInstalled", daemonInstalled);
		env.put("daemonToken", daemonToken != null ? daemonToken : JSONObject.NULL);
		env.put("distroName", distroName != null ? distroName : JSONObject.NULL);
		env.put("distroRelease", distroRelease != null ? distroRelease : JSONObject.NULL);
		env.put("alpineRelease", distroRelease != null ? distroRelease : JSONObject.NULL);
		env.put("running", running);
		env.put("pid", pid > 0L ? pid : JSONObject.NULL);
		env.put("port", port > 0 ? port : JSONObject.NULL);
		env.put("workspaceDir", workspaceDir.getAbsolutePath());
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
				File artifact = new File(runtimeDir, sanitizeFileName(fileName, fileName));
				installed = (artifact.isFile() && artifact.length() > 0L) || rootfsExtracted;
			}
		} else if (rootfsExtracted) {
			installed = true;
		}

		env.put("installed", installed);
		env.put("installedBytes", resolveInstalledBytesFast(runtimeDir, manifest));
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

	private static String sanitizeFileName(String raw, String fallback) {
		String trimmed = trimToDefault(raw, fallback);
		String clean = trimmed.replaceAll("[^a-zA-Z0-9._-]", "_");
		while (clean.startsWith(".")) clean = clean.substring(1);
		return clean.isEmpty() ? fallback : clean;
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

	private long resolveInstalledBytesFast(final File runtimeDir, JSONObject manifest) {
		if (!runtimeDir.exists()) {
			cachedInstalledBytes.set(0L);
			return 0L;
		}
		long cached = cachedInstalledBytes.get();
		if (cached >= 0L) {
			return cached;
		}
		if (sizeScanRunning.compareAndSet(false, true)) {
			probeExecutor.execute(() -> {
				try {
					long computed = runtimeDir.exists() ? directorySizeNoFollow(runtimeDir) : 0L;
					cachedInstalledBytes.set(computed);
				} finally {
					sizeScanRunning.set(false);
				}
			});
		}
		return manifest != null ? manifest.optLong("bytes", 0L) : 0L;
	}

	private static long directorySizeNoFollow(File root) {
		if (root == null || TarGzExtractor.isSymlink(root) || !root.exists()) return 0L;
		if (root.isFile()) return root.length();
		File[] children = root.listFiles();
		if (children == null) return 0L;
		long total = 0L;
		for (File child : children) {
			total += directorySizeNoFollow(child);
		}
		return total;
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
		LocalRuntimeService.setEventListener(null);
		probeExecutor.shutdownNow();
		super.handleOnDestroy();
	}
}
